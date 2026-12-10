import type * as React from 'react';
import { SaisieEvaluation } from '@/components/performance/saisie-evaluation';

/** Écran `PERF-REV-001` — espace d'évaluation du manager (HRP-082). */
export default async function PageSaisieEvaluation({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <SaisieEvaluation evaluationId={id} />;
}
