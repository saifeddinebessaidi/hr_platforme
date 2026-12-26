import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { PostesOuverts } from '@/components/postes/postes-ouverts';

/**
 * Postes ouverts en interne — écran `POS-INT-001` (`HRP-112`).
 *
 * C'est l'écran qui fait du module un marché interne du travail plutôt qu'un
 * outil RH de plus : on y voit ce qui s'ouvre, ce qu'on vaut pour ces postes,
 * et on y postule.
 */
export default async function MesPostesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('postesOuverts');
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
      <PostesOuverts />
    </div>
  );
}
