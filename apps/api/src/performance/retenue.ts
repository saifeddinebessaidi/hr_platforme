import { retenueAvantFinalisation } from '@hrp/shared';
import type { PrismaService } from '../prisma/prisma.service';

type ClientTransaction = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];

export type MotifRetenue = 'VALIDATION_ATTENDUE' | 'EN_CALIBRATION';

/**
 * Ce qui retient des copies soumises avant leur finalisation (`HRP-135`).
 *
 * **Une lecture pour les deux portes** — la finalisation par les RH et la
 * clôture de campagne (`HRP-086`) : deux requêtes auraient fini par ne pas
 * retenir les mêmes copies, et c'est la clôture, qui ne regarde pas copie
 * par copie, qui aurait arrêté une évaluation encore en séance. La décision
 * elle-même est la fonction pure partagée.
 */
export async function retenuesAvantFinalisation(
  tx: ClientTransaction,
  evaluationIds: readonly string[],
): Promise<Map<string, MotifRetenue>> {
  const retenues = new Map<string, MotifRetenue>();
  if (evaluationIds.length === 0) return retenues;

  const [validations, enSeance] = await Promise.all([
    tx.evaluation.findMany({
      where: { id: { in: [...evaluationIds] } },
      select: { id: true, reviewSource: true, reviewedAt: true },
    }),
    tx.calibrationSessionEvaluation.findMany({
      where: { evaluationId: { in: [...evaluationIds] }, session: { status: 'OPEN' } },
      select: { evaluationId: true },
    }),
  ]);
  const ouvertes = new Set(enSeance.map((ligne) => ligne.evaluationId));

  for (const evaluation of validations) {
    const motif = retenueAvantFinalisation({
      validationExigee: evaluation.reviewSource !== null,
      valideeLe: evaluation.reviewedAt,
      enCalibrationOuverte: ouvertes.has(evaluation.id),
    });
    if (motif) retenues.set(evaluation.id, motif);
  }
  return retenues;
}
