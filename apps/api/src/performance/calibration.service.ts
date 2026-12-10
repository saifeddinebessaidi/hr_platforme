import { Injectable } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  REFUS_CALIBRATION,
  distributionCalibration,
  type AjustementCalibrationInput,
  type CreerSessionCalibrationInput,
  type ParametresEvaluation,
  type SessionCalibrationCreee,
  type SessionCalibrationDetail,
  type SessionCalibrationResume,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { COMPTES_UTILISABLES } from '../workflow/population.service';
import { STATUT_EVALUATION } from './statuts';

/** Deux portes de lecture, une permission chacune (`HRP-017`, `CA-9`). */
export type PorteCalibration = 'GERER' | 'PARTICIPER';

export interface Appelant {
  userId: string;
  /** Le dossier de l'appelant, s'il en a un — pour `RG-EVA-02`. */
  dossierId: string | null;
}

const SELECTION_SESSION = {
  id: true,
  name: true,
  status: true,
  createdAt: true,
  closedAt: true,
  campaign: {
    select: { id: true, name: true, template: { select: { scaleMin: true, scaleMax: true } } },
  },
  createdBy: { select: { email: true } },
  closedBy: { select: { email: true } },
  _count: { select: { evaluations: true, ajustements: true } },
} as const;

/**
 * Sessions de calibration (`HRP-135`, `EXI-PER-11`, `RG-EVA-06`, `CA-3` à
 * `CA-9`).
 *
 * **La calibration ajuste un score déjà rendu**, jamais une note : la copie
 * du manager reste ce qu'il a écrit, et l'écart entre le score calculé
 * (`scoreDetail`, figé à la soumission, `HRP-083`) et le score retenu se lit
 * dans le registre des ajustements. **Rien n'est imposé** : la distribution
 * situe, elle ne propose aucun chiffre (`HRP-089`).
 *
 * **Une copie arrêtée n'entre pas en séance** (`CA-6`), posé deux fois —
 * service et déclencheur. **Clore conserve** (`CA-7`) : la session passe en
 * lecture seule, les ajustements sont en ajout seul derrière la porte des
 * évaluations.
 *
 * `Evaluation` reste hors de `SCOPED_MODELS` (`HRP-081`) : les lectures
 * **sortent de la portée**, c'est la permission — et pour un participant,
 * la **relation** à la session — qui tient l'accès.
 */
@Injectable()
export class CalibrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  // -------------------------------------------------------------------------
  // Paramètres d'entreprise — CA-8
  // -------------------------------------------------------------------------

  async parametres(): Promise<ParametresEvaluation> {
    const entreprise = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: requireTenantId() },
      select: { evaluationSecondLevelReview: true, evaluationCalibrationEnabled: true },
    });
    return {
      validationN2: entreprise.evaluationSecondLevelReview,
      calibration: entreprise.evaluationCalibrationEnabled,
    };
  }

  async modifierParametres(entree: ParametresEvaluation): Promise<ParametresEvaluation> {
    const avant = await this.parametres();
    if (avant.validationN2 === entree.validationN2 && avant.calibration === entree.calibration) {
      return avant; // Rien n'a changé, rien n'est consigné (`HRP-039`).
    }
    await this.prisma.db.$transaction(async (tx) => {
      await tx.tenant.update({
        where: { id: requireTenantId() },
        data: {
          evaluationSecondLevelReview: entree.validationN2,
          evaluationCalibrationEnabled: entree.calibration,
        },
      });
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.PARAMETRES_EVALUATION,
          resourceId: requireTenantId(),
          action: AUDIT_ACTIONS.CONFIGURER_EVALUATION,
          before: avant as unknown as Valeurs,
          after: entree as unknown as Valeurs,
        },
        tx as never,
      );
    });
    return entree;
  }

  // -------------------------------------------------------------------------
  // Lecture — CA-3, CA-9
  // -------------------------------------------------------------------------

  async lister(appelant: Appelant, porte: PorteCalibration): Promise<SessionCalibrationResume[]> {
    const sessions = await this.prisma.db.calibrationSession.findMany({
      where: porte === 'GERER' ? {} : { participants: { some: { userId: appelant.userId } } },
      orderBy: { createdAt: 'desc' },
      select: SELECTION_SESSION,
    });
    return sessions.map(resume);
  }

  async detail(
    appelant: Appelant,
    id: string,
    porte: PorteCalibration,
  ): Promise<SessionCalibrationDetail> {
    // `CA-9` — la relation dans le `where` : la session d'autrui n'est pas
    // lue, elle répond 404 (`HRP-081`).
    const session = await this.prisma.db.calibrationSession.findFirst({
      where:
        porte === 'GERER' ? { id } : { id, participants: { some: { userId: appelant.userId } } },
      select: SELECTION_SESSION,
    });
    if (!session) throw ApiException.notFound('calibration_session');

    const [inclusions, participants, ajustements] = await Promise.all([
      runWithoutAuthzScope(
        async () =>
          await this.prisma.db.calibrationSessionEvaluation.findMany({
            where: { sessionId: id },
            select: {
              evaluation: {
                select: {
                  id: true,
                  status: true,
                  submittedAt: true,
                  scoreHundredths: true,
                  employee: {
                    select: {
                      id: true,
                      firstName: true,
                      lastName: true,
                      departmentId: true,
                      department: { select: { name: true } },
                    },
                  },
                  evaluator: { select: { id: true, firstName: true, lastName: true } },
                },
              },
            },
          }),
      ),
      this.prisma.db.calibrationParticipant.findMany({
        where: { sessionId: id },
        select: { userId: true, user: { select: { email: true, employee: nomEmploye } } },
      }),
      this.prisma.db.calibrationAdjustment.findMany({
        where: { sessionId: id },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          evaluationId: true,
          scoreBeforeHundredths: true,
          scoreAfterHundredths: true,
          justification: true,
          submittedAt: true,
          createdAt: true,
          actor: { select: { email: true, employee: nomEmploye } },
          evaluation: { select: { employee: nomEmploye, submittedAt: true } },
        },
      }),
    ]);

    // Le score calculé est l'« avant » du **premier** ajustement du cycle en
    // cours — l'ajustement est en ajout seul, il se relit sans recalcul.
    const calcule = new Map<string, number>();
    for (const ajustement of ajustements) {
      const cycle = ajustement.evaluation.submittedAt?.getTime() ?? null;
      if (cycle !== ajustement.submittedAt.getTime()) continue;
      if (!calcule.has(ajustement.evaluationId)) {
        calcule.set(ajustement.evaluationId, ajustement.scoreBeforeHundredths);
      }
    }

    const copies = inclusions
      .map(({ evaluation }) => ({
        evaluationId: evaluation.id,
        evalue: {
          id: evaluation.employee.id,
          nom: nom(evaluation.employee),
          departement: evaluation.employee.department.name,
        },
        evaluateur: evaluation.evaluator
          ? { id: evaluation.evaluator.id, nom: nom(evaluation.evaluator) }
          : null,
        statut: STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE',
        scoreCentiemes: evaluation.scoreHundredths,
        scoreCalculeCentiemes: calcule.get(evaluation.id) ?? evaluation.scoreHundredths,
        ajustee: calcule.has(evaluation.id),
      }))
      .sort((a, b) => a.evalue.nom.localeCompare(b.evalue.nom, 'fr'));

    const distribution = distributionCalibration(
      inclusions.map(({ evaluation }) => ({
        evaluateurId: evaluation.evaluator?.id ?? null,
        evaluateurNom: evaluation.evaluator ? nom(evaluation.evaluator) : '—',
        departementId: evaluation.employee.departmentId,
        departementNom: evaluation.employee.department.name,
        scoreCentiemes: evaluation.scoreHundredths,
      })),
    );

    const ouverte = session.status === 'OPEN';
    return {
      ...resume(session),
      ouvertePar: session.createdBy?.email ?? null,
      closePar: session.closedBy?.email ?? null,
      echelle: {
        min: session.campaign.template.scaleMin,
        max: session.campaign.template.scaleMax,
      },
      participants: participants.map((participant) => ({
        userId: participant.userId,
        nom: participant.user.employee ? nom(participant.user.employee) : participant.user.email,
      })),
      copies,
      distribution,
      ajustementsDetail: ajustements.map((ajustement) => ({
        id: ajustement.id,
        evaluationId: ajustement.evaluationId,
        evalue: ajustement.evaluation.employee ? nom(ajustement.evaluation.employee) : '—',
        scoreAvantCentiemes: ajustement.scoreBeforeHundredths,
        scoreApresCentiemes: ajustement.scoreAfterHundredths,
        justification: ajustement.justification,
        acteur: ajustement.actor
          ? ajustement.actor.employee
            ? nom(ajustement.actor.employee)
            : ajustement.actor.email
          : null,
        le: ajustement.createdAt.toISOString(),
      })),
      // `CA-9` — vu d'un participant, la session se lit et ne s'écrit pas.
      actions: {
        ajuster: porte === 'GERER' && ouverte,
        cloturer: porte === 'GERER' && ouverte,
        inclure: porte === 'GERER' && ouverte,
      },
    };
  }

  // -------------------------------------------------------------------------
  // Écriture — CA-4, CA-6, CA-7
  // -------------------------------------------------------------------------

  async creer(
    appelant: Appelant,
    entree: CreerSessionCalibrationInput,
  ): Promise<SessionCalibrationCreee> {
    await this.exigerActivee();

    const campagne = await this.prisma.db.evaluationCampaign.findFirst({
      where: { id: entree.campagneId, status: { not: 'DRAFT' } },
      select: { id: true, name: true },
    });
    if (!campagne) throw ApiException.notFound('evaluation_campaign');

    const resultat = await this.prisma.db.$transaction(async (tx) => {
      const evaluations = await tx.evaluation.findMany({
        where: { campaignId: campagne.id, evaluatorId: { in: entree.evaluateurs } },
        select: {
          id: true,
          status: true,
          evaluator: { select: { userId: true, user: { select: { status: true } } } },
          sessionsCalibration: {
            where: { session: { status: 'OPEN' } },
            select: { id: true },
          },
        },
      });

      // `CA-6` — seules les copies **soumises** et libres entrent ; le reste
      // est compté, par motif, et dit dans la réponse.
      const incluses = evaluations.filter(
        (e) => e.status === 'SUBMITTED' && e.sessionsCalibration.length === 0,
      );
      if (incluses.length === 0) {
        throw ApiException.conflict('no submitted evaluation to calibrate', [
          { field: 'evaluateurs', rule: REFUS_CALIBRATION.AUCUNE_EVALUATION },
        ]);
      }

      const session = await tx.calibrationSession.create({
        data: {
          tenantId: requireTenantId(),
          campaignId: campagne.id,
          name: entree.nom,
          createdByUserId: appelant.userId,
        },
        select: { id: true },
      });
      await tx.calibrationSessionEvaluation.createMany({
        data: incluses.map((e) => ({
          tenantId: requireTenantId(),
          sessionId: session.id,
          evaluationId: e.id,
        })),
      });

      // `CA-9` — les participants sont les **évaluateurs réunis**, par leur
      // compte : c'est lui qui lit. Un évaluateur sans compte utilisable
      // n'est pas convié — il ne pourrait rien ouvrir.
      const participants = [
        ...new Set(
          incluses.flatMap((e) =>
            e.evaluator?.userId &&
            e.evaluator.user &&
            (COMPTES_UTILISABLES as readonly string[]).includes(e.evaluator.user.status)
              ? [e.evaluator.userId]
              : [],
          ),
        ),
      ].filter((userId) => userId !== appelant.userId);
      await tx.calibrationParticipant.createMany({
        data: participants.map((userId) => ({
          tenantId: requireTenantId(),
          sessionId: session.id,
          userId,
        })),
        skipDuplicates: true,
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.SESSION_CALIBRATION,
          resourceId: session.id,
          action: AUDIT_ACTIONS.CREER,
          before: null,
          after: {
            nom: entree.nom,
            campagneId: campagne.id,
            evaluations: incluses.map((e) => e.id),
            participants,
          } as unknown as Valeurs,
        },
        tx as never,
      );

      return {
        sessionId: session.id,
        convoques: participants,
        nonIncluses: {
          finalisees: evaluations.filter((e) => e.status === 'FINALIZED').length,
          nonSoumises: evaluations.filter((e) => e.status === 'TODO' || e.status === 'DRAFT')
            .length,
          dejaEnSession: evaluations.filter(
            (e) => e.status === 'SUBMITTED' && e.sessionsCalibration.length > 0,
          ).length,
        },
      };
    });

    // Après le commit : une panne de messagerie ne défait pas la session
    // (`HRP-060`).
    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.PERFORMANCE_CALIBRATION_CONVOCATION,
      destinataires: resultat.convoques,
      resourceId: resultat.sessionId,
      variables: { session: entree.nom, campagne: campagne.name },
    });

    return {
      session: await this.detail(appelant, resultat.sessionId, 'GERER'),
      nonIncluses: resultat.nonIncluses,
    };
  }

  async inclure(
    appelant: Appelant,
    id: string,
    evaluationId: string,
  ): Promise<SessionCalibrationDetail> {
    await this.prisma.db.$transaction(async (tx) => {
      const session = await this.sessionOuverte(tx, id);
      const evaluation = await tx.evaluation.findFirst({
        where: { id: evaluationId },
        select: {
          id: true,
          status: true,
          campaignId: true,
          evaluator: { select: { userId: true } },
          sessionsCalibration: { where: { session: { status: 'OPEN' } }, select: { id: true } },
        },
      });
      if (!evaluation) throw ApiException.notFound('evaluation');
      if (evaluation.campaignId !== session.campaignId) {
        throw ApiException.conflict('evaluation belongs to another campaign', [
          { field: 'evaluationId', rule: REFUS_CALIBRATION.AUTRE_CAMPAGNE },
        ]);
      }
      if (evaluation.status !== 'SUBMITTED') {
        // `CA-6` — une copie arrêtée ne se recalibre pas : la rouvrir est un
        // autre geste, avec son motif (`HRP-087`).
        throw ApiException.conflict(`evaluation ${evaluationId} cannot be calibrated`, [
          {
            field: 'evaluationId',
            rule:
              evaluation.status === 'FINALIZED'
                ? REFUS_CALIBRATION.EVALUATION_FINALISEE
                : REFUS_CALIBRATION.EVALUATION_NON_SOUMISE,
          },
        ]);
      }
      if (evaluation.sessionsCalibration.length > 0) {
        throw ApiException.conflict(`evaluation ${evaluationId} is already in a session`, [
          { field: 'evaluationId', rule: REFUS_CALIBRATION.EVALUATION_DEJA_EN_SESSION },
        ]);
      }

      await tx.calibrationSessionEvaluation.create({
        data: { tenantId: requireTenantId(), sessionId: id, evaluationId },
      });
      const evaluateur = evaluation.evaluator?.userId ?? null;
      if (evaluateur !== null && evaluateur !== appelant.userId) {
        await tx.calibrationParticipant.createMany({
          data: [{ tenantId: requireTenantId(), sessionId: id, userId: evaluateur }],
          skipDuplicates: true,
        });
      }
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.SESSION_CALIBRATION,
          resourceId: id,
          action: AUDIT_ACTIONS.INCLURE_CALIBRATION,
          before: null,
          after: { evaluationId } as unknown as Valeurs,
        },
        tx as never,
      );
    });
    return this.detail(appelant, id, 'GERER');
  }

  /**
   * `CA-4` — ajuster le score d'une copie en séance.
   *
   * **Écrit le score retenu sur la copie** (`scoreHundredths`), parce que
   * c'est lui que la finalisation fige et que la prime lit (`HRP-086`,
   * `HRP-120`) ; le détail du calcul (`scoreDetail`) reste celui de la
   * soumission, et l'ajustement — avant, après, justification, acteur,
   * session — est en ajout seul et au journal.
   */
  async ajuster(
    appelant: Appelant,
    id: string,
    entree: AjustementCalibrationInput,
  ): Promise<SessionCalibrationDetail> {
    await this.prisma.db.$transaction(async (tx) => {
      await this.sessionOuverte(tx, id);
      const inclusion = await tx.calibrationSessionEvaluation.findFirst({
        where: { sessionId: id, evaluationId: entree.evaluationId },
        select: {
          evaluation: {
            select: {
              id: true,
              status: true,
              employeeId: true,
              evaluatorId: true,
              submittedAt: true,
              scoreHundredths: true,
              template: { select: { scaleMin: true, scaleMax: true } },
            },
          },
        },
      });
      if (!inclusion) {
        throw ApiException.conflict(`evaluation ${entree.evaluationId} is not in this session`, [
          { field: 'evaluationId', rule: REFUS_CALIBRATION.EVALUATION_HORS_SESSION },
        ]);
      }
      const evaluation = inclusion.evaluation;

      // `RG-EVA-02` — nul n'ajuste sa propre copie, ni celle qu'il a rédigée.
      if (
        appelant.dossierId !== null &&
        (evaluation.employeeId === appelant.dossierId ||
          evaluation.evaluatorId === appelant.dossierId)
      ) {
        throw ApiException.forbidden('Own evaluation', [
          { field: 'evaluationId', rule: REFUS_CALIBRATION.PROPRE_EVALUATION },
        ]);
      }
      if (
        evaluation.status !== 'SUBMITTED' ||
        evaluation.scoreHundredths === null ||
        evaluation.submittedAt === null
      ) {
        throw ApiException.conflict(`evaluation ${evaluation.id} cannot be adjusted`, [
          {
            field: 'evaluationId',
            rule:
              evaluation.status === 'FINALIZED'
                ? REFUS_CALIBRATION.EVALUATION_FINALISEE
                : REFUS_CALIBRATION.EVALUATION_NON_SOUMISE,
          },
        ]);
      }

      const min = evaluation.template.scaleMin * 100;
      const max = evaluation.template.scaleMax * 100;
      if (entree.scoreCentiemes < min || entree.scoreCentiemes > max) {
        throw ApiException.validation([
          {
            field: 'scoreCentiemes',
            rule: REFUS_CALIBRATION.SCORE_HORS_ECHELLE,
            params: { min, max },
          },
        ]);
      }
      if (entree.scoreCentiemes === evaluation.scoreHundredths) {
        throw ApiException.validation([
          { field: 'scoreCentiemes', rule: REFUS_CALIBRATION.SCORE_INCHANGE },
        ]);
      }

      // Conditionné au score lu : deux ajustements simultanés ne s'écrasent
      // pas en silence (`HRP-062`).
      const ecrites = await tx.evaluation.updateMany({
        where: {
          id: evaluation.id,
          status: 'SUBMITTED',
          scoreHundredths: evaluation.scoreHundredths,
        },
        data: { scoreHundredths: entree.scoreCentiemes, version: { increment: 1 } },
      });
      if (ecrites.count === 0) {
        throw ApiException.conflict(`evaluation ${evaluation.id} changed meanwhile`, [
          { field: 'scoreCentiemes', rule: REFUS_CALIBRATION.SCORE_INCHANGE },
        ]);
      }

      await tx.calibrationAdjustment.create({
        data: {
          tenantId: requireTenantId(),
          sessionId: id,
          evaluationId: evaluation.id,
          scoreBeforeHundredths: evaluation.scoreHundredths,
          scoreAfterHundredths: entree.scoreCentiemes,
          justification: entree.justification,
          submittedAt: evaluation.submittedAt,
          actorUserId: appelant.userId,
        },
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.EVALUATION,
          resourceId: evaluation.id,
          action: AUDIT_ACTIONS.AJUSTER_SCORE,
          before: { scoreCentiemes: evaluation.scoreHundredths } as unknown as Valeurs,
          after: {
            scoreCentiemes: entree.scoreCentiemes,
            sessionId: id,
          } as unknown as Valeurs,
          reason: entree.justification,
        },
        tx as never,
      );
    });
    return this.detail(appelant, id, 'GERER');
  }

  /** `CA-7` — clore met en lecture seule et **conserve** les ajustements. */
  async cloturer(appelant: Appelant, id: string): Promise<SessionCalibrationDetail> {
    await this.prisma.db.$transaction(async (tx) => {
      const ecrites = await tx.calibrationSession.updateMany({
        where: { id, status: 'OPEN' },
        data: { status: 'CLOSED', closedAt: new Date(), closedByUserId: appelant.userId },
      });
      if (ecrites.count === 0) {
        await this.sessionOuverte(tx, id); // 404 ou 409 nommé.
      }
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.SESSION_CALIBRATION,
          resourceId: id,
          action: AUDIT_ACTIONS.CLOTURER,
          before: { statut: 'OUVERTE' } as unknown as Valeurs,
          after: { statut: 'CLOSE' } as unknown as Valeurs,
        },
        tx as never,
      );
    });
    return this.detail(appelant, id, 'GERER');
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private async exigerActivee(): Promise<void> {
    if (!(await this.parametres()).calibration) {
      throw ApiException.conflict('calibration is disabled', [
        { field: 'calibration', rule: REFUS_CALIBRATION.CALIBRATION_DESACTIVEE },
      ]);
    }
  }

  private async sessionOuverte(
    tx: ClientTransaction,
    id: string,
  ): Promise<{ id: string; campaignId: string }> {
    const session = await tx.calibrationSession.findFirst({
      where: { id },
      select: { id: true, status: true, campaignId: true },
    });
    if (!session) throw ApiException.notFound('calibration_session');
    if (session.status !== 'OPEN') {
      throw ApiException.conflict(`calibration session ${id} is closed`, [
        { field: 'statut', rule: REFUS_CALIBRATION.SESSION_CLOSE },
      ]);
    }
    return session;
  }
}

type ClientTransaction = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];

const nomEmploye = { select: { firstName: true, lastName: true } } as const;

function nom(personne: { firstName: string; lastName: string }): string {
  return `${personne.firstName} ${personne.lastName}`;
}

function resume(session: {
  id: string;
  name: string;
  status: 'OPEN' | 'CLOSED';
  createdAt: Date;
  closedAt: Date | null;
  campaign: { id: string; name: string };
  _count: { evaluations: number; ajustements: number };
}): SessionCalibrationResume {
  return {
    id: session.id,
    nom: session.name,
    campagne: { id: session.campaign.id, nom: session.campaign.name },
    statut: session.status === 'OPEN' ? 'OUVERTE' : 'CLOSE',
    ouverteLe: session.createdAt.toISOString(),
    closeLe: session.closedAt?.toISOString() ?? null,
    evaluations: session._count.evaluations,
    ajustements: session._count.ajustements,
  };
}
