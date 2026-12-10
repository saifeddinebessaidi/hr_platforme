import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { ConsoleShell } from '@/components/console/console-shell';

/**
 * Gabarit de la console d'exploitation (HRP-019).
 *
 * **Délibérément distinct de `AppShell`.** La console n'est pas une section de
 * l'application RH : elle n'a ni la navigation RH, ni le fil d'Ariane de
 * l'entreprise, et son occupant n'a accès à aucune donnée de client. Partager
 * le gabarit par commodité ferait apparaître, un ticket après l'autre, des
 * entrées de menu vers des écrans que l'API refusera — et laisserait croire
 * que l'éditeur regarde la même application que ses clients.
 */
export default async function ConsoleLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('console');
  return <ConsoleShell titre={t('titre')}>{children}</ConsoleShell>;
}
