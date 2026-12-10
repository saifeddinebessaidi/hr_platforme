import { Injectable } from '@nestjs/common';
import {
  REFUS_MODELE,
  PONDERATION_TOTALE,
  STATUTS_CAMPAGNE_VERROUILLANTS,
  creerModeleSchema,
  etatPonderations,
  modeleModifiable,
  modifierModeleSchema,
  type CampagneBloquante,
  type CreerModeleInput,
  type CritereFiche,
  type EchelleLue,
  type ModeleFiche,
  type ModifierModeleInput,
  type PasEchelle,
  type StatutCampagne,
  type StatutModele,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { identifiantSql, tableExiste } from '../organisation/citations';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Modèles d'évaluation versionnés (HRP-075, `EXI-PER-01`, `RG-EVA-03`).
 *
 * Aucun contrôleur ici : les endpoints arrivent avec l'écran `PERF-MOD-001`
 * (`HRP-077`), comme ceux de la structure sont arrivés avec `HRP-034` et
 * ceux de la politique de congés avec `HRP-057`. Ce ticket livre le
 * **modèle** et les règles qui le gouvernent.
 *
 * Quatre décisions portent ce service.
 *
 * **Ce qui fige un modèle est l'usage, pas la publication** (`CA-1`,
 * `CA-4`). Un brouillon se modifie librement, un modèle publié que personne
 * n'utilise encore aussi : rien ne s'y rattache qu'on puisse rendre
 * illisible. La frontière est « une campagne lancée s'en sert », parce que
 * c'est exactement le moment où une évaluation peut exister.
 *
 * **« Utilisé » se compte, il ne se stocke pas.** Un drapeau poserait
 * aussitôt la question de qui le lève, et se périmerait au premier
 * lancement de campagne — même raisonnement que l'organigramme (`RG-ORG-01`)
 * et que le retard d'une demande (`HRP-065`). Le comptage décrit une table
 * qui n'existe pas encore, comme `SourcesCitantes` décrivait `employee`
 * avant `HRP-036`.
 *
 * **Une nouvelle version est une copie**, jamais une référence (`CA-2`) —
 * même arbitrage que l'instanciation d'une checklist (`HRP-055`) : un modèle
 * corrigé en mars ne doit pas réécrire la grille sur laquelle quelqu'un a
 * été évalué en janvier. Critères et échelle sont recopiés ligne à ligne.
 *
 * **Dupliquer et versionner sont deux gestes** (`CA-2`, `CA-6`). La version
 * garde la lignée — même `parentId`, rang suivant — et sert à faire évoluer
 * une politique ; la duplication crée une **lignée neuve**, et sert à partir
 * d'une grille existante pour en écrire une autre. Les confondre aurait fait
 * d'une grille « Entretien annuel » la version 7 d'une grille « Période
 * d'essai », et l'historique aurait menti.
 */

/** La table que `HRP-078` livrera. Décrite ici, comme `SourcesCitantes`. */
const TABLE_CAMPAGNE = 'evaluation_campaign';

/** Une ligne de campagne verrouillante, telle que le SQL brut la rend. */
interface LigneCampagneBloquante {
  template_id: string;
  id: string;
  name: string;
  status: string;
}

/** Statuts de campagne : français au contrat, anglais en base (`HRP-075`). */
const STATUT_CAMPAGNE_DEPUIS_BASE: Readonly<Record<string, StatutCampagne>> = {
  DRAFT: 'BROUILLON',
  LAUNCHED: 'LANCEE',
  CLOSED: 'CLOTUREE',
};

const STATUT_CAMPAGNE_VERS_BASE: Readonly<Record<StatutCampagne, string>> = {
  BROUILLON: 'DRAFT',
  LANCEE: 'LAUNCHED',
  CLOTUREE: 'CLOSED',
};

@Injectable()
export class ModeleEvaluationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  async lister(inclureArchives = false): Promise<ModeleFiche[]> {
    const lignes = await this.prisma.db.evaluationTemplate.findMany({
      where: inclureArchives ? {} : { status: { not: 'ARCHIVED' } },
      include: { criteria: { orderBy: { position: 'asc' } } },
      orderBy: [{ createdAt: 'desc' }],
    });

    const bloquantes = await this.bloquantesPour(lignes.map((ligne) => ligne.id));
    return lignes.map((ligne) => fiche(ligne, bloquantes.get(ligne.id) ?? []));
  }

  async lire(id: string): Promise<ModeleFiche> {
    const ligne = await this.exiger(id);
    return fiche(ligne, await this.campagnesBloquantes(id));
  }

  // -------------------------------------------------------------------------
  // Écriture
  // -------------------------------------------------------------------------

  /** Un modèle naît **en brouillon** : en sortir est un geste tracé. */
  async creer(saisie: CreerModeleInput): Promise<ModeleFiche> {
    const input = this.valider(creerModeleSchema, saisie);

    return this.prisma.db.$transaction(async (tx) => {
      const modele = await tx.evaluationTemplate.create({
        data: {
          tenantId: requireTenantId(),
          name: input.nom,
          description: input.description ?? null,
          status: 'DRAFT',
          version: 1,
          scaleMin: input.echelle.minimum,
          scaleMax: input.echelle.maximum,
          scaleStep: input.echelle.pas === 'DEMI_POINT' ? 'HALF' : 'UNIT',
          scaleLabels: (input.echelle.libelles ?? {}) as object,
          criteria: {
            create: input.criteres.map((critere) => ({
              tenantId: requireTenantId(),
              label: critere.libelle,
              guidance: critere.consigne ?? null,
              weight: critere.ponderation,
              position: critere.ordre,
              required: critere.obligatoire,
              exclusionAllowed: critere.exclusionAutorisee ?? false,
            })),
          },
        },
        include: { criteria: { orderBy: { position: 'asc' } } },
      });

      const resultat = fiche(modele);
      await this.consigner(tx, AUDIT_ACTIONS.CREER, resultat.id, null, resultat);
      return resultat;
    });
  }

  /**
   * Modifie un modèle **encore modifiable** (`CA-4`).
   *
   * Le refus nomme sa raison, et c'est ce qui permet à l'écran de proposer le
   * bon geste : « créez une nouvelle version » pour un modèle en service,
   * rien du tout pour un modèle archivé.
   *
   * Les critères se remplacent **en bloc** : la somme doit faire cent, et un
   * delta obligerait à recomposer la liste pour la vérifier — c'est-à-dire à
   * envoyer la liste.
   */
  async modifier(id: string, saisie: ModifierModeleInput): Promise<ModeleFiche> {
    const input = this.valider(modifierModeleSchema, saisie);
    const avant = await this.exiger(id);
    await this.exigerModifiable(id, STATUT_DEPUIS_BASE[avant.status] ?? 'BROUILLON');

    return this.prisma.db.$transaction(async (tx) => {
      if (input.criteres !== undefined) {
        await tx.evaluationCriterion.deleteMany({ where: { templateId: id } });
        await tx.evaluationCriterion.createMany({
          data: input.criteres.map((critere) => ({
            tenantId: requireTenantId(),
            templateId: id,
            label: critere.libelle,
            guidance: critere.consigne ?? null,
            weight: critere.ponderation,
            position: critere.ordre,
            required: critere.obligatoire,
            exclusionAllowed: critere.exclusionAutorisee ?? false,
          })),
        });
      }

      const apres = await tx.evaluationTemplate.update({
        where: { id },
        data: {
          ...(input.nom !== undefined ? { name: input.nom } : {}),
          ...(input.description !== undefined ? { description: input.description ?? null } : {}),
          ...(input.echelle !== undefined
            ? {
                scaleMin: input.echelle.minimum,
                scaleMax: input.echelle.maximum,
                scaleStep: input.echelle.pas === 'DEMI_POINT' ? 'HALF' : 'UNIT',
                scaleLabels: (input.echelle.libelles ?? {}) as object,
              }
            : {}),
        },
        include: { criteria: { orderBy: { position: 'asc' } } },
      });

      const resultat = fiche(apres);
      await this.consigner(tx, AUDIT_ACTIONS.MODIFIER, id, fiche(avant), resultat);
      return resultat;
    });
  }

  /**
   * Publie un brouillon : il devient choisissable par une campagne.
   *
   * **C'est ici, et nulle part ailleurs, que `RG-EVA-03` est exigée**
   * (`HRP-076`). Une grille se construit critère par critère ; refuser
   * l'enregistrement tant qu'elle ne fait pas cent obligerait à la saisir
   * d'un trait, ou à inventer des poids provisoires qu'on oublierait de
   * corriger. L'écran affiche le total en direct, la publication tranche.
   *
   * **422 et non 409**, à l'inverse du refus d'immuabilité : ici la saisie
   * *est* en cause — c'est la grille qu'il faut corriger, pas la situation
   * qui s'y oppose. Et le refus porte **le total obtenu et l'écart**
   * (`CA-1`) : « la somme doit faire 100 % » ferait recompter à la main une
   * grille de douze critères.
   */
  async publier(id: string): Promise<ModeleFiche> {
    const avant = await this.exiger(id);
    if (avant.status !== 'DRAFT') {
      throw ApiException.conflict(`template ${id} is not a draft`, [
        { field: 'statut', rule: REFUS_MODELE.MODELE_ARCHIVE },
      ]);
    }

    exigerPonderationsCompletes(
      (avant.criteria ?? []).map((critere) => ({ ponderation: critere.weight })),
    );

    return this.changerStatut(id, 'PUBLISHED', AUDIT_ACTIONS.MODIFIER);
  }

  /**
   * Archive un modèle : il ne se choisit plus, et **rien ne disparaît**.
   *
   * Autorisé même sur un modèle en service — retirer une grille du service ne
   * réécrit aucune évaluation passée, et l'interdire enfermerait l'entreprise
   * dans sa première grille.
   */
  async archiver(id: string): Promise<ModeleFiche> {
    await this.exiger(id);
    return this.changerStatut(id, 'ARCHIVED', AUDIT_ACTIONS.ARCHIVER);
  }

  /**
   * Nouvelle version d'une grille (`CA-1`, `CA-2`).
   *
   * La copie est **indépendante** : les évaluations déjà faites restent
   * rattachées à la version qui les a produites, et rien de ce qu'on écrira
   * dans la nouvelle ne les touche.
   *
   * Le rang suit la **lignée** et non le modèle d'origine : versionner la
   * version 3 donne la version 4, pas une seconde version 2.
   */
  async nouvelleVersion(id: string): Promise<ModeleFiche> {
    const source = await this.exiger(id);
    const racine = source.parentId ?? source.id;

    const dernier = await this.prisma.db.evaluationTemplate.aggregate({
      where: { OR: [{ id: racine }, { parentId: racine }] },
      _max: { version: true },
    });

    return this.copier(source, {
      nom: source.name,
      parentId: racine,
      version: (dernier._max.version ?? source.version) + 1,
      action: AUDIT_ACTIONS.CREER,
    });
  }

  /**
   * Duplique un modèle dans une **lignée neuve** (`CA-6`).
   *
   * À distinguer de `nouvelleVersion` : on part d'une grille existante pour
   * en écrire une autre, pas pour faire évoluer la même. Confondre les deux
   * aurait fait d'« Entretien annuel » la version 7 de « Période d'essai »,
   * et l'historique aurait menti.
   */
  async dupliquer(id: string, nom: string): Promise<ModeleFiche> {
    const source = await this.exiger(id);
    return this.copier(source, { nom, parentId: null, version: 1, action: AUDIT_ACTIONS.CREER });
  }

  // -------------------------------------------------------------------------
  // Usage — compté, jamais stocké
  // -------------------------------------------------------------------------

  /**
   * Une campagne lancée se sert-elle de ce modèle (`CA-1`) ?
   *
   * **En SQL brut**, pour la raison de `compterCitations` : la table des
   * campagnes n'existe qu'avec `HRP-078`, et la décrire évite de faire
   * dépendre une règle d'intégrité d'un modèle Prisma qui n'est pas écrit.
   * Conséquence à ne pas perdre de vue — le SQL brut traverse l'extension
   * d'isolation sans être filtré : le `tenant_id` est posé **à la main**, et
   * il vient du contexte.
   *
   * Le déclencheur `hrp_evaluation_template_immuable` pose la même règle en
   * base, et c'est voulu : l'écran n'est pas le seul chemin d'écriture.
   */
  async estUtilise(modeleId: string): Promise<boolean> {
    return (await this.campagnesBloquantes(modeleId)).length > 0;
  }

  /**
   * **Quelles** campagnes le verrouillent (`HRP-080`, `CA-2`).
   *
   * Nommées et non comptées : « cette grille sert une campagne lancée »
   * laisse chercher laquelle parmi douze, et c'est la première chose qu'on
   * demande en lisant le refus.
   */
  async campagnesBloquantes(modeleId: string): Promise<readonly CampagneBloquante[]> {
    return (await this.bloquantesPour([modeleId])).get(modeleId) ?? [];
  }

  /** La même question pour une liste : une requête, pas une par ligne. */
  private async bloquantesPour(ids: readonly string[]): Promise<Map<string, CampagneBloquante[]>> {
    const parModele = new Map<string, CampagneBloquante[]>();
    if (ids.length === 0) return parModele;
    if (!(await tableExiste(this.prisma, TABLE_CAMPAGNE))) return parModele;

    // Les statuts verrouillants sont **déclarés** (`STATUTS_CAMPAGNE_VERROUILLANTS`)
    // et traduits ici vers la base, plutôt qu'écrits en `<> 'DRAFT'` : une
    // négation aurait fait verrouiller d'office tout statut ajouté demain,
    // sans que personne ait décidé qu'il le devait.
    const lignes = await this.prisma.db.$queryRawUnsafe<LigneCampagneBloquante[]>(
      `SELECT ${identifiantSql('template_id')},
              ${identifiantSql('id')},
              ${identifiantSql('name')},
              ${identifiantSql('status')}
         FROM ${identifiantSql(TABLE_CAMPAGNE)}
        WHERE ${identifiantSql('tenant_id')} = $1::uuid
          AND ${identifiantSql('template_id')} = ANY($2::uuid[])
          AND ${identifiantSql('status')}::text = ANY($3::text[])
        ORDER BY ${identifiantSql('name')} ASC`,
      requireTenantId(),
      [...ids],
      STATUTS_CAMPAGNE_VERROUILLANTS.map((statut) => STATUT_CAMPAGNE_VERS_BASE[statut]),
    );

    for (const ligne of lignes) {
      const liste = parModele.get(ligne.template_id) ?? [];
      liste.push({
        id: ligne.id,
        nom: ligne.name,
        statut: STATUT_CAMPAGNE_DEPUIS_BASE[ligne.status] ?? 'LANCEE',
      });
      parModele.set(ligne.template_id, liste);
    }

    return parModele;
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private async copier(
    source: LigneModele,
    options: { nom: string; parentId: string | null; version: number; action: string },
  ): Promise<ModeleFiche> {
    const criteres = await this.prisma.db.evaluationCriterion.findMany({
      where: { templateId: source.id },
      orderBy: { position: 'asc' },
    });

    return this.prisma.db.$transaction(async (tx) => {
      const copie = await tx.evaluationTemplate.create({
        data: {
          tenantId: requireTenantId(),
          name: options.nom,
          description: source.description,
          // `CA-6` — la copie naît en brouillon : on la relit avant de s'en
          // servir, et c'est le seul moment où elle se corrige librement.
          status: 'DRAFT',
          version: options.version,
          parentId: options.parentId,
          scaleMin: source.scaleMin,
          scaleMax: source.scaleMax,
          scaleStep: source.scaleStep,
          scaleLabels: source.scaleLabels as object,
          criteria: {
            create: criteres.map((critere) => ({
              tenantId: requireTenantId(),
              label: critere.label,
              guidance: critere.guidance,
              weight: critere.weight,
              position: critere.position,
              required: critere.required,
              exclusionAllowed: critere.exclusionAllowed,
            })),
          },
        },
        include: { criteria: { orderBy: { position: 'asc' } } },
      });

      const resultat = fiche(copie);
      await this.consigner(tx, options.action, resultat.id, null, {
        ...resultat,
        copieDe: source.id,
      } as unknown as ModeleFiche);
      return resultat;
    });
  }

  private async changerStatut(
    id: string,
    statut: 'PUBLISHED' | 'ARCHIVED',
    action: string,
  ): Promise<ModeleFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.evaluationTemplate.findFirst({
        where: { id },
        include: { criteria: { orderBy: { position: 'asc' } } },
      });
      if (!avant) throw ApiException.notFound('evaluation template');

      const apres = await tx.evaluationTemplate.update({
        where: { id },
        data: { status: statut },
        include: { criteria: { orderBy: { position: 'asc' } } },
      });

      const resultat = fiche(apres);
      await this.consigner(
        tx,
        action,
        id,
        { statut: avant.status } as unknown as ModeleFiche,
        { statut: apres.status } as unknown as ModeleFiche,
      );
      return resultat;
    });
  }

  private async exigerModifiable(id: string, statut: StatutModele): Promise<void> {
    const bloquantes = await this.campagnesBloquantes(id);
    const verdict = modeleModifiable({ statut, utilise: bloquantes.length > 0 });
    if (verdict.autorise) return;

    const regle = verdict.refus ?? REFUS_MODELE.MODELE_UTILISE;

    // `HRP-080` — **la tentative refusée part au journal d'audit**, à
    // l'inverse des refus ordinaires qui restent des incidents
    // d'exploitation (`HRP-061`). Changer la grille sous des évaluations en
    // cours est exactement ce qu'une contestation vient vérifier des mois
    // plus tard : « quelqu'un a-t-il essayé ? » doit avoir une réponse.
    // Consignée **hors transaction** — il n'y en a pas : rien n'a été écrit.
    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.MODELE_EVALUATION,
      resourceId: id,
      action: AUDIT_ACTIONS.MODIFICATION_REFUSEE,
      before: null,
      after: {
        refus: regle,
        campagnes: bloquantes.map((campagne) => campagne.nom),
      } as unknown as Valeurs,
    });

    // **409 et non 422** : la saisie est bien formée, c'est la situation qui
    // s'y oppose — un 422 ferait relire le formulaire là où il faut créer une
    // version (`HRP-061`, même arbitrage).
    //
    // Le refus **nomme les campagnes** (`CA-2`) : sans elles, il faudrait
    // parcourir la liste des campagnes pour savoir laquelle s'y oppose.
    throw ApiException.conflict(`evaluation template ${id} is no longer editable`, [
      {
        field: 'id',
        rule: regle,
        params: {
          campagnes: bloquantes.map((campagne) => campagne.nom).join(', '),
          nombre: bloquantes.length,
        },
      },
    ]);
  }

  private async exiger(id: string): Promise<LigneModele> {
    const ligne = await this.prisma.db.evaluationTemplate.findFirst({
      where: { id },
      include: { criteria: { orderBy: { position: 'asc' } } },
    });
    if (!ligne) throw ApiException.notFound('evaluation template');
    return ligne;
  }

  private valider<T>(
    schema: { safeParse(valeur: unknown): { success: boolean; data?: T; error?: unknown } },
    saisie: unknown,
  ): T {
    const resultat = schema.safeParse(saisie);
    if (!resultat.success || resultat.data === undefined) {
      throw ApiException.validation(detailsDe(resultat.error));
    }
    return resultat.data;
  }

  private async consigner(
    tx: Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0],
    action: string,
    resourceId: string,
    before: ModeleFiche | null,
    after: ModeleFiche | null,
  ): Promise<void> {
    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.MODELE_EVALUATION,
        resourceId,
        action,
        before: (before as unknown as Valeurs | null) ?? null,
        after: (after as unknown as Valeurs | null) ?? null,
      },
      tx as never,
    );
  }
}

/**
 * `RG-EVA-03` à la publication (`HRP-076`, `CA-1`, `CA-4`, `CA-5`).
 *
 * **Aucune tolérance** : une égalité d'entiers, et c'est tout l'intérêt des
 * centièmes de pour cent. `33,33 × 3 = 99,99 %` est refusé, `33,33 + 33,33 +
 * 33,34` passe — ce qu'une somme de flottants n'aurait su dire ni dans un
 * sens ni dans l'autre.
 *
 * Une grille **vide** reçoit son propre refus : « aucun critère » et « il
 * manque 5 % » n'appellent pas la même correction, et un message unique
 * aurait fait chercher une erreur d'arrondi devant une liste vide.
 */
function exigerPonderationsCompletes(criteres: readonly { ponderation: number }[]): void {
  const etat = etatPonderations(criteres);
  if (etat.complet) return;

  if (etat.criteres === 0) {
    throw ApiException.validation([{ field: 'criteres', rule: REFUS_MODELE.AUCUN_CRITERE }]);
  }

  throw ApiException.validation([
    {
      field: 'criteres',
      rule: REFUS_MODELE.PONDERATIONS_HORS_CENT,
      // Le total **et** l'écart : l'un dit où l'on en est, l'autre ce qu'il
      // reste à faire, et l'écran n'a pas à soustraire pour le savoir.
      params: { total: etat.total, ecart: etat.ecart, attendu: PONDERATION_TOTALE },
    },
  ]);
}

// ---------------------------------------------------------------------------
// Contrat de sortie
// ---------------------------------------------------------------------------

interface LigneCritere {
  id: string;
  label: string;
  guidance: string | null;
  weight: number;
  position: number;
  required: boolean;
  exclusionAllowed: boolean;
}

interface LigneModele {
  id: string;
  name: string;
  description: string | null;
  status: string;
  version: number;
  parentId: string | null;
  scaleMin: number;
  scaleMax: number;
  scaleStep: 'UNIT' | 'HALF';
  scaleLabels: unknown;
  createdAt: Date;
  criteria?: LigneCritere[];
}

/**
 * Statuts : français au contrat, anglais en base.
 *
 * Même convention que le statut d'une demande de congé (`HRP-060`) : la
 * table parle anglais comme le reste du schéma, le contrat d'API parle la
 * langue du produit. La traduction vit **ici**, à la frontière, et nulle
 * part ailleurs.
 */
const STATUT_DEPUIS_BASE: Readonly<Record<string, StatutModele>> = {
  DRAFT: 'BROUILLON',
  PUBLISHED: 'PUBLIE',
  ARCHIVED: 'ARCHIVE',
};

function fiche(
  ligne: LigneModele,
  campagnesBloquantes: readonly CampagneBloquante[] = [],
): ModeleFiche {
  return {
    id: ligne.id,
    nom: ligne.name,
    description: ligne.description,
    statut: STATUT_DEPUIS_BASE[ligne.status] ?? 'BROUILLON',
    version: ligne.version,
    parentId: ligne.parentId,
    echelle: echelle(ligne),
    criteres: (ligne.criteria ?? []).map(ficheCritere),
    // Deux formes d'un même fait, calculées ensemble : l'une se teste,
    // l'autre se lit. Les calculer séparément aurait permis à un `utilise`
    // vrai de côtoyer une liste vide.
    utilise: campagnesBloquantes.length > 0,
    campagnesBloquantes,
    creeLe: ligne.createdAt.toISOString(),
  };
}

function echelle(ligne: LigneModele): EchelleLue {
  const libelles = (ligne.scaleLabels ?? {}) as Record<string, string>;
  return {
    minimum: ligne.scaleMin,
    maximum: ligne.scaleMax,
    pas: (ligne.scaleStep === 'HALF' ? 'DEMI_POINT' : 'ENTIER') as PasEchelle,
    ...(Object.keys(libelles).length > 0 ? { libelles } : {}),
  };
}

function ficheCritere(ligne: LigneCritere): CritereFiche {
  return {
    id: ligne.id,
    libelle: ligne.label,
    consigne: ligne.guidance,
    ponderation: ligne.weight,
    ordre: ligne.position,
    obligatoire: ligne.required,
    exclusionAutorisee: ligne.exclusionAllowed,
  };
}

function detailsDe(erreur: unknown): { field: string; rule: string }[] {
  const issues = (erreur as { issues?: { path?: unknown[]; message?: string }[] } | undefined)
    ?.issues;
  return (issues ?? []).map((issue) => ({
    field: (issue.path ?? []).join('.') || 'corps',
    rule: issue.message ?? 'invalide',
  }));
}
