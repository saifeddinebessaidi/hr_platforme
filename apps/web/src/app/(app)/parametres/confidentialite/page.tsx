import type * as React from 'react';
import { ConfidentialiteEcran } from '@/components/administration/confidentialite';

/**
 * Données et confidentialité — écran `CFG-PRV-001` (`HRP-099`).
 *
 * Page serveur minimale : les droits ne sont pas vérifiés ici — **masquer
 * n'est jamais protéger** (`HRP-031`), l'entrée de menu est filtrée par les
 * permissions et l'URL tapée sans le droit reçoit un 403 de l'API.
 */
export default function ParametresConfidentialitePage(): React.JSX.Element {
  return <ConfidentialiteEcran />;
}
