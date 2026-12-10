import { Injectable } from '@nestjs/common';
import {
  PERMISSIONS,
  REFUS_GENERATEUR,
  porteDuLecteur,
  type DefinitionRapport,
  type DestinatairePartage,
  type EffectiveRights,
  type PartagesRapport,
  type PorteRapport,
  type RapportComposeVue,
  type RapportsComposes,
  type SaisieRapportCompose,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../../authz/authz-context';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { AuditService } from '../../common/audit/audit.service';
import { ApiException } from '../../common/errors/api-exception';
import { requireTenantId } from '../../common/tenant/tenant-context';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { designer } from '../planification/planifications.service';
import { GenerateurRapportsService, relireDefinition } from './generateur.service';

/**
 * Les rapports composés enregistrés (`HRP-132`, `CA-3`, `CA-8`).
 *
 * **Ce service n'enregistre qu'une question.** La définition ne porte aucun
 * chiffre et aucune population : celui qui ouvre le rapport la pose avec sa
 * propre porte (`CA-3`), et c'est `GenerateurRapportsService` qui calcule.
 *
 * **La relation ouvre, pas la portée** — `ComposedReport` n'est porté par
 * aucun employé et reste hors de `SCOPED_MODELS` (`HRP-119`, `HRP-129`) :
 * on lit un rapport parce qu'on l'a écrit ou parce qu'on l'a reçu, et la
 * condition est **dans le `where`** (`HRP-081`). Celui d'un autre répond 404.
 *
 * **Un auteur parti ne retire rien** (`CA-8`) : rien ne filtre sur son
 * statut, si bien que ceux qui ont reçu le rapport continuent de l'ouvrir —
 * à l'inverse des planifications (`HRP-129`), qu'on suspend parce qu'elles
 * **agissent** au nom de leur auteur ; un rapport partagé n'agit pas, il
 * attend qu'on l'ouvre. Ce qu'on perd, c'est l'auteur : personne ne peut
 * plus le modifier ni le partager. D'où la **reprise**, ouverte aux
 * détenteurs de `rapports.compose.gerer`, qui en fait leur rapport et se
 * consigne sous un verbe propre.
 */
@Injectable()
export class RapportsComposesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly attributions: RoleAssignmentService,
    private readonly generateur: GenerateurRapportsService,
    private readonly audit: AuditService,
  ) {}

  async lister(
    lecteurId: string,
    droits: EffectiveRights,
    porte: PorteRapport,
  ): Promise<RapportsComposes> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.composedReport.findMany({
          where: { ...ouLisible(lecteurId, droits), archivedAt: null },
          orderBy: { updatedAt: 'desc' },
          select: SELECTION,
        }),
    );
    return {
      rapports: lignes.map((ligne) => vue(ligne, lecteurId, droits)),
      executions: await this.generateur.executions(lecteurId, porte),
    };
  }

  async lire(id: string, lecteurId: string, droits: EffectiveRights): Promise<RapportComposeVue> {
    return vue(await this.exigerLisible(id, lecteurId, droits), lecteurId, droits);
  }

  /** La définition à calculer — un rapport archivé ne se calcule plus. */
  async definitionPourCalcul(
    id: string,
    lecteurId: string,
    droits: EffectiveRights,
  ): Promise<DefinitionRapport> {
    const ligne = await this.exigerLisible(id, lecteurId, droits);
    if (ligne.archivedAt) {
      throw ApiException.conflict('Archived composed report', [
        { field: 'statut', rule: REFUS_GENERATEUR.ARCHIVE },
      ]);
    }
    return relireDefinition(ligne.definition);
  }

  async creer(saisie: SaisieRapportCompose, acteurId: string): Promise<RapportComposeVue> {
    const id = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          const cree = await tx.composedReport.create({
            data: {
              tenantId: requireTenantId(),
              name: saisie.nom,
              definition: json(saisie.definition),
              createdByUserId: acteurId,
            },
            select: { id: true },
          });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.CREER,
              resourceType: AUDIT_RESOURCES.RAPPORT_COMPOSE,
              resourceId: cree.id,
              actorUserId: acteurId,
              after: aplatir(saisie.nom, saisie.definition),
            },
            tx,
          );
          return cree.id;
        }),
    );
    return this.relire(id, acteurId);
  }

  async modifier(
    id: string,
    saisie: SaisieRapportCompose,
    acteurId: string,
    droits: EffectiveRights,
  ): Promise<RapportComposeVue> {
    const avant = await this.exigerAuteur(id, acteurId, droits);
    const apres = aplatir(saisie.nom, saisie.definition);
    const precedent = aplatir(avant.name, avant.definition as DefinitionRapport);

    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          await tx.composedReport.update({
            where: { id },
            data: { name: saisie.nom, definition: json(saisie.definition) },
          });
          // Rien quand rien n'a changé (`HRP-039`) : une ligne « modifié »
          // sans différence ferait croire à un geste qui n'a pas eu lieu.
          if (JSON.stringify(precedent) !== JSON.stringify(apres)) {
            await this.audit.consigner(
              {
                action: AUDIT_ACTIONS.MODIFIER,
                resourceType: AUDIT_RESOURCES.RAPPORT_COMPOSE,
                resourceId: id,
                actorUserId: acteurId,
                before: precedent,
                after: apres,
              },
              tx,
            );
          }
        }),
    );
    return this.relire(id, acteurId);
  }

  /**
   * Remplace le jeu des destinataires **en entier** (`HRP-024`, `HRP-098`) :
   * c'est l'état en base qui fait l'avant, et l'audit porte le **diff**.
   *
   * Un destinataire doit pouvoir **ouvrir** le rapport : compte actif de
   * l'entreprise, détenteur d'une porte (`HRP-129`, `CA-4`, même contrôle).
   * Il n'a pas besoin de lire chaque indicateur — un indicateur fermé est
   * écarté à l'ouverture et dit (`HRP-069`) —, mais il lui en faut un : sans
   * quoi on lui partagerait un rapport qui ne s'ouvre pas.
   */
  async partager(
    id: string,
    saisie: PartagesRapport,
    acteurId: string,
    droits: EffectiveRights,
  ): Promise<RapportComposeVue> {
    const avant = await this.exigerAuteur(id, acteurId, droits);
    const definition = relireDefinition(avant.definition);
    const voulus = saisie.destinataires;

    if (new Set(voulus).size !== voulus.length) {
      throw ApiException.validation([
        { field: 'destinataires', rule: REFUS_GENERATEUR.PARTAGES_EN_DOUBLE },
      ]);
    }
    const eligibles = new Set(
      (await this.destinatairesEligibles(definition)).map((compte) => compte.userId),
    );
    const refuses = voulus.filter((userId) => userId === acteurId || !eligibles.has(userId));
    if (refuses.length > 0) {
      throw ApiException.validation([
        {
          field: 'destinataires',
          rule: REFUS_GENERATEUR.PARTAGE_NON_ELIGIBLE,
          params: { nombre: refuses.length },
        },
      ]);
    }

    const actuels = avant.shares.map((partage) => partage.userId);
    const ajoutes = voulus.filter((userId) => !actuels.includes(userId));
    const retires = actuels.filter((userId) => !voulus.includes(userId));
    if (ajoutes.length === 0 && retires.length === 0) return this.relire(id, acteurId);

    const tenantId = requireTenantId();
    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          if (retires.length > 0) {
            await tx.composedReportShare.deleteMany({
              where: { reportId: id, userId: { in: retires } },
            });
          }
          if (ajoutes.length > 0) {
            await tx.composedReportShare.createMany({
              data: ajoutes.map((userId) => ({
                tenantId,
                reportId: id,
                userId,
                sharedByUserId: acteurId,
              })),
            });
          }
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.PARTAGER,
              resourceType: AUDIT_RESOURCES.RAPPORT_COMPOSE,
              resourceId: id,
              actorUserId: acteurId,
              before: { destinataires: actuels },
              after: { destinataires: [...voulus], ajoutes, retires },
            },
            tx,
          );
        }),
    );
    return this.relire(id, acteurId);
  }

  async archiver(
    id: string,
    acteurId: string,
    droits: EffectiveRights,
  ): Promise<RapportComposeVue> {
    const avant = await this.exigerAuteur(id, acteurId, droits);
    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          await tx.composedReport.update({ where: { id }, data: { archivedAt: new Date() } });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.ARCHIVER,
              resourceType: AUDIT_RESOURCES.RAPPORT_COMPOSE,
              resourceId: id,
              actorUserId: acteurId,
              before: { nom: avant.name },
            },
            tx,
          );
        }),
    );
    return this.relire(id, acteurId);
  }

  /**
   * `CA-8` — reprendre le rapport d'un auteur parti.
   *
   * **Seulement s'il est parti** : prendre le rapport d'un collègue présent
   * serait une dépossession, et 409 dit que la porte n'existe pas ici. Le
   * repreneur sort de la liste des destinataires s'il y figurait — on ne se
   * partage pas un rapport à soi-même, et un déclencheur le refuse.
   */
  async reprendre(
    id: string,
    acteurId: string,
    droits: EffectiveRights,
  ): Promise<RapportComposeVue> {
    const avant = await this.exigerLisible(id, acteurId, droits);
    if (
      avant.createdBy.status === 'ACTIVE' ||
      avant.createdByUserId === acteurId ||
      avant.archivedAt
    ) {
      throw ApiException.conflict('Composed report author is still active', [
        { field: 'createur', rule: REFUS_GENERATEUR.REPRISE_SANS_OBJET },
      ]);
    }

    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          await tx.composedReportShare.deleteMany({ where: { reportId: id, userId: acteurId } });
          await tx.composedReport.update({ where: { id }, data: { createdByUserId: acteurId } });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.REPRENDRE,
              resourceType: AUDIT_RESOURCES.RAPPORT_COMPOSE,
              resourceId: id,
              actorUserId: acteurId,
              before: { auteur: avant.createdByUserId },
              after: { auteur: acteurId },
            },
            tx,
          );
        }),
    );
    return this.relire(id, acteurId);
  }

  /**
   * Les comptes à qui partager, avec la porte par laquelle ils liront.
   *
   * **La porte est celle que choisit l'écran** (`porteDuLecteur`) : la dire à
   * côté de chaque nom évite de croire qu'on envoie à un manager le chiffre
   * qu'on lit soi-même (`HRP-129`, même mention).
   */
  async destinatairesEligibles(
    definition: DefinitionRapport,
  ): Promise<readonly DestinatairePartage[]> {
    const comptes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.user.findMany({
          where: { status: 'ACTIVE' },
          select: COMPTE,
          orderBy: { email: 'asc' },
        }),
    );
    const droits = await this.attributions.effectiveRightsForMany(comptes.map((c) => c.id));
    return comptes.flatMap((compte) => {
      const porte = porteDuLecteur(
        definition.indicateurs,
        (p) => droits.get(compte.id)?.has(p) ?? false,
      );
      return porte ? [{ ...designer(compte), porte }] : [];
    });
  }

  // -------------------------------------------------------------------------

  private async relire(id: string, lecteurId: string): Promise<RapportComposeVue> {
    const droits = await this.attributions.effectiveRightsFor(lecteurId);
    return this.lire(id, lecteurId, droits);
  }

  private async exigerLisible(
    id: string,
    lecteurId: string,
    droits: EffectiveRights,
  ): Promise<Ligne> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.composedReport.findFirst({
          where: { id, ...ouLisible(lecteurId, droits) },
          select: SELECTION,
        }),
    );
    if (!ligne) throw ApiException.notFound('Rapport composé');
    return ligne;
  }

  /**
   * Modifier, partager, archiver : l'**auteur** seul. Un destinataire sait
   * que le rapport existe — il l'ouvre —, d'où un 403 nommé et non un 404
   * (`HRP-085`, même partage).
   */
  private async exigerAuteur(
    id: string,
    acteurId: string,
    droits: EffectiveRights,
  ): Promise<Ligne> {
    const ligne = await this.exigerLisible(id, acteurId, droits);
    if (ligne.createdByUserId !== acteurId) {
      throw ApiException.forbidden('Only the author can change a composed report', [
        { field: 'createur', rule: REFUS_GENERATEUR.RESERVE_A_L_AUTEUR },
      ]);
    }
    if (ligne.archivedAt) {
      throw ApiException.conflict('Archived composed report', [
        { field: 'statut', rule: REFUS_GENERATEUR.ARCHIVE },
      ]);
    }
    return ligne;
  }
}

// ---------------------------------------------------------------------------

/**
 * « Ce rapport m'est-il ouvert ? » — écrit **une fois**, pour la liste, la
 * lecture et le calcul.
 *
 * Auteur, destinataire, et — pour qui détient `rapports.compose.gerer` — un
 * rapport dont l'auteur est parti : sans quoi `CA-8` laisserait un rapport
 * que plus personne ne peut ni modifier ni reprendre, la reprise exigeant de
 * le voir.
 */
function ouLisible(lecteurId: string, droits: EffectiveRights): Prisma.ComposedReportWhereInput {
  const conditions: Prisma.ComposedReportWhereInput[] = [
    { createdByUserId: lecteurId },
    { shares: { some: { userId: lecteurId } } },
  ];
  if (droits.has(PERMISSIONS.RAPPORTS_COMPOSE_GERER)) {
    conditions.push({ createdBy: { status: { not: 'ACTIVE' } } });
  }
  return { OR: conditions };
}

const COMPTE = {
  id: true,
  email: true,
  employee: { select: { firstName: true, lastName: true } },
} as const;

const SELECTION = {
  id: true,
  name: true,
  definition: true,
  createdByUserId: true,
  createdAt: true,
  updatedAt: true,
  archivedAt: true,
  createdBy: { select: { ...COMPTE, status: true } },
  shares: { select: { userId: true, user: { select: COMPTE } }, orderBy: { sharedAt: 'asc' } },
} as const;

type Ligne = Prisma.ComposedReportGetPayload<{ select: typeof SELECTION }>;

function vue(ligne: Ligne, lecteurId: string, droits: EffectiveRights): RapportComposeVue {
  const auteur = ligne.createdByUserId === lecteurId;
  const gere = droits.has(PERMISSIONS.RAPPORTS_COMPOSE_GERER);
  const ouvert = ligne.archivedAt === null;
  const createurActif = ligne.createdBy.status === 'ACTIVE';

  return {
    id: ligne.id,
    nom: ligne.name,
    definition: ligne.definition as DefinitionRapport,
    createur: designer(ligne.createdBy),
    createurActif,
    // Les destinataires ne sont montrés qu'à l'auteur : un lecteur n'a pas à
    // savoir qui d'autre lit le même rapport.
    partages: auteur ? ligne.shares.map((partage) => designer(partage.user)) : [],
    creeLe: ligne.createdAt.toISOString(),
    modifieLe: ligne.updatedAt.toISOString(),
    archive: !ouvert,
    actions: {
      modifier: auteur && gere && ouvert,
      partager: auteur && gere && ouvert,
      archiver: auteur && gere && ouvert,
      reprendre: !auteur && gere && ouvert && !createurActif,
      exporter: ouvert && droits.has(PERMISSIONS.RAPPORTS_RH_EXPORTER),
    },
  };
}

/** Aplati pour le journal, qui transporte des valeurs simples (`HRP-097`). */
function aplatir(nom: string, definition: DefinitionRapport) {
  return {
    nom,
    domaine: definition.domaine,
    indicateurs: [...definition.indicateurs],
    dimensions: [...definition.dimensions],
    granularite: definition.granularite,
    periodeDebut: definition.periode.debut,
    periodeFin: definition.periode.fin,
    departementId: definition.filtres.departementId ?? null,
    siteId: definition.filtres.siteId ?? null,
    // « Sans grade » et « aucun filtre » sont deux choses : la première se
    // dit, la seconde est l'absence de valeur.
    gradeId:
      definition.filtres.gradeId === null ? 'SANS_GRADE' : (definition.filtres.gradeId ?? null),
    visualisation: definition.visualisation,
  };
}

function json(valeur: object): Prisma.InputJsonValue {
  return valeur as unknown as Prisma.InputJsonValue;
}
