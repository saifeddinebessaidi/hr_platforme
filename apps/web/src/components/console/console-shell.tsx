'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type * as React from 'react';
import { BoutonDeconnexion } from '@/components/auth/bouton-deconnexion';
import { Logo } from '@/components/common/logo';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { cn } from '@/lib/utils';

/** Trois écrans, dans l'ordre d'usage. Le plus précis l'emporte. */
const LIENS = [
  { cle: 'entreprises', href: '/console/entreprises' },
  { cle: 'nouvelle', href: '/console/entreprises/nouvelle' },
  { cle: 'bases', href: '/console/bases' },
] as const;

export interface ConsoleShellProps {
  /** Titre de la console, déjà traduit. */
  titre: string;
  children: React.ReactNode;
}

/**
 * Gabarit de la console d'exploitation (HRP-019).
 *
 * Volontairement dépouillé : trois écrans tiennent dans l'en-tête, une barre
 * latérale n'aurait rien de plus à montrer.
 *
 * Le bandeau porte une mention explicite : l'opérateur doit voir, sans avoir à
 * le déduire, qu'il n'est pas dans l'application d'un client.
 */
export function ConsoleShell({ titre, children }: ConsoleShellProps): React.JSX.Element {
  const t = useTranslations();
  const chemin = usePathname();
  const actif = LIENS.filter((lien) => chemin.startsWith(lien.href)).at(-1)?.cle;

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#contenu" className="skip-link">
        {t('console.allerAuContenu')}
      </a>

      <header className="border-border bg-background sticky top-0 z-30 flex h-14 items-center gap-3 border-b px-4">
        <Logo className="h-6 w-auto shrink-0" />
        <span className="font-semibold">{titre}</span>
        <span className="border-border text-muted-foreground hidden rounded-full border px-2 py-0.5 text-xs sm:inline">
          {t('console.horsDonneesRh')}
        </span>

        <nav
          aria-label={t('console.navigation.legende')}
          className="flex min-w-0 gap-1 overflow-x-auto"
        >
          {LIENS.map((lien) => (
            <Link
              key={lien.cle}
              href={lien.href}
              aria-current={actif === lien.cle ? 'page' : undefined}
              className={cn(
                'hover:bg-muted rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap',
                actif === lien.cle ? 'bg-muted' : 'text-muted-foreground',
              )}
            >
              {t(`console.navigation.${lien.cle}`)}
            </Link>
          ))}
        </nav>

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
