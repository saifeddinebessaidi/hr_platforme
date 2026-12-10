import type * as React from 'react';
import { JetonsServiceEcran } from '@/components/administration/jetons-service';

/**
 * Jetons de service — `HRP-134`.
 *
 * Page serveur minimale : **masquer n'est jamais protéger** (`HRP-031`),
 * l'URL tapée sans le droit reçoit un 403 de l'API.
 */
export default function ParametresIntegrationsPage(): React.JSX.Element {
  return <JetonsServiceEcran />;
}
