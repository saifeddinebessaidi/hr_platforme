import type * as React from 'react';
import { ExportPaieEcran } from '@/components/paie/export-paie';

/**
 * Export des éléments de paie — `HRP-134`.
 *
 * Page serveur minimale : **masquer n'est jamais protéger** (`HRP-031`),
 * l'URL tapée sans le droit reçoit un 403 de l'API.
 */
export default function PaiePage(): React.JSX.Element {
  return <ExportPaieEcran />;
}
