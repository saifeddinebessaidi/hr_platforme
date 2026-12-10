import type * as React from 'react';
import { ValidationsEvaluationEcran } from '@/components/performance/validations-evaluation';

/** Validation N+2 — `HRP-135`. L'URL sans le droit reçoit un 403 de l'API (`HRP-031`). */
export default function PageValidations(): React.JSX.Element {
  return <ValidationsEvaluationEcran />;
}
