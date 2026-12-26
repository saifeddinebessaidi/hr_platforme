import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { ComponentGallery } from '@/components/demo/component-gallery';

/**
 * Page de démonstration interne des composants transverses (HRP-005, CA-4).
 * Chacun y est présenté dans ses états : normal, chargement, vide, erreur.
 */
export default async function ComposantsPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('demonstration');

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground max-w-prose">{t('description')}</p>
      </header>
      <ComponentGallery />
    </div>
  );
}
