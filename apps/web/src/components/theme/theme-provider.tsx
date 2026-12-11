'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';
import type * as React from 'react';

/**
 * Thème clair / sombre (HRP-005, CA-1).
 *
 * `defaultTheme="system"` : l'application suit le réglage du système tant que
 * l'utilisateur n'a pas choisi explicitement.
 */
export function ThemeProvider({
  children,
  nonce,
}: {
  children: React.ReactNode;
  /** Nonce de la requête : le script anti-clignotement est en ligne. */
  nonce?: string | undefined;
}): React.JSX.Element {
  return (
    <NextThemesProvider
      {...(nonce ? { nonce } : {})}
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}
