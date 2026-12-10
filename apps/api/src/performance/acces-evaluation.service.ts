import { Injectable } from '@nestjs/common';
import { REFUS_EVALUATION, verdictEvaluateur } from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Le refus de l'espace de saisie (HRP-085, `RG-EVA-02`, `CA-EVA-01`).
 *
 * **Un seul endroit, parce que la règle est absolue.** La saisie, le score et
 * la fiche chargent tous l'évaluation par `(id, evaluatorId)` : trois
 * `findFirst` qui ratent, et trois façons possibles de dire pourquoi. Ce
 * service répond à la question une fois, et les trois lèvent ce qu'il rend.
 *
 * **Il n'est consulté que sur le chemin d'échec.** Le filtre reste dans le
 * `where` (`HRP-081`) : l'évaluation d'autrui n'est pas lue puis refusée,
 * elle n'est pas lue. La seconde question — « celle-ci me concernerait-elle
 * ? » — ne se pose donc que quand la première n'a rien rendu, et elle ne
 * révèle rien : son auteur sait déjà qu'une campagne le concerne, elle lui a
 * été annoncée.
 *
 * **Deux refus et non un** (`HRP-063`, même arbitrage que l'auto-validation
 * d'une demande de congé) :
 *
 * - l'**évalué lui-même** reçoit un **403** consigné au journal d'audit
 *   (`CA-2`). Un 404 serait un mensonge, et surtout il ne laisserait aucune
 *   trace de la tentative ;
 * - **tout autre** reçoit un **404**, responsable RH compris (`CA-3`) : son
 *   rôle ne lui ouvre pas la saisie, et dire « 403 » lui apprendrait
 *   l'existence d'une ligne qu'il ne doit pas toucher.
 */
@Injectable()
export class AccesEvaluationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Rend l'exception à lever quand le chargement par `(id, evaluatorId)` n'a
   * rien trouvé.
   *
   * Elle est **rendue et non levée** : l'appelant écrit `throw await …`, si
   * bien que le point de sortie reste chez lui et qu'aucune lecture ne se
   * poursuit après coup par inadvertance.
   */
  async refus(acteurId: string, evaluationId: string): Promise<ApiException> {
    // L'isolation par entreprise reste posée par l'extension Prisma globale
    // (`HRP-011`) ; `Evaluation` n'est pas dans `SCOPED_MODELS` (`HRP-081`),
    // la portée n'a donc rien à lever ici.
    const evaluation = await this.prisma.db.evaluation.findFirst({
      where: { id: evaluationId },
      select: { id: true, employeeId: true, evaluatorId: true, campaignId: true },
    });

    if (!evaluation) return ApiException.notFound('evaluation');

    const verdict = verdictEvaluateur(acteurId, {
      evalueId: evaluation.employeeId,
      evaluateurId: evaluation.evaluatorId,
    });

    // `EVALUATEUR` ne peut pas se produire — le `where` de l'appelant l'aurait
    // trouvée. S'il se produisait, c'est que les deux lectures divergent, et
    // un 404 est la réponse prudente.
    if (verdict !== 'AUTO_EVALUATION') return ApiException.notFound('evaluation');

    // Consigné **hors transaction** : il n'y en a pas, rien n'a été écrit
    // (`HRP-080`, même forme). `before` nul — rien n'a été remplacé.
    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.EVALUATION,
      resourceId: evaluationId,
      action: AUDIT_ACTIONS.SAISIE_REFUSEE,
      before: null,
      after: {
        refus: REFUS_EVALUATION.AUTO_EVALUATION,
        campagneId: evaluation.campaignId,
        evalueId: evaluation.employeeId,
      } as unknown as Valeurs,
    });

    return ApiException.forbidden('self-evaluation is not permitted', [
      { field: 'id', rule: REFUS_EVALUATION.AUTO_EVALUATION },
    ]);
  }
}
