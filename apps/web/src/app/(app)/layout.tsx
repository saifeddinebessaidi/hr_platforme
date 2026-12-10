import type * as React from 'react';
import { AppShell } from '@/components/layout/app-shell';

/**
 * Gabarit des écrans authentifiés (HRP-005, HRP-013).
 *
 * Tout ce qui vit sous ce groupe de routes suppose une session : le
 * filtre `src/proxy.ts` renvoie vers la connexion en son absence, et
 * marque la réponse `no-store` pour que le retour arrière du navigateur ne
 * réaffiche rien après une déconnexion (CA-4).
 */
export default function AppLayout({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <AppShell>{children}</AppShell>;
}
