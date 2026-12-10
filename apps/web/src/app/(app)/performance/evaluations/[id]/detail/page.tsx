import type * as React from 'react';
import { DetailEvaluationRh } from '@/components/performance/detail-evaluation';

/**
 * Écran `PERF-REV-002` — détail d'une évaluation, vue RH (HRP-089).
 *
 * Sous `PERF-REV-001` et non à côté : c'est la même évaluation, lue par une
 * autre population. `masquer n'est jamais protéger` (`HRP-031`) — l'URL
 * répond **403** à qui n'a pas `performance.evaluation.superviser`, le
 * manager compris.
 */
export default async function PageDetailEvaluation({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <DetailEvaluationRh evaluationId={id} />;
}
