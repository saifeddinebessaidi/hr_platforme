import { Injectable } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  PERMISSIONS,
  REFUS_CALIBRATION,
  SCOPES,
  grantedScope,
  resoudreValideurN2,
  type CopieAValider,
  type DecisionValidationInput,
  type SourceValidation,
  type ValidationAttendue,
} from '@hrp/shared';
import type { Request } from 'express';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { monDossierEventuel } from '../moi/mon-dossier';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { COMPTES_UTILISABLES } from '../workflow/population.service';
import { comptesDetenantEnEntreprise } from './population-rh';
import { ReouvertureService } from './reouverture.service';
import { ScoreService } from './score.service';

type ClientTransaction = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];

/** Ce que la soumission a désigné, à notifier **après** le commit (`HRP-060`). */
export interface DesignationN2 {
  evaluationId: string;
  source: SourceValidation;
  /** Le compte du N+2, quand il y en a un ; la population RH sinon. */
  valideurUserId: string | null;
  /** Comptes écartés de la population RH : l'évalué et l'évaluateur. */
  ecartes: string[];
  evalue: string;
  campagne: string;
}

export interface DecisionValidation {
  evaluationId: string;
  decision: 'VALIDER' | 'RENVOYER';
  valideeLe: string | null;
}

/**
 * Validation N+2 (`HRP-135`, `CA-1`, `CA-2`, `CA-8`).
 *
 * **Une condition sur la finalisation, pas un statut** : la copie reste
 * soumise, et c'est `reviewedAt` qui ouvre la porte des RH
 * (`retenuesAvantFinalisation`). Le circuit de R1 ne bouge donc pas d'une
 * ligne quand l'étape est désactivée — la campagne porte un instantané pris
 * au lancement, faux par défaut.
 *
 * **Le valideur est désigné à la soumission et figé avec elle** (`HRP-078`,
 * même instantané) : le manager de l'évaluateur ce jour-là, ou les RH comme
 * population (`HRP-063`). **La relation est dans le `where`** (`HRP-081`) :
 * la copie d'un autre N+2 n'est pas lue — 404 —, et `Evaluation` reste hors
 * de `SCOPED_MODELS`.
 *
 * **Renvoyer n'est pas un geste de plus** : c'est le pas en arrière
 * `SOUMISE → BROUILLON` de `HRP-087`, emprunté tel quel — un second chemin
 * aurait fini par ne pas défaire les mêmes colonnes ni prévenir le même
 * évaluateur (`HRP-089`, même arbitrage).
 */
@Injectable()
export class ValidationN2Service {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly reouverture: ReouvertureService,
    private readonly scores: ScoreService,
  ) {}

  // -------------------------------------------------------------------------
  // Désignation — appelée dans la transaction de la soumission
  // -------------------------------------------------------------------------

  async designerDans(tx: ClientTransaction, evaluationId: string): Promise<DesignationN2 | null> {
    const evaluation = await tx.evaluation.findFirstOrThrow({
      where: { id: evaluationId },
      select: {
        id: true,
        employeeId: true,
        evaluatorId: true,
        campaign: { select: { name: true, secondLevelReview: true } },
        employee: { select: { firstName: true, lastName: true, userId: true } },
        evaluator: { select: { managerId: true, userId: true } },
      },
    });

    // `CA-8` — l'étape désactivée ne laisse aucune trace sur la copie.
    if (!evaluation.campaign.secondLevelReview) return null;

    const n2Id = evaluation.evaluator?.managerId ?? null;
    // **Hors portée** : la soumission s'exécute sous celle de l'évaluateur,
    // son équipe directe, où son propre manager ne figure jamais — lu sous
    // elle, le N+2 était introuvable et toute copie partait aux RH (`CA-1`).
    const n2 =
      n2Id === null
        ? null
        : await runWithoutAuthzScope(
            async () =>
              await tx.employee.findFirst({
                where: { id: n2Id },
                select: {
                  id: true,
                  status: true,
                  userId: true,
                  user: { select: { status: true } },
                },
              }),
          );

    const valideur = resoudreValideurN2(
      n2 === null
        ? null
        : {
            employeId: n2.id,
            compteActif:
              n2.status !== 'LEFT' &&
              n2.user !== null &&
              (COMPTES_UTILISABLES as readonly string[]).includes(n2.user.status),
          },
      evaluation.employeeId,
      evaluation.evaluatorId,
    );

    await tx.evaluation.update({
      where: { id: evaluation.id },
      data: {
        reviewSource: valideur.source === 'N2' ? 'N2' : 'HR',
        reviewerId: valideur.source === 'N2' ? valideur.employeId : null,
        reviewedAt: null,
        reviewedByUserId: null,
      },
    });

    return {
      evaluationId: evaluation.id,
      source: valideur.source,
      valideurUserId: valideur.source === 'N2' ? (n2?.userId ?? null) : null,
      ecartes: [evaluation.employee.userId, evaluation.evaluator?.userId ?? null].filter(
        (id): id is string => id !== null,
      ),
      evalue: `${evaluation.employee.firstName} ${evaluation.employee.lastName}`,
      campagne: evaluation.campaign.name,
    };
  }

  /** `CA-1`, `CA-2` — prévenir le N+2, à défaut la population RH. */
  async notifier(designation: DesignationN2 | null): Promise<void> {
    if (designation === null) return;
    const destinataires =
      designation.valideurUserId !== null
        ? [designation.valideurUserId]
        : (
            await comptesDetenantEnEntreprise(
              this.prisma,
              PERMISSIONS.PERFORMANCE_EVALUATION_VALIDER,
            )
          ).filter((id) => !designation.ecartes.includes(id));

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_A_VALIDER,
      destinataires,
      resourceId: designation.evaluationId,
      variables: { evalue: designation.evalue, campagne: designation.campagne },
    });
  }

  // -------------------------------------------------------------------------
  // La file et la décision
  // -------------------------------------------------------------------------

  async file(requete: Request): Promise<ValidationAttendue[]> {
    const relation = await this.relation(requete);
    if (relation === null) return [];
    return this.attendues({ ...relation, status: 'SUBMITTED', reviewedAt: null });
  }

  /** La copie à relire — la même relation, dans le `where` (`HRP-081`). */
  async lire(requete: Request, id: string): Promise<CopieAValider> {
    const relation = await this.relation(requete);
    const [attendue] =
      relation === null
        ? []
        : await this.attendues({ ...relation, id, status: 'SUBMITTED', reviewedAt: null });
    if (!attendue) throw await this.refusHorsRelation(requete, id);

    const [score, textes] = await Promise.all([
      this.scores.lireEnSupervision(id),
      this.prisma.db.evaluation.findFirstOrThrow({
        where: { id },
        select: { strengths: true, improvements: true },
      }),
    ]);
    return {
      attendue,
      score,
      pointsForts: textes.strengths,
      axesAmelioration: textes.improvements,
    };
  }

  private async attendues(where: Record<string, unknown>): Promise<ValidationAttendue[]> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.evaluation.findMany({
          where,
          orderBy: { submittedAt: 'asc' },
          select: {
            id: true,
            reviewSource: true,
            submittedAt: true,
            scoreHundredths: true,
            campaign: { select: { id: true, name: true } },
            template: { select: { scaleMin: true, scaleMax: true } },
            employee: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                department: { select: { name: true } },
              },
            },
            evaluator: { select: { id: true, firstName: true, lastName: true } },
          },
        }),
    );

    return lignes.map((ligne) => ({
      evaluationId: ligne.id,
      campagne: { id: ligne.campaign.id, nom: ligne.campaign.name },
      evalue: {
        id: ligne.employee.id,
        nom: `${ligne.employee.firstName} ${ligne.employee.lastName}`,
        departement: ligne.employee.department.name,
      },
      evaluateur: ligne.evaluator
        ? {
            id: ligne.evaluator.id,
            nom: `${ligne.evaluator.firstName} ${ligne.evaluator.lastName}`,
          }
        : null,
      source: ligne.reviewSource === 'N2' ? 'N2' : 'RH',
      soumiseLe: (ligne.submittedAt ?? new Date(0)).toISOString(),
      scoreCentiemes: ligne.scoreHundredths,
      echelle: { min: ligne.template.scaleMin, max: ligne.template.scaleMax },
    }));
  }

  async decider(
    requete: Request,
    id: string,
    entree: DecisionValidationInput,
  ): Promise<DecisionValidation> {
    const relation = await this.relation(requete);
    const evaluation =
      relation === null
        ? null
        : await runWithoutAuthzScope(
            async () =>
              await this.prisma.db.evaluation.findFirst({
                where: { ...relation, id, reviewSource: { not: null } },
                select: { id: true, status: true, reviewedAt: true, campaignId: true },
              }),
          );

    if (!evaluation) throw await this.refusHorsRelation(requete, id);

    if (evaluation.status !== 'SUBMITTED' || evaluation.reviewedAt !== null) {
      throw ApiException.conflict(`evaluation ${id} has already been reviewed`, [
        { field: 'statut', rule: REFUS_CALIBRATION.DEJA_VALIDEE },
      ]);
    }

    if (entree.decision === 'RENVOYER') {
      // `HRP-087` — le pas en arrière déjà posé, avec son motif, son verbe
      // `renvoyer` au journal et sa notification à l'évaluateur figé.
      await this.reouverture.rouvrir(id, entree.motif ?? '', false);
      return { evaluationId: id, decision: 'RENVOYER', valideeLe: null };
    }

    const valideeLe = new Date();
    const userId = requete.auth?.userId ?? null;
    await this.prisma.db.$transaction(async (tx) => {
      // Conditionné à l'état de départ : deux validations simultanées ne
      // passent pas toutes les deux (`HRP-062`).
      const ecrites = await tx.evaluation.updateMany({
        where: { id, status: 'SUBMITTED', reviewedAt: null },
        data: { reviewedAt: valideeLe, reviewedByUserId: userId },
      });
      if (ecrites.count === 0) {
        throw ApiException.conflict(`evaluation ${id} has already been reviewed`, [
          { field: 'statut', rule: REFUS_CALIBRATION.DEJA_VALIDEE },
        ]);
      }
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.EVALUATION,
          resourceId: id,
          action: AUDIT_ACTIONS.VALIDER_EVALUATION,
          before: null,
          after: {
            valideeLe: valideeLe.toISOString(),
            campagneId: evaluation.campaignId,
          } as unknown as Valeurs,
        },
        tx as never,
      );
    });

    return { evaluationId: id, decision: 'VALIDER', valideeLe: valideeLe.toISOString() };
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * « Quelles copies m'attendent ? » — **la relation, jamais la portée** :
   * celles dont je suis le N+2 désigné, et celles confiées aux RH si je
   * détiens `valider` à l'échelle de l'entreprise (`HRP-063`). Jamais ma
   * propre copie ni celle que j'ai rédigée (`RG-EVA-02`), même pour un
   * responsable RH.
   */
  private async relation(requete: Request): Promise<Record<string, unknown> | null> {
    const dossier = await monDossierEventuel(this.prisma, requete);
    const rights = requete.auth?.rights;
    const rh =
      rights !== undefined &&
      grantedScope(rights, PERMISSIONS.PERFORMANCE_EVALUATION_VALIDER)?.scope === SCOPES.ENTREPRISE;

    const portes: Record<string, unknown>[] = [];
    if (dossier !== null) portes.push({ reviewSource: 'N2', reviewerId: dossier });
    if (rh) portes.push({ reviewSource: 'HR' });
    if (portes.length === 0) return null;

    return {
      OR: portes,
      ...(dossier !== null ? { NOT: [{ employeeId: dossier }, { evaluatorId: dossier }] } : {}),
    };
  }

  /**
   * Hors relation : **404** pour un tiers, qui ne lit pas la copie
   * (`HRP-081`) ; **403 consigné** pour l'évalué ou l'évaluateur, qui savent
   * qu'elle existe (`HRP-085`, même partage).
   */
  private async refusHorsRelation(requete: Request, id: string): Promise<ApiException> {
    const dossier = await monDossierEventuel(this.prisma, requete);
    if (dossier === null) return ApiException.notFound('evaluation');
    const sienne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.evaluation.findFirst({
          where: { id, OR: [{ employeeId: dossier }, { evaluatorId: dossier }] },
          select: { id: true },
        }),
    );
    if (!sienne) return ApiException.notFound('evaluation');

    await this.audit.consignerDetache({
      resourceType: AUDIT_RESOURCES.EVALUATION,
      resourceId: id,
      action: AUDIT_ACTIONS.SAISIE_REFUSEE,
      before: null,
      after: { geste: 'valider_evaluation' } as unknown as Valeurs,
    });
    return ApiException.forbidden('Own evaluation', [
      { field: 'evaluationId', rule: REFUS_CALIBRATION.PROPRE_EVALUATION },
    ]);
  }
}
