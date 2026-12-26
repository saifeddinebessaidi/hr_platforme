import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { SuiviBasesConsole } from '@/components/console/suivi-bases';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('console.bases');
  return { title: t('titre') };
}

/**
 * Suivi des bases et de leurs migrations (`HRP-136`, `CA-2`).
 *
 * Même règle que la liste : l'API refuse à qui ne détient pas
 * `plateforme.entreprise.lire`, et l'écran affiche alors l'erreur.
 */
export default async function BasesConsolePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('console.bases');

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('intro')}</p>
      </div>
      <SuiviBasesConsole />
    </div>
  );
}
