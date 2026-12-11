import type { Prisma } from '../generated/prisma/client';
import {
  NOTIFICATION_TYPES,
  REFUS_OBJECTIF,
  jalonEchu,
  objectifClos,
  propositionALaCloture,
  type AjouterJalonInput,
  type CloturerObjectifInput,
  type CreerObjectifInput,
  type MettreAJourObjectifInput,
  type ModifierJalonInput,
  type ModifierObjectifInput,
  type Objectif,
  type RelationAuDossier,
  type StatutJalonInput,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type ValeurJson } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { requireTenantId } from '../common/tenant/tenant-context';
import { CompetencesService } from '../competences/competences.service';
import { NotificationService } from '../notifications/notification.service';
import { ouEvaluationLisible } from '../performance/acces';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('objectifs');

/** Ce que l'appelant détient, lu une fois par le contrôleur. */
export interface DroitsObjectif {
  userId: string;
  peutCreer: boolean;
  peutMettreAJour: boolean;
  /**
   * `mettre_a_jour` détenue au-delà de soi. Le rôle Employé implicite la
   * donne à tous en portée `propre` : sans ce drapeau, un auditeur ou un
   * responsable RH voyait le geste annoncé sur le dossier d'autrui, puis
   * recevait 404 en le tentant (`HRP-069` : une action annoncée est une action
   * que le serveur accepte).
   */
  mettreAJourSurAutrui: boolean;
}

const SELECTION_OBJECTIF = {
  id: true,
  employeeId: true,
  title: true,
  description: true,
  successCriterion: true,
  dueOn: true,
  weightHundredths: true,
  status: true,
  closedAt: true,
  meetingId: true,
  targetSkillId: true,
  targetSkillLevel: true,
  skillProposal: true,
  createdAt: true,
  createdBy: { select: { id: true, email: true } },
  targetSkill: { select: { label: true } },
  employee: {
    select: {
      userId: true,
      firstName: true,
      lastName: true,
      manager: { select: { userId: true } },
    },
  },
  milestones: {
    orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
    select: { id: true, label: true, dueOn: true, status: true, achievedOn: true },
  },
  updates: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      progressPercent: true,
      comment: true,
      createdAt: true,
      authorUserId: true,
      author: { select: { email: true } },
    },
  },
} satisfies Prisma.ObjectiveSelect;

type LigneObjectif = Awaited<ReturnType<ObjectifsService['lireLigne']>>;

function dateCivile(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function versDate(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

function aujourdhui(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Objectifs et plans de développement (HRP-126, `EXI-PER-10`).
 *
 * **Qui voit quoi est la portée** : `Objective` est dans `SCOPED_MODELS`, et
 * chaque route déclare sa permission (`HRP-017`). Les jalons et les mises à
 * jour n'y sont pas — ils s'atteignent **par** leur objectif, lu d'abord
 * sous la portée, si bien qu'un jalon d'un objectif hors périmètre répond
 * 404 sans une ligne de plus.
 *
 * **`CA-9` n'a pas une ligne de code** : l'objectif est attaché au dossier,
 * et la portée `equipe` est l'équipe du jour.
 */
@Injectable()
export class ObjectifsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly competences: CompetencesService,
  ) {}

  // -------------------------------------------------------------------------
  // Lecture — CA-6, CA-7
  // -------------------------------------------------------------------------

  /**
   * Les objectifs d'un dossier, sous la portée de la route. Le dossier est
   * lu d'abord : hors périmètre, 404 et non une liste vide (`HRP-045`).
   */
  async duDossier(employeId: string, droits: DroitsObjectif): Promise<Objectif[]> {
    const dossier = await this.prisma.db.employee.findFirst({
      where: { id: employeId },
      select: { id: true },
    });
    if (!dossier) throw ApiException.notFound('employee');

    const lignes = await this.prisma.db.objective.findMany({
      where: { employeeId: employeId },
      orderBy: [{ status: 'asc' }, { dueOn: 'asc' }, { id: 'asc' }],
      select: SELECTION_OBJECTIF,
    });
    const noms = await this.nomsDesAuteurs(lignes);
    return lignes.map((ligne) => this.projeter(ligne, droits, noms));
  }

  /**
   * `CA-6` — les objectifs de la période, sur l'écran d'évaluation.
   *
   * **La relation décide, pas la portée** (`HRP-081`) : l'évaluateur est
   * figé au lancement et peut ne plus être le manager ; l'évaluation est lue
   * par le `where` d'`ouEvaluationLisible`, puis les objectifs de l'évalué
   * **hors portée**. Lecture seule : on évalue avec, on ne les modifie pas ici.
   */
  async dePeriodeEvaluee(evaluationId: string, monDossierId: string): Promise<Objectif[]> {
    const evaluation = await this.prisma.db.evaluation.findFirst({
      where: { id: evaluationId, ...ouEvaluationLisible(monDossierId) },
      select: {
        employeeId: true,
        campaign: { select: { periodStart: true, periodEnd: true } },
      },
    });
    if (!evaluation) throw ApiException.notFound('evaluation');

    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.objective.findMany({
          where: {
            employeeId: evaluation.employeeId,
            // `objectifDeLaPeriode`, traduit en SQL : fixé avant la fin de la
            // période, échéant après son début.
            createdAt: { lt: new Date(evaluation.campaign.periodEnd.getTime() + 86_400_000) },
            dueOn: { gte: evaluation.campaign.periodStart },
          },
          orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
          select: SELECTION_OBJECTIF,
        }),
    );
    const noms = await this.nomsDesAuteurs(lignes);
    const lecture: DroitsObjectif = {
      userId: '',
      peutCreer: false,
      peutMettreAJour: false,
      mettreAJourSurAutrui: false,
    };
    return lignes.map((ligne) => this.projeter(ligne, lecture, noms));
  }

  async lire(objectifId: string, droits: DroitsObjectif): Promise<Objectif> {
    const ligne = await this.lireLigne(objectifId);
    const noms = await this.nomsDesAuteurs([ligne]);
    return this.projeter(ligne, droits, noms);
  }

  // -------------------------------------------------------------------------
  // Écriture — CA-1, CA-2, CA-8
  // -------------------------------------------------------------------------

  /** `CA-1` — critère de réussite et échéance obligatoires (schéma et `CHECK`). */
  async creer(
    employeId: string,
    entree: CreerObjectifInput,
    droits: DroitsObjectif,
  ): Promise<Objectif> {
    const dossier = await this.prisma.db.employee.findFirst({
      where: { id: employeId },
      select: { id: true, userId: true, firstName: true, lastName: true },
    });
    if (!dossier) throw ApiException.notFound('employee');
    this.refuserSiPropre(dossier.userId, droits.userId);

    if (entree.entretienId) await this.verifierEntretien(entree.entretienId, employeId);
    if (entree.competenceVisee) await this.verifierCompetence(entree.competenceVisee.competenceId);

    const tenantId = requireTenantId();
    const id = await this.prisma.db.$transaction(async (tx) => {
      const objectif = await tx.objective.create({
        data: {
          tenantId,
          employeeId: employeId,
          title: entree.intitule,
          description: entree.description ?? null,
          successCriterion: entree.critereReussite,
          dueOn: versDate(entree.echeance),
          weightHundredths: entree.ponderation ?? null,
          createdByUserId: droits.userId,
          meetingId: entree.entretienId ?? null,
          targetSkillId: entree.competenceVisee?.competenceId ?? null,
          targetSkillLevel: entree.competenceVisee?.niveau ?? null,
        },
        select: { id: true },
      });
      if (entree.jalons.length > 0) {
        await tx.objectiveMilestone.createMany({
          data: entree.jalons.map((jalon) => ({
            tenantId,
            objectiveId: objectif.id,
            label: jalon.libelle,
            dueOn: versDate(jalon.echeance),
          })),
        });
      }
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.OBJECTIF,
          resourceId: objectif.id,
          actorUserId: droits.userId,
          after: {
            employeId,
            intitule: entree.intitule,
            critereReussite: entree.critereReussite,
            echeance: entree.echeance,
            jalons: entree.jalons.length,
            competenceId: entree.competenceVisee?.competenceId ?? null,
          },
        },
        tx,
      );
      return objectif.id;
    });

    return this.lire(id, droits);
  }

  /**
   * Modifier un objectif **en cours**. `CA-8` : clos, il est figé — 409 au
   * service, déclencheur en base. La réécriture du critère avant clôture a
   * son verbe propre au journal (`critere_modifie`) ; le reste ne consigne
   * **que ce qui a changé**, et rien quand rien n'a changé (`HRP-039`).
   */
  async modifier(
    objectifId: string,
    entree: ModifierObjectifInput,
    droits: DroitsObjectif,
  ): Promise<Objectif> {
    const avant = await this.lireLigne(objectifId);
    this.refuserSiPropre(avant.employee.userId, droits.userId);
    this.refuserSiClos(avant.status);
    if (entree.competenceVisee) await this.verifierCompetence(entree.competenceVisee.competenceId);

    const data: Record<string, unknown> = {};
    const changes: Record<string, { avant: ValeurJson; apres: ValeurJson }> = {};
    const noter = (
      cle: string,
      colonne: string,
      valeurAvant: ValeurJson,
      valeurApres: ValeurJson | undefined,
      enBase: unknown,
    ): void => {
      if (valeurApres === undefined || valeurAvant === valeurApres) return;
      data[colonne] = enBase;
      changes[cle] = { avant: valeurAvant, apres: valeurApres };
    };
    noter('intitule', 'title', avant.title, entree.intitule, entree.intitule);
    noter('description', 'description', avant.description, entree.description, entree.description);
    noter(
      'critereReussite',
      'successCriterion',
      avant.successCriterion,
      entree.critereReussite,
      entree.critereReussite,
    );
    noter(
      'echeance',
      'dueOn',
      dateCivile(avant.dueOn),
      entree.echeance,
      entree.echeance === undefined ? undefined : versDate(entree.echeance),
    );
    noter(
      'ponderation',
      'weightHundredths',
      avant.weightHundredths,
      entree.ponderation,
      entree.ponderation,
    );
    if (entree.competenceVisee !== undefined) {
      const apres = entree.competenceVisee;
      if (
        (apres?.competenceId ?? null) !== avant.targetSkillId ||
        (apres?.niveau ?? null) !== avant.targetSkillLevel
      ) {
        data['targetSkillId'] = apres?.competenceId ?? null;
        data['targetSkillLevel'] = apres?.niveau ?? null;
        changes['competenceVisee'] = {
          avant:
            avant.targetSkillId === null
              ? null
              : { competenceId: avant.targetSkillId, niveau: avant.targetSkillLevel },
          apres,
        };
      }
    }
    if (Object.keys(data).length === 0) return this.lire(objectifId, droits);

    const { critereReussite, ...autres } = changes;
    await this.prisma.db.$transaction(async (tx) => {
      const { count } = await tx.objective.updateMany({
        where: { id: objectifId, status: 'EN_COURS' },
        data,
      });
      if (count !== 1) this.refuserSiClos('ATTEINT');

      if (critereReussite) {
        await this.audit.consigner(
          {
            action: AUDIT_ACTIONS.CRITERE_MODIFIE,
            resourceType: AUDIT_RESOURCES.OBJECTIF,
            resourceId: objectifId,
            actorUserId: droits.userId,
            before: { critereReussite: critereReussite.avant },
            after: { critereReussite: critereReussite.apres },
          },
          tx,
        );
      }
      if (Object.keys(autres).length > 0) {
        await this.audit.consigner(
          {
            action: AUDIT_ACTIONS.MODIFIER,
            resourceType: AUDIT_RESOURCES.OBJECTIF,
            resourceId: objectifId,
            actorUserId: droits.userId,
            before: Object.fromEntries(Object.entries(autres).map(([cle, v]) => [cle, v.avant])),
            after: Object.fromEntries(Object.entries(autres).map(([cle, v]) => [cle, v.apres])),
          },
          tx,
        );
      }
    });
    return this.lire(objectifId, droits);
  }

  /** `CA-2` — un jalon : libellé, échéance, statut. */
  async ajouterJalon(
    objectifId: string,
    entree: AjouterJalonInput,
    droits: DroitsObjectif,
  ): Promise<Objectif> {
    const objectif = await this.lireLigne(objectifId);
    this.refuserSiPropre(objectif.employee.userId, droits.userId);
    this.refuserSiClosPourJalon(objectif.status);

    await this.prisma.db.objectiveMilestone.create({
      data: {
        tenantId: requireTenantId(),
        objectiveId: objectifId,
        label: entree.libelle,
        dueOn: versDate(entree.echeance),
      },
    });
    return this.lire(objectifId, droits);
  }

  /** Une nouvelle échéance est un nouvel engagement : la notification d'échu repart. */
  async modifierJalon(
    objectifId: string,
    jalonId: string,
    entree: ModifierJalonInput,
    droits: DroitsObjectif,
  ): Promise<Objectif> {
    const objectif = await this.lireLigne(objectifId);
    this.refuserSiPropre(objectif.employee.userId, droits.userId);
    this.refuserSiClosPourJalon(objectif.status);
    const jalon = objectif.milestones.find((candidat) => candidat.id === jalonId);
    if (!jalon) throw ApiException.notFound('jalon_objectif');

    const nouvelleEcheance =
      entree.echeance !== undefined && entree.echeance !== dateCivile(jalon.dueOn)
        ? entree.echeance
        : undefined;
    await this.prisma.db.objectiveMilestone.update({
      where: { id: jalonId },
      data: {
        ...(entree.libelle !== undefined ? { label: entree.libelle } : {}),
        ...(nouvelleEcheance !== undefined
          ? { dueOn: versDate(nouvelleEcheance), overdueNotifiedAt: null }
          : {}),
      },
    });
    return this.lire(objectifId, droits);
  }

  // -------------------------------------------------------------------------
  // Suivi partagé — CA-3
  // -------------------------------------------------------------------------

  /**
   * Le statut d'un jalon, geste de suivi **partagé** : l'employé coche ce
   * qu'il a fait, le manager aussi. La date de réalisation est celle du
   * geste, posée au serveur.
   */
  async statutJalon(
    objectifId: string,
    jalonId: string,
    entree: StatutJalonInput,
    droits: DroitsObjectif,
  ): Promise<Objectif> {
    const objectif = await this.lireLigne(objectifId);
    this.refuserSiClosPourJalon(objectif.status);
    const jalon = objectif.milestones.find((candidat) => candidat.id === jalonId);
    if (!jalon) throw ApiException.notFound('jalon_objectif');
    if (jalon.status === entree.statut)
      return this.projeter(objectif, droits, await this.nomsDesAuteurs([objectif]));

    await this.prisma.db.objectiveMilestone.update({
      where: { id: jalonId },
      data: {
        status: entree.statut,
        achievedOn: entree.statut === 'ATTEINT' ? versDate(aujourdhui()) : null,
      },
    });
    return this.lire(objectifId, droits);
  }

  /**
   * `CA-3` — une mise à jour : enregistrée avec sa date et son auteur, en
   * ajout seul. Le titulaire renseigne → son manager **du jour** est notifié ;
   * quelqu'un d'autre commente → le titulaire l'est. Les notifications
   * partent **après le commit** (`HRP-060`).
   */
  async mettreAJour(
    objectifId: string,
    entree: MettreAJourObjectifInput,
    droits: DroitsObjectif,
  ): Promise<Objectif> {
    const avancement = entree.avancement ?? null;
    const commentaire = entree.commentaire?.trim() ? entree.commentaire.trim() : null;
    if (avancement === null && commentaire === null) {
      throw ApiException.validation([
        { field: 'avancement', rule: REFUS_OBJECTIF.MISE_A_JOUR_VIDE },
      ]);
    }

    const objectif = await this.lireLigne(objectifId);
    this.refuserSiClos(objectif.status);

    await this.prisma.db.objectiveUpdate.create({
      data: {
        tenantId: requireTenantId(),
        objectiveId: objectifId,
        authorUserId: droits.userId,
        progressPercent: avancement,
        comment: commentaire,
      },
    });

    const titulaire = objectif.employee.userId;
    const manager = objectif.employee.manager?.userId ?? null;
    try {
      if (titulaire !== null && titulaire === droits.userId) {
        if (manager !== null) {
          await this.notifications.envoyer({
            type: NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_AVANCEMENT,
            destinataires: [manager],
            resourceId: objectif.employeeId,
            variables: { employe: `${objectif.employee.firstName} ${objectif.employee.lastName}` },
          });
        }
      } else if (titulaire !== null) {
        await this.notifications.envoyer({
          type: NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_COMMENTAIRE,
          destinataires: [titulaire],
          resourceId: objectifId,
          variables: {},
        });
      }
    } catch (cause: unknown) {
      // La mise à jour est écrite : une panne de notification ne la défait pas.
      logger.error('Notification de mise à jour d’objectif non envoyée', {
        error: (cause as Error).message,
        objectifId,
      });
    }

    return this.lire(objectifId, droits);
  }

  // -------------------------------------------------------------------------
  // Clôture — CA-5, CA-8
  // -------------------------------------------------------------------------

  /**
   * Clore un objectif. Une **issue déclarée** et non déduite de l'avancement :
   * 100 % déclaré n'est pas « atteint » si le critère ne l'est pas, et c'est
   * précisément pourquoi le critère existe.
   */
  async cloturer(
    objectifId: string,
    entree: CloturerObjectifInput,
    droits: DroitsObjectif,
  ): Promise<Objectif> {
    const objectif = await this.lireLigne(objectifId);
    this.refuserSiPropre(objectif.employee.userId, droits.userId);
    this.refuserSiClos(objectif.status);

    const proposition = propositionALaCloture(entree.issue, objectif.targetSkillId !== null);
    await this.prisma.db.$transaction(async (tx) => {
      // Le commentaire de clôture s'écrit **avant** le passage au statut clos :
      // `hrp_objectif_enfant` refuse toute mise à jour sur un objectif clos, et
      // l'ordre inverse faisait échouer en 500 chaque clôture commentée. Si la
      // clôture est refusée ensuite, la transaction emporte le commentaire.
      const commentaire = entree.commentaire?.trim();
      if (commentaire) {
        await tx.objectiveUpdate.create({
          data: {
            tenantId: requireTenantId(),
            objectiveId: objectifId,
            authorUserId: droits.userId,
            progressPercent: null,
            comment: commentaire,
          },
        });
      }

      const { count } = await tx.objective.updateMany({
        where: { id: objectifId, status: 'EN_COURS' },
        data: { status: entree.issue, closedAt: new Date(), skillProposal: proposition },
      });
      if (count !== 1) this.refuserSiClos('ATTEINT');
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CLOTURER,
          resourceType: AUDIT_RESOURCES.OBJECTIF,
          resourceId: objectifId,
          actorUserId: droits.userId,
          before: { statut: 'EN_COURS' },
          after: { statut: entree.issue, critereReussite: objectif.successCriterion, proposition },
        },
        tx,
      );
    });

    // `CA-5` — le manager du jour est prévenu qu'une compétence attend sa
    // confirmation, sauf s'il vient de clore lui-même.
    const manager = objectif.employee.manager?.userId ?? null;
    if (proposition !== null && manager !== null && manager !== droits.userId) {
      try {
        await this.notifications.envoyer({
          type: NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_COMPETENCE_PROPOSEE,
          destinataires: [manager],
          resourceId: objectif.employeeId,
          variables: {
            employe: `${objectif.employee.firstName} ${objectif.employee.lastName}`,
            competence: objectif.targetSkill?.label ?? '',
          },
        });
      } catch (cause: unknown) {
        logger.error('Notification de compétence proposée non envoyée', {
          error: (cause as Error).message,
          objectifId,
        });
      }
    }
    return this.lire(objectifId, droits);
  }

  /**
   * `CA-5` — confirmer la compétence proposée. **La confirmation passe par la
   * porte ordinaire du référentiel** (`HRP-105`, `HRP-115`) : la source se
   * déduit de la relation, et c'est elle qui écrit la ligne — un second
   * chemin d'écriture aurait fini par ne plus vérifier l'échelle ni auditer
   * pareil.
   */
  async decider(
    objectifId: string,
    decision: 'CONFIRMEE' | 'ECARTEE',
    relation: RelationAuDossier,
    droits: DroitsObjectif,
  ): Promise<Objectif> {
    const objectif = await this.lireLigne(objectifId);
    this.refuserSiPropre(objectif.employee.userId, droits.userId);
    if (
      objectif.skillProposal !== 'PROPOSEE' ||
      objectif.targetSkillId === null ||
      objectif.targetSkillLevel === null
    ) {
      throw ApiException.conflict(REFUS_OBJECTIF.AUCUNE_PROPOSITION, [
        { field: 'competenceVisee', rule: REFUS_OBJECTIF.AUCUNE_PROPOSITION },
      ]);
    }

    if (decision === 'CONFIRMEE') {
      await this.competences.enregistrer(
        objectif.employeeId,
        { competenceId: objectif.targetSkillId, niveau: objectif.targetSkillLevel },
        relation,
        droits.userId,
      );
    }
    const { count } = await this.prisma.db.objective.updateMany({
      where: { id: objectifId, skillProposal: 'PROPOSEE' },
      data: { skillProposal: decision },
    });
    if (count !== 1) {
      throw ApiException.conflict(REFUS_OBJECTIF.AUCUNE_PROPOSITION, [
        { field: 'competenceVisee', rule: REFUS_OBJECTIF.AUCUNE_PROPOSITION },
      ]);
    }
    await this.audit.consigner({
      action: AUDIT_ACTIONS.MODIFIER,
      resourceType: AUDIT_RESOURCES.OBJECTIF,
      resourceId: objectifId,
      actorUserId: droits.userId,
      before: { proposition: 'PROPOSEE' },
      after: {
        proposition: decision,
        competenceId: objectif.targetSkillId,
        niveau: objectif.targetSkillLevel,
      },
    });
    return this.lire(objectifId, droits);
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /** L'objectif, **sous la portée** de la route : hors périmètre, 404. */
  async lireLigne(objectifId: string) {
    const ligne = await this.prisma.db.objective.findFirst({
      where: { id: objectifId },
      select: SELECTION_OBJECTIF,
    });
    if (!ligne) throw ApiException.notFound('objectif');
    return ligne;
  }

  /**
   * L'employé ne fixe, ne réécrit ni ne clôt **sa propre** cible — même un
   * responsable RH dont la portée couvre toute l'entreprise, lui compris.
   * 403 : il sait que son objectif existe (`HRP-085`, même partage).
   */
  private refuserSiPropre(titulaireUserId: string | null, acteurId: string): void {
    if (titulaireUserId !== null && titulaireUserId === acteurId) {
      throw ApiException.forbidden(REFUS_OBJECTIF.PROPRE, [
        { field: 'employeId', rule: REFUS_OBJECTIF.PROPRE },
      ]);
    }
  }

  private refuserSiClos(statut: Objectif['statut']): void {
    if (objectifClos(statut)) {
      throw ApiException.conflict(REFUS_OBJECTIF.CLOS, [
        { field: 'statut', rule: REFUS_OBJECTIF.CLOS, params: { statut } },
      ]);
    }
  }

  private refuserSiClosPourJalon(statut: Objectif['statut']): void {
    if (objectifClos(statut)) {
      throw ApiException.conflict(REFUS_OBJECTIF.JALON_SUR_CLOS, [
        { field: 'statut', rule: REFUS_OBJECTIF.JALON_SUR_CLOS, params: { statut } },
      ]);
    }
  }

  /** L'entretien d'origine doit être celui de **cet** employé (`HRP-091`). */
  private async verifierEntretien(entretienId: string, employeId: string): Promise<void> {
    const entretien = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.evaluationMeeting.findFirst({
          where: { id: entretienId },
          select: { evaluation: { select: { employeeId: true } } },
        }),
    );
    if (!entretien || entretien.evaluation.employeeId !== employeId) {
      throw ApiException.validation([
        { field: 'entretienId', rule: REFUS_OBJECTIF.ENTRETIEN_ETRANGER },
      ]);
    }
  }

  private async verifierCompetence(competenceId: string): Promise<void> {
    const competence = await this.prisma.db.skill.findFirst({
      where: { id: competenceId },
      select: { status: true },
    });
    if (!competence) throw ApiException.notFound('competence');
    if (competence.status === 'ARCHIVED') {
      throw ApiException.conflict(REFUS_OBJECTIF.COMPETENCE_ARCHIVEE, [
        { field: 'competenceVisee', rule: REFUS_OBJECTIF.COMPETENCE_ARCHIVEE },
      ]);
    }
  }

  /** Les auteurs, nommés par leur dossier, à défaut par leur compte. */
  private async nomsDesAuteurs(lignes: readonly LigneObjectif[]): Promise<Map<string, string>> {
    const ids = new Set<string>();
    for (const ligne of lignes) {
      if (ligne.createdBy) ids.add(ligne.createdBy.id);
      for (const maj of ligne.updates) if (maj.authorUserId) ids.add(maj.authorUserId);
    }
    if (ids.size === 0) return new Map();
    const dossiers = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findMany({
          where: { userId: { in: [...ids] } },
          select: { userId: true, firstName: true, lastName: true },
        }),
    );
    const noms = new Map<string, string>();
    for (const dossier of dossiers) {
      if (dossier.userId) noms.set(dossier.userId, `${dossier.firstName} ${dossier.lastName}`);
    }
    return noms;
  }

  private projeter(
    ligne: LigneObjectif,
    droits: DroitsObjectif,
    noms: Map<string, string>,
  ): Objectif {
    const jour = aujourdhui();
    const clos = objectifClos(ligne.status);
    const propre = ligne.employee.userId !== null && ligne.employee.userId === droits.userId;
    const dernierAvancement = ligne.updates.find((maj) => maj.progressPercent !== null);

    return {
      id: ligne.id,
      employeId: ligne.employeeId,
      intitule: ligne.title,
      description: ligne.description,
      critereReussite: ligne.successCriterion,
      echeance: dateCivile(ligne.dueOn),
      ponderation: ligne.weightHundredths,
      statut: ligne.status,
      avancement: dernierAvancement?.progressPercent ?? null,
      fixeLe: dateCivile(ligne.createdAt),
      fixeParNom: ligne.createdBy ? (noms.get(ligne.createdBy.id) ?? ligne.createdBy.email) : '',
      entretienId: ligne.meetingId,
      competenceVisee:
        ligne.targetSkillId === null || ligne.targetSkillLevel === null
          ? null
          : {
              competenceId: ligne.targetSkillId,
              libelle: ligne.targetSkill?.label ?? '',
              niveau: ligne.targetSkillLevel,
              proposition: ligne.skillProposal,
            },
      closLe: ligne.closedAt?.toISOString() ?? null,
      jalons: ligne.milestones.map((jalon) => {
        const echeance = dateCivile(jalon.dueOn);
        return {
          id: jalon.id,
          libelle: jalon.label,
          echeance,
          statut: jalon.status,
          realiseLe: jalon.achievedOn ? dateCivile(jalon.achievedOn) : null,
          echu: jalonEchu({ statut: jalon.status, echeance }, jour),
        };
      }),
      misesAJour: ligne.updates.map((maj) => ({
        id: maj.id,
        auteurNom: maj.authorUserId ? (noms.get(maj.authorUserId) ?? maj.author?.email ?? '') : '',
        avancement: maj.progressPercent,
        commentaire: maj.comment,
        le: maj.createdAt.toISOString(),
      })),
      actions: {
        modifier: droits.peutCreer && !clos && !propre,
        mettreAJour: droits.peutMettreAJour && !clos && (propre || droits.mettreAJourSurAutrui),
        cloturer: droits.peutCreer && !clos && !propre,
        confirmerCompetence: droits.peutCreer && !propre && ligne.skillProposal === 'PROPOSEE',
      },
    };
  }
}
