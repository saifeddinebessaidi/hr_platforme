'use client';

import { useTranslations } from 'next-intl';
import type * as React from 'react';
import { BoutonDeconnexion } from '@/components/auth/bouton-deconnexion';
import { ThemeToggle } from '@/components/theme/theme-toggle';

export interface ConsoleShellProps {
  /** Titre de la console, déjà traduit. */
  titre: string;
  children: React.ReactNode;
}

/**
 * Gabarit de la console d'exploitation (HRP-019).
 *
 * Volontairement dépouillé, et pas par manque de temps : il n'y a **rien** à
 * mettre dans une barre latérale tant que la console n'a qu'un écran, et une
 * navigation vers des écrans à venir serait une promesse en l'air. Les écrans
 * de `HRP-020` et `HRP-021` partent de la liste, pas d'un menu.
 *
 * Le bandeau porte une mention explicite : l'opérateur doit voir, sans avoir à
 * le déduire, qu'il n'est pas dans l'application d'un client.
 */
export function ConsoleShell({ titre, children }: ConsoleShellProps): React.JSX.Element {
  const t = useTranslations();

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#contenu" className="skip-link">
        {t('console.allerAuContenu')}
      </a>

      <header className="border-border bg-background sticky top-0 z-30 flex h-14 items-center gap-3 border-b px-4">
        <span className="font-semibold">{titre}</span>
        <span className="border-border text-muted-foreground hidden rounded-full border px-2 py-0.5 text-xs sm:inline">
          {t('console.horsDonneesRh')}
        </span>

        <div className="ml-auto flex items-center gap-1">
          <ThemeToggle />
          <BoutonDeconnexion />
        </div>
      </header>

      <main id="contenu" className="min-w-0 flex-1 px-4 py-6 lg:px-8">
        {children}
      </main>
    </div>
  );
}
