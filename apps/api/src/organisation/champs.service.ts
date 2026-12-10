import { Injectable } from '@nestjs/common';
import {
  REFUS_CHAMPS,
  champsLisibles,
  perimetreEffectif,
  CHAMPS_EMPLOYE_OUVRABLES,
  CHAMPS_RESERVES_RH_AFFICHES,
  estChampOuvrable,
  type ChampPersonnaliseFiche,
  type ChampRefuse,
  type ConfigurationChampsEmploye,
  type CreerChampPersonnaliseInput,
  type ModifierChampPersonnaliseInput,
  type PerimetreModifiableEmploye,
  type StructureStatut,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService, type ClientAudit } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { refuserSiCite, type TableCitante } from './citations';

/**
 * Champs personnalisés et liste blanche des champs modifiables par l'employé
 * (HRP-035).
 *
 * Ce service **configure** ; il n'est pas le gardien. Le refus opposé à un
 * employé qui écrit hors de son périmètre est posé par `ChampsEmployeGuard`,
 * à partir du périmètre que ce service calcule. La séparation a une raison
 * précise : la liste blanche sera lue à chaque modification de dossier
 * (`HRP-070`), alors qu'elle ne s'écrit qu'ici, depuis l'écran
 * `CFG-SET-001`.
 *
 * Trois règles valent d'être relues ensemble :
 *
 *  • **le défaut interdit tout** (`CA-1`) — `employee_editable_fields` naît
 *    vide, et rien ne l'ouvre qu'un geste explicite d'administrateur ;
 *  • **la liste noire ne se configure pas** (`CA-3`) — elle est refusée par
 *    le schéma, par ce service et par une contrainte `CHECK` en base, parce
 *    que l'écran n'est pas le seul chemin d'écriture (même raisonnement que
 *    `HRP-022`) ;
 *  • **un champ sensible disparaît, il ne se masque pas** (`CA-5`) — le voir
 *    masqué apprendrait déjà qu'il existe et qu'il est rempli.
 */

/** Le client de transaction, vu par ce service. */
export type ClientChamps = Pick<PrismaService['db'], 'customField' | 'tenant' | 'journalAudit'> &
  ClientAudit;

/**
 * Qui cite un champ personnalisé.
 *
 * La table des valeurs n'existe pas encore — elle arrive avec le dossier
 * employé (`HRP-036`). Elle est **décrite ici plutôt qu'attendue**, comme
 * `SourcesCitantes` décrit déjà `employee` : le jour où elle existera, le
 * refus de suppression marchera sans qu'une ligne de ce fichier change.
 */
export const CITATIONS_CHAMP: readonly TableCitante[] = [
  { table: 'employee_custom_value', column: 'custom_field_id' },
];

/** Code d'erreur PostgreSQL d'une violation d'unicité, remonté par Prisma. */
const UNICITE_VIOLEE = 'P2002';

function estViolationDUnicite(erreur: unknown): boolean {
  return (
    typeof erreur === 'object' &&
    erreur !== null &&
    (erreur as { code?: unknown }).code === UNICITE_VIOLEE
  );
}

@Injectable()
export class ChampsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Champs personnalisés
  // -------------------------------------------------------------------------

  /**
   * Liste les champs déclarés, **amputée des champs sensibles** pour qui n'a
   * pas le droit de les lire (`CA-5`).
   *
   * Le filtre est appliqué ici et pas seulement à l'affichage : c'est la
   * réponse de l'API que le critère d'acceptation vise, le navigateur n'étant
   * qu'un lecteur parmi d'autres.
   */
  async listerChamps(
    inclureArchives: boolean,
    peutLireSensible: boolean,
  ): Promise<ChampPersonnaliseFiche[]> {
    const lignes = await this.prisma.db.customField.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ displayOrder: 'asc' }, { code: 'asc' }],
    });
    return champsLisibles(lignes.map(fiche), peutLireSensible);
  }

  async creerChamp(input: CreerChampPersonnaliseInput): Promise<ChampPersonnaliseFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const champ = await this.creerOuRefuserLeDouble(() =>
        tx.customField.create({
          data: {
            // Écrit parce que le type Prisma l'exige ; la valeur est de toute
            // façon réécrite sur le tenant en portée (`HRP-011`).
            tenantId: requireTenantId(),
            code: input.code,
            label: input.libelle,
            type: input.type,
            required: input.obligatoire,
            sensitive: input.sensible,
            employeeEditable: input.modifiableParEmploye,
            options: input.type === 'LIST' ? (input.valeursPossibles ?? []) : [],
            displayOrder: input.ordre,
          },
        }),
      );

      const resultat = fiche(champ);
      await this.consigner(tx, AUDIT_ACTIONS.CREER, resultat.id, null, resultat);
      return resultat;
    });
  }

  async modifierChamp(
    id: string,
    input: ModifierChampPersonnaliseInput,
  ): Promise<ChampPersonnaliseFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.customField.findFirst({ where: { id } });
      if (!avant) throw ApiException.notFound('custom field');

      // Les deux drapeaux se décident **ensemble** : modifier `sensible` sans
      // relire `modifiableParEmploye` laisserait un champ à la fois
      // confidentiel et ouvert à l'employé, que le schéma refuse à la
      // création et que la base refuse tout court.
      const sensible = input.sensible ?? avant.sensitive;
      const modifiable = input.modifiableParEmploye ?? avant.employeeEditable;
      if (sensible && modifiable) {
        throw ApiException.conflict(`custom field ${id} cannot be both sensitive and editable`, [
          { field: 'modifiableParEmploye', rule: REFUS_CHAMPS.SENSIBLE_NON_MODIFIABLE },
        ]);
      }

      if (input.valeursPossibles !== undefined) {
        this.verifierValeursPossibles(avant.type, input.valeursPossibles);
      }

      const apres = await tx.customField.update({
        where: { id },
        data: {
          ...(input.libelle !== undefined ? { label: input.libelle } : {}),
          ...(input.obligatoire !== undefined ? { required: input.obligatoire } : {}),
          ...(input.sensible !== undefined ? { sensitive: input.sensible } : {}),
          ...(input.modifiableParEmploye !== undefined
            ? { employeeEditable: input.modifiableParEmploye }
            : {}),
          ...(input.valeursPossibles !== undefined ? { options: input.valeursPossibles } : {}),
          ...(input.ordre !== undefined ? { displayOrder: input.ordre } : {}),
        },
      });

      const resultat = fiche(apres);
      await this.consigner(tx, AUDIT_ACTIONS.MODIFIER, id, fiche(avant), resultat);
      return resultat;
    });
  }

  /**
   * Archive ou remet en service un champ.
   *
   * Archivé, il ne se saisit plus — `schemaValeursChamps` ne le connaît
   * plus — mais les dossiers qui portent déjà une valeur la gardent. Même
   * cycle de vie que les entités de structure (`HRP-033`, CA-2).
   */
  async changerStatutChamp(id: string, statut: StructureStatut): Promise<ChampPersonnaliseFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.customField.findFirst({ where: { id } });
      if (!avant) throw ApiException.notFound('custom field');

      const apres = await tx.customField.update({ where: { id }, data: { status: statut } });
      const resultat = fiche(apres);

      await this.consigner(
        tx,
        statut === 'ARCHIVED' ? AUDIT_ACTIONS.ARCHIVER : AUDIT_ACTIONS.MODIFIER,
        id,
        fiche(avant),
        resultat,
      );
      return resultat;
    });
  }

  /** Supprime un champ qu'aucun dossier ne renseigne. Sinon : 409, et archivage. */
  async supprimerChamp(id: string): Promise<void> {
    const champ = await this.prisma.db.customField.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!champ) throw ApiException.notFound('custom field');

    await refuserSiCite(
      this.prisma,
      'custom field',
      CITATIONS_CHAMP,
      id,
      REFUS_CHAMPS.CHAMP_NON_MODIFIABLE,
    );

    await this.prisma.db.$transaction(async (tx) => {
      await tx.customField.delete({ where: { id } });
      await this.consigner(tx, AUDIT_ACTIONS.SUPPRIMER, id, null, null);
    });
  }

  // -------------------------------------------------------------------------
  // Liste blanche des champs standard
  // -------------------------------------------------------------------------

  /** Ce que l'écran de configuration affiche : l'ouvert, l'ouvrable, le réservé. */
  async lireConfiguration(): Promise<ConfigurationChampsEmploye> {
    return {
      champsModifiables: await this.champsModifiablesEnBase(),
      ouvrables: CHAMPS_EMPLOYE_OUVRABLES,
      reservesRh: CHAMPS_RESERVES_RH_AFFICHES,
    };
  }

  /**
   * Redéfinit la liste blanche. Elle s'envoie **en entier**, jamais par delta.
   *
   * Même raisonnement que le jeu de rôles de `HRP-024` : un delta perdu en
   * route ouvrirait ou fermerait un champ sans que personne l'ait demandé, et
   * l'écran ne montre de toute façon qu'un état complet.
   *
   * Le schéma a déjà refusé la liste noire ; le filtre est **repassé ici**
   * parce qu'une règle de sécurité ne se délègue pas entièrement à la couche
   * qui la précède.
   */
  async definirChampsModifiables(champs: readonly string[]): Promise<ConfigurationChampsEmploye> {
    const retenus = [...new Set(champs.filter(estChampOuvrable))].sort();
    const refuses = champs.filter((cle) => !estChampOuvrable(cle));
    if (refuses.length > 0) {
      throw ApiException.conflict(`fields reserved to HR cannot be opened: ${refuses.join(', ')}`, [
        {
          field: 'champs',
          rule: REFUS_CHAMPS.CHAMP_RESERVE_RH,
          params: { champs: refuses.join(', ') },
        },
      ]);
    }

    const avant = await this.champsModifiablesEnBase();

    await this.prisma.db.$transaction(async (tx) => {
      await tx.tenant.update({
        where: { id: requireTenantId() },
        data: { employeeEditableFields: retenus },
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.CHAMPS_MODIFIABLES,
          resourceId: requireTenantId(),
          action: AUDIT_ACTIONS.MODIFIER,
          before: { champs: avant },
          after: { champs: retenus },
        },
        tx,
      );
    });

    return {
      champsModifiables: retenus,
      ouvrables: CHAMPS_EMPLOYE_OUVRABLES,
      reservesRh: CHAMPS_RESERVES_RH_AFFICHES,
    };
  }

  // -------------------------------------------------------------------------
  // Périmètre d'un employé — lu par la garde
  // -------------------------------------------------------------------------

  /**
   * Ce qu'un employé a le droit d'écrire sur son propre dossier.
   *
   * La liste noire est retirée **à la lecture** et non à l'écriture : une
   * ligne entrée par un autre chemin que l'écran — import, migration, main
   * sur la base — ne doit pas ouvrir ce que la documentation ferme (`CA-3`).
   */
  async perimetreEmploye(): Promise<PerimetreModifiableEmploye> {
    const [champsModifiables, personnalises] = await Promise.all([
      this.champsModifiablesEnBase(),
      this.prisma.db.customField.findMany({ where: { status: 'ACTIVE' } }),
    ]);

    return perimetreEffectif(champsModifiables, personnalises.map(fiche));
  }

  /**
   * Consigne une tentative refusée (`CA-2`).
   *
   * Hors transaction : il n'y en a pas, puisque rien n'a été écrit — et c'est
   * précisément ce que le journal doit retenir. L'entrée nomme **les champs
   * tentés**, parce qu'un refus qui ne dit que « non » rend l'incident
   * illisible six mois plus tard (`HRP-026`).
   */
  async consignerRefus(route: string, refuses: readonly ChampRefuse[]): Promise<void> {
    await this.audit.consignerDetache({
      resourceType: AUDIT_RESOURCES.EMPLOYE,
      action: AUDIT_ACTIONS.ACCES_REFUSE,
      after: {
        route,
        champs: refuses.map((refus) => refus.champ),
        motifs: refuses.map((refus) => refus.motif),
      },
    });
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private async champsModifiablesEnBase(): Promise<string[]> {
    const entreprise = await this.prisma.db.tenant.findFirst({
      where: { id: requireTenantId() },
      select: { employeeEditableFields: true },
    });
    if (!entreprise) throw ApiException.notFound('tenant');
    return [...entreprise.employeeEditableFields].sort();
  }

  private verifierValeursPossibles(type: string, valeurs: readonly string[]): void {
    if (type === 'LIST' && valeurs.length === 0) {
      throw ApiException.validation([
        { field: 'valeursPossibles', rule: REFUS_CHAMPS.VALEURS_LISTE_REQUISES },
      ]);
    }
    if (type !== 'LIST' && valeurs.length > 0) {
      throw ApiException.validation([
        { field: 'valeursPossibles', rule: REFUS_CHAMPS.VALEURS_LISTE_INTERDITES },
      ]);
    }
  }

  /** Traduit une violation d'unicité en 409 nommé, comme `HRP-033`. */
  private async creerOuRefuserLeDouble<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (erreur) {
      if (estViolationDUnicite(erreur)) {
        throw ApiException.conflict('custom field code already exists in this tenant', [
          { field: 'code', rule: REFUS_CHAMPS.CODE_EN_DOUBLE },
        ]);
      }
      throw erreur;
    }
  }

  private async consigner(
    tx: ClientChamps,
    action: string,
    resourceId: string,
    before: ChampPersonnaliseFiche | null,
    after: ChampPersonnaliseFiche | null,
  ): Promise<void> {
    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.CHAMP_PERSONNALISE,
        resourceId,
        action,
        before: (before as unknown as Valeurs | null) ?? null,
        after: (after as unknown as Valeurs | null) ?? null,
      },
      tx,
    );
  }
}

// ---------------------------------------------------------------------------
// Contrat de sortie
// ---------------------------------------------------------------------------

function fiche(ligne: {
  id: string;
  code: string;
  label: string;
  type: string;
  required: boolean;
  sensitive: boolean;
  employeeEditable: boolean;
  options: string[];
  displayOrder: number;
  status: string;
}): ChampPersonnaliseFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    libelle: ligne.label,
    type: ligne.type as ChampPersonnaliseFiche['type'],
    obligatoire: ligne.required,
    sensible: ligne.sensitive,
    modifiableParEmploye: ligne.employeeEditable,
    valeursPossibles: [...ligne.options],
    ordre: ligne.displayOrder,
    statut: ligne.status as ChampPersonnaliseFiche['statut'],
  };
}
