import type * as React from 'react';
import { AuthentificationUniqueEcran } from '@/components/administration/authentification-unique';

/**
 * Authentification unique — `HRP-133`.
 *
 * Page serveur minimale : les droits ne sont pas vérifiés ici — **masquer
 * n'est jamais protéger** (`HRP-031`), l'URL tapée sans le droit reçoit un
 * 403 de l'API.
 */
export default function ParametresAuthentificationPage(): React.JSX.Element {
  return <AuthentificationUniqueEcran />;
}
