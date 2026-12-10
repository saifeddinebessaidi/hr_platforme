import { Injectable, Optional } from '@nestjs/common';
import {
  REFUS_CONGES,
  REFUS_STRUCTURE,
  type CreerDepartementInput,
  type CreerGradeInput,
  type CreerSiteInput,
  type DepartementFiche,
  type EffectifDepartement,
  type GradeFiche,
  type ModifierDepartementInput,
  type ModifierGradeInput,
  type ModifierSiteInput,
  type SiteFiche,
  type StructureStatut,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService, type ClientAudit } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  compterCitations,
  refuserSiCite as refuserSiCiteCommun,
  type TableCitante,
} from './citations';
import { creeraitUneBoucle, tableDesParents } from '../common/hierarchie';

/**
 * Sites, départements et grades : les trois entités de référence de
 * l'entreprise (HRP-033).
 *
 * Elles arrivent **avant** les employés (`HRP-036`) parce qu'un employé s'y
 * rattache dès sa création. L'écran qui les édite est `HRP-034` ; ce service
 * porte les règles, pour qu'elles ne dépendent pas de l'écran — l'import CSV
 * (`HRP-047`) et l'assistant de création d'entreprise (`HRP-048`) écriront les
 * mêmes lignes sans repasser par un formulaire.
 *
 * Deux règles tiennent tout le reste :
 *
 *  • **une hiérarchie de départements ne se referme pas sur elle-même**
 *    (`CA-1`), vérifié sur l'état lu en base par une fonction pure ;
 *  • **rien ne se supprime dès que c'est cité** (`CA-2`) — archiver retire des
 *    listes de saisie sans toucher aux dossiers qui citent la ligne.
 *
 * L'isolation tenant n'apparaît nulle part dans ce fichier, et c'est voulu :
 * l'extension Prisma (`HRP-011`) pose le `tenant_id` sur chaque requête. Deux
 * entreprises peuvent donc nommer leur département « Produit » sans se gêner
 * (`CA-3`), et une ligne d'une autre entreprise est simplement introuvable —
 * **404, jamais 403**.
 */

/** Une colonne qui cite une entité de structure. Décrite dans `citations.ts`. */
export type { TableCitante };

/**
 * Qui cite quoi.
 *
 * `employee` **n'existe pas encore** : elle arrive avec `HRP-036`. Décrite
 * ici plutôt qu'attendue, exactement comme `HierarchyService` décrit la même
 * table pour la résolution de portée — le jour où elle existera, seule cette
 * constante aura eu à l'attendre, et le refus de `CA-2` marchera sans qu'une
 * ligne de ce service change.
 */
export interface SourcesCitantes {
  site: readonly TableCitante[];
  departement: readonly TableCitante[];
  grade: readonly TableCitante[];
}

export const CITATIONS_EMPLOYE: SourcesCitantes = {
  site: [{ table: 'employee', column: 'site_id' }],
  departement: [{ table: 'employee', column: 'department_id' }],
  grade: [{ table: 'employee', column: 'grade_id' }],
};

/** Le client de transaction, vu par ce service. */
export type ClientStructure = Pick<
  PrismaService['db'],
  'site' | 'department' | 'grade' | 'journalAudit'
> &
  ClientAudit;

/** Code d'erreur PostgreSQL d'une violation d'unicité, remonté par Prisma. */
const UNICITE_VIOLEE = 'P2002';

function estViolationDUnicite(erreur: unknown): boolean {
  return (
    typeof erreur === 'object' &&
    erreur !== null &&
    (erreur as { code?: unknown }).code === UNICITE_VIOLEE
  );
}

/** `Decimal` de Prisma, ou `null`. Le journal et le contrat veulent du texte. */
function montant(valeur: { toFixed(decimales: number): string } | null): string | null {
  return valeur === null ? null : valeur.toFixed(2);
}

@Injectable()
export class StructureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    // `@Optional()` : ce n'est pas un service injectable mais une description
    // de tables. La suite d'intégration y substitue une table témoin tant que
    // `employee` n'existe pas (`HRP-036`).
    @Optional() private readonly citations: SourcesCitantes = CITATIONS_EMPLOYE,
  ) {}

  // -------------------------------------------------------------------------
  // Sites
  // -------------------------------------------------------------------------

  async listerSites(inclureArchives = false): Promise<SiteFiche[]> {
    const lignes = await this.prisma.db.site.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ name: 'asc' }],
      include: CALENDRIER_DU_SITE,
    });
    return lignes.map(ficheSite);
  }

  async creerSite(input: CreerSiteInput): Promise<SiteFiche> {
    const calendrierId = await this.resoudreCalendrier(input.calendrierJoursFeries ?? null);

    return this.prisma.db.$transaction(async (tx) => {
      const site = await this.creerOuRefuserLeDouble(
        () =>
          tx.site.create({
            data: {
              // Écrit explicitement parce que le type Prisma l'exige ; la
              // valeur est de toute façon réécrite sur le tenant en portée par
              // l'extension d'isolation (`HRP-011`).
              tenantId: requireTenantId(),
              code: input.code,
              name: input.nom,
              country: input.pays,
              city: input.ville,
              timeZone: input.fuseau,
              holidayCalendarId: calendrierId,
            },
            include: CALENDRIER_DU_SITE,
          }),
        REFUS_STRUCTURE.CODE_EN_DOUBLE,
        `site code "${input.code}"`,
      );

      const fiche = ficheSite(site);
      await this.consigner(tx, AUDIT_RESOURCES.SITE, AUDIT_ACTIONS.CREER, fiche.id, null, fiche);
      return fiche;
    });
  }

  async modifierSite(id: string, input: ModifierSiteInput): Promise<SiteFiche> {
    // Résolu **avant** la transaction et par le client filtré : un calendrier
    // d'une autre entreprise est invisible, donc inconnu, donc refusé.
    const calendrierId =
      input.calendrierJoursFeries === undefined
        ? undefined
        : await this.resoudreCalendrier(input.calendrierJoursFeries);

    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.site.findFirst({ where: { id }, include: CALENDRIER_DU_SITE });
      if (!avant) throw ApiException.notFound('site');

      const apres = await tx.site.update({
        where: { id },
        data: {
          ...(input.nom !== undefined ? { name: input.nom } : {}),
          ...(input.pays !== undefined ? { country: input.pays } : {}),
          ...(input.ville !== undefined ? { city: input.ville } : {}),
          ...(input.fuseau !== undefined ? { timeZone: input.fuseau } : {}),
          ...(calendrierId !== undefined ? { holidayCalendarId: calendrierId } : {}),
        },
        include: CALENDRIER_DU_SITE,
      });

      const fiche = ficheSite(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.SITE,
        AUDIT_ACTIONS.MODIFIER,
        id,
        ficheSite(avant),
        fiche,
      );
      return fiche;
    });
  }

  /** Archive ou réactive un site. Aucun dossier n'est touché. */
  async changerStatutSite(id: string, statut: StructureStatut): Promise<SiteFiche> {
    return this.changerStatut(AUDIT_RESOURCES.SITE, id, statut, {
      lire: (tx) => tx.site.findFirst({ where: { id }, include: CALENDRIER_DU_SITE }),
      ecrire: (tx) =>
        tx.site.update({ where: { id }, data: { status: statut }, include: CALENDRIER_DU_SITE }),
      fiche: ficheSite,
      nom: 'site',
    });
  }

  /** Supprime un site **inutilisé**. Cité quelque part : refus (`CA-2`). */
  async supprimerSite(id: string): Promise<void> {
    const site = await this.prisma.db.site.findFirst({ where: { id }, select: { id: true } });
    if (!site) throw ApiException.notFound('site');

    await this.refuserSiCite('site', this.citations.site, id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.site.delete({ where: { id } });
      await this.consigner(tx, AUDIT_RESOURCES.SITE, AUDIT_ACTIONS.SUPPRIMER, id, null, null);
    });
  }

  // -------------------------------------------------------------------------
  // Départements
  // -------------------------------------------------------------------------

  async listerDepartements(inclureArchives = false): Promise<DepartementFiche[]> {
    const lignes = await this.prisma.db.department.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ name: 'asc' }],
    });
    return lignes.map(ficheDepartement);
  }

  async creerDepartement(input: CreerDepartementInput): Promise<DepartementFiche> {
    const parentId = input.parentId ?? null;
    // Lu **avant** la transaction d'écriture et par le client filtré : un
    // parent d'une autre entreprise est invisible, donc introuvable, donc 404.
    if (parentId !== null) await this.exigerDepartement(parentId);

    return this.prisma.db.$transaction(async (tx) => {
      const departement = await this.creerOuRefuserLeDouble(
        () =>
          tx.department.create({
            data: { tenantId: requireTenantId(), code: input.code, name: input.nom, parentId },
          }),
        REFUS_STRUCTURE.CODE_EN_DOUBLE,
        `department code "${input.code}"`,
      );

      const fiche = ficheDepartement(departement);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.DEPARTEMENT,
        AUDIT_ACTIONS.CREER,
        fiche.id,
        null,
        fiche,
      );
      return fiche;
    });
  }

  /**
   * Modifie un département, **boucle refusée** (`CA-1`).
   *
   * La boucle est cherchée sur toute la chaîne, pas seulement sur le parent
   * immédiat : « A parent de B, puis B parent de A » se voit à l'œil nu, mais
   * « A → B → C, puis A sous C » est exactement la même faute trois écrans
   * plus loin.
   */
  async modifierDepartement(
    id: string,
    input: ModifierDepartementInput,
  ): Promise<DepartementFiche> {
    const avant = await this.exigerDepartement(id);

    if (input.parentId !== undefined) {
      const nouveauParent = input.parentId ?? null;
      if (nouveauParent !== null) await this.exigerDepartement(nouveauParent);

      const liens = await this.prisma.db.department.findMany({
        select: { id: true, parentId: true },
      });

      if (creeraitUneBoucle(tableDesParents(liens), id, nouveauParent)) {
        throw ApiException.conflict(`department ${id} cannot descend from its own subtree`, [
          { field: 'parentId', rule: REFUS_STRUCTURE.BOUCLE_DEPARTEMENT },
        ]);
      }
    }

    return this.prisma.db.$transaction(async (tx) => {
      const apres = await tx.department.update({
        where: { id },
        data: {
          ...(input.nom !== undefined ? { name: input.nom } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId ?? null } : {}),
        },
      });

      const fiche = ficheDepartement(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.DEPARTEMENT,
        AUDIT_ACTIONS.MODIFIER,
        id,
        ficheDepartement(avant),
        fiche,
      );
      return fiche;
    });
  }

  async changerStatutDepartement(id: string, statut: StructureStatut): Promise<DepartementFiche> {
    return this.changerStatut(AUDIT_RESOURCES.DEPARTEMENT, id, statut, {
      lire: (tx) => tx.department.findFirst({ where: { id } }),
      ecrire: (tx) => tx.department.update({ where: { id }, data: { status: statut } }),
      fiche: ficheDepartement,
      nom: 'department',
    });
  }

  /**
   * Supprime un département **vide** (`CA-2`).
   *
   * Deux citations le retiennent : ses sous-départements, et les employés qui
   * s'y rattachent. La seconde n'est comptable que lorsque `employee` existe
   * (`HRP-036`) — d'ici là elle vaut zéro, et la clé étrangère `Restrict`
   * posée par ce ticket reste le dernier rempart quoi qu'il arrive.
   */
  async supprimerDepartement(id: string): Promise<void> {
    await this.exigerDepartement(id);

    const enfants = await this.prisma.db.department.count({ where: { parentId: id } });
    if (enfants > 0) {
      throw ApiException.conflict(`department ${id} still has ${enfants} child department(s)`, [
        { field: 'id', rule: REFUS_STRUCTURE.ENTITE_REFERENCEE, params: { enfants } },
      ]);
    }

    await this.refuserSiCite('department', this.citations.departement, id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.department.delete({ where: { id } });
      await this.consigner(
        tx,
        AUDIT_RESOURCES.DEPARTEMENT,
        AUDIT_ACTIONS.SUPPRIMER,
        id,
        null,
        null,
      );
    });
  }

  /**
   * Nombre d'employés rattachés à un département.
   *
   * Exposé pour l'avertissement d'archivage de `HRP-034` (CA-3) : « ce
   * département porte 14 employés, confirmez-vous ? ». Vaut zéro tant que
   * `employee` n'existe pas.
   */
  async compterEmployesDuDepartement(id: string): Promise<number> {
    return compterCitations(this.prisma, this.citations.departement, id);
  }

  /**
   * Ce que porte un département, au moment de décider de l'archiver
   * (`HRP-034`, CA-3).
   *
   * Les deux chiffres, pas seulement les employés : archiver une branche
   * laisse ses sous-départements rattachés à une ligne hors d'usage, et c'est
   * une conséquence qu'il vaut mieux lire avant de confirmer qu'après.
   */
  async effectifDepartement(id: string): Promise<EffectifDepartement> {
    await this.exigerDepartement(id);

    const [employes, sousDepartements] = await Promise.all([
      this.compterEmployesDuDepartement(id),
      this.prisma.db.department.count({ where: { parentId: id } }),
    ]);

    return { employes, sousDepartements };
  }

  // -------------------------------------------------------------------------
  // Grades
  // -------------------------------------------------------------------------

  async listerGrades(inclureArchives = false): Promise<GradeFiche[]> {
    const lignes = await this.prisma.db.grade.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ level: 'asc' }],
    });
    return lignes.map(ficheGrade);
  }

  async creerGrade(input: CreerGradeInput): Promise<GradeFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const grade = await this.creerOuRefuserLeDouble(
        () =>
          tx.grade.create({
            data: {
              tenantId: requireTenantId(),
              code: input.code,
              name: input.nom,
              level: input.niveau,
              salaryMin: input.salaireMin ?? null,
              salaryMax: input.salaireMax ?? null,
            },
          }),
        REFUS_STRUCTURE.CODE_EN_DOUBLE,
        `grade code "${input.code}" or level ${input.niveau}`,
      );

      const fiche = ficheGrade(grade);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.GRADE,
        AUDIT_ACTIONS.CREER,
        fiche.id,
        null,
        fiche,
        CHAMPS_SALAIRE,
      );
      return fiche;
    });
  }

  async modifierGrade(id: string, input: ModifierGradeInput): Promise<GradeFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.grade.findFirst({ where: { id } });
      if (!avant) throw ApiException.notFound('grade');

      const apres = await this.creerOuRefuserLeDouble(
        () =>
          tx.grade.update({
            where: { id },
            data: {
              ...(input.nom !== undefined ? { name: input.nom } : {}),
              ...(input.niveau !== undefined ? { level: input.niveau } : {}),
              ...(input.salaireMin !== undefined ? { salaryMin: input.salaireMin ?? null } : {}),
              ...(input.salaireMax !== undefined ? { salaryMax: input.salaireMax ?? null } : {}),
            },
          }),
        REFUS_STRUCTURE.NIVEAU_EN_DOUBLE,
        `grade level ${String(input.niveau)}`,
      );

      const fiche = ficheGrade(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.GRADE,
        AUDIT_ACTIONS.MODIFIER,
        id,
        ficheGrade(avant),
        fiche,
        CHAMPS_SALAIRE,
      );
      return fiche;
    });
  }

  async changerStatutGrade(id: string, statut: StructureStatut): Promise<GradeFiche> {
    return this.changerStatut(AUDIT_RESOURCES.GRADE, id, statut, {
      lire: (tx) => tx.grade.findFirst({ where: { id } }),
      ecrire: (tx) => tx.grade.update({ where: { id }, data: { status: statut } }),
      fiche: ficheGrade,
      nom: 'grade',
      champsSensibles: CHAMPS_SALAIRE,
    });
  }

  async supprimerGrade(id: string): Promise<void> {
    const grade = await this.prisma.db.grade.findFirst({ where: { id }, select: { id: true } });
    if (!grade) throw ApiException.notFound('grade');

    await this.refuserSiCite('grade', this.citations.grade, id);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.grade.delete({ where: { id } });
      await this.consigner(tx, AUDIT_RESOURCES.GRADE, AUDIT_ACTIONS.SUPPRIMER, id, null, null);
    });
  }

  // -------------------------------------------------------------------------
  // Fabrique commune
  // -------------------------------------------------------------------------

  /**
   * Un **code** de calendrier devient un identifiant, ou rien (`HRP-056`,
   * CA-3).
   *
   * Le contrat porte le code et non l'identifiant : c'est la référence stable
   * d'une entité de référence, celle que citent déjà les fichiers d'import. Un
   * code inconnu est refusé plutôt qu'ignoré — accepter en silence laisserait
   * un site sans jours fériés sans que personne le sache, et c'est au moment
   * du décompte, six mois plus tard, que cela se verrait.
   */
  private async resoudreCalendrier(code: string | null | undefined): Promise<string | null> {
    if (code === null || code === undefined || code === '') return null;

    const calendrier = await this.prisma.db.holidayCalendar.findFirst({
      where: { code },
      select: { id: true },
    });
    if (!calendrier) {
      throw ApiException.validation([
        { field: 'calendrierJoursFeries', rule: REFUS_CONGES.CALENDRIER_INCONNU, params: { code } },
      ]);
    }

    return calendrier.id;
  }

  /** Lit un département de l'entreprise en portée, ou lève un 404. */
  private async exigerDepartement(id: string) {
    const departement = await this.prisma.db.department.findFirst({ where: { id } });
    if (!departement) throw ApiException.notFound('department');
    return departement;
  }

  /**
   * Archivage et réactivation, identiques pour les trois entités.
   *
   * Archiver **ne supprime rien** et ne touche aucun dossier : la ligne sort
   * des listes de saisie, les employés qui la citent la citent toujours. C'est
   * la même règle que la suspension d'une entreprise (`HRP-021`).
   */
  private async changerStatut<TLigne extends { id: string; status: StructureStatut }, TFiche>(
    resourceType: string,
    id: string,
    statut: StructureStatut,
    operations: {
      lire: (tx: ClientStructure) => Promise<TLigne | null>;
      ecrire: (tx: ClientStructure) => Promise<TLigne>;
      fiche: (ligne: TLigne) => TFiche;
      nom: string;
      champsSensibles?: readonly string[];
    },
  ): Promise<TFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await operations.lire(tx);
      if (!avant) throw ApiException.notFound(operations.nom);

      const apres = await operations.ecrire(tx);
      const fiche = operations.fiche(apres);

      await this.consigner(
        tx,
        resourceType,
        statut === 'ARCHIVED' ? AUDIT_ACTIONS.ARCHIVER : AUDIT_ACTIONS.MODIFIER,
        id,
        operations.fiche(avant) as unknown as Valeurs,
        fiche as unknown as Valeurs,
        operations.champsSensibles,
      );
      return fiche;
    });
  }

  /**
   * Traduit une violation d'unicité en **409 nommé**.
   *
   * La vérification préalable serait plus bavarde mais pas plus sûre : entre
   * le `SELECT` et l'`INSERT`, deux onglets ouverts suffisent. L'index unique
   * est l'arbitre ; ce qui se code ici, c'est la phrase rendue à l'écran.
   */
  private async creerOuRefuserLeDouble<T>(
    operation: () => Promise<T>,
    regle: string,
    description: string,
  ): Promise<T> {
    try {
      return await operation();
    } catch (erreur) {
      if (estViolationDUnicite(erreur)) {
        throw ApiException.conflict(`${description} already exists in this tenant`, [
          { field: 'code', rule: regle },
        ]);
      }
      throw erreur;
    }
  }

  /**
   * Refuse la suppression dès qu'une ligne cite l'entité (`CA-2`).
   *
   * Le comptage lui-même vit dans `citations.ts` : il sert aussi aux champs
   * personnalisés (`HRP-035`), et deux copies d'une règle d'intégrité
   * finissent par ne plus dire la même chose.
   */
  private async refuserSiCite(
    nom: string,
    sources: readonly TableCitante[],
    id: string,
  ): Promise<void> {
    await refuserSiCiteCommun(this.prisma, nom, sources, id, REFUS_STRUCTURE.ENTITE_REFERENCEE);
  }

  /** Une entrée d'audit, dans la transaction de l'opération (`HRP-026`, CA-4). */
  private async consigner(
    tx: ClientStructure,
    resourceType: string,
    action: string,
    resourceId: string,
    before: unknown,
    after: unknown,
    champsSensibles?: readonly string[],
  ): Promise<void> {
    await this.audit.consigner(
      {
        resourceType,
        resourceId,
        action,
        before: (before as Valeurs | null) ?? null,
        after: (after as Valeurs | null) ?? null,
        ...(champsSensibles ? { sensitiveFields: champsSensibles } : {}),
      },
      tx,
    );
  }
}

/** Le site rend le **code** de son calendrier, jamais l'identifiant. */
const CALENDRIER_DU_SITE = { holidayCalendar: { select: { code: true } } } as const;

/** Champs dont la valeur est masquée au journal sans `employes.salaire.consulter`. */
const CHAMPS_SALAIRE = ['salaireMin', 'salaireMax'] as const;

// ---------------------------------------------------------------------------
// Contrats de sortie
// ---------------------------------------------------------------------------

function ficheSite(ligne: {
  id: string;
  code: string;
  name: string;
  country: string;
  city: string;
  timeZone: string;
  holidayCalendar: { code: string } | null;
  status: StructureStatut;
}): SiteFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nom: ligne.name,
    pays: ligne.country,
    ville: ligne.city,
    fuseau: ligne.timeZone,
    calendrierJoursFeries: ligne.holidayCalendar?.code ?? null,
    statut: ligne.status,
  };
}

function ficheDepartement(ligne: {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
  managerEmployeeId: string | null;
  status: StructureStatut;
}): DepartementFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nom: ligne.name,
    parentId: ligne.parentId,
    responsableEmployeId: ligne.managerEmployeeId,
    statut: ligne.status,
  };
}

function ficheGrade(ligne: {
  id: string;
  code: string;
  name: string;
  level: number;
  salaryMin: { toFixed(decimales: number): string } | null;
  salaryMax: { toFixed(decimales: number): string } | null;
  status: StructureStatut;
}): GradeFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nom: ligne.name,
    niveau: ligne.level,
    salaireMin: montant(ligne.salaryMin),
    salaireMax: montant(ligne.salaryMax),
    statut: ligne.status,
  };
}
