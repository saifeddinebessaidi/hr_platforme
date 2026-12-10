import type * as React from 'react';
import { MonEspaceEcran } from '@/components/moi/mon-espace';

/**
 * Mon espace, `EMP-ESP-001` — destination de l'employé après connexion
 * (HRP-069).
 *
 * Pas de `Suspense` : l'écran ne lit pas l'URL, tout son état vient de
 * l'agrégat `GET /moi/espace`.
 */
export default function MonEspacePage(): React.JSX.Element {
  return <MonEspaceEcran />;
}
