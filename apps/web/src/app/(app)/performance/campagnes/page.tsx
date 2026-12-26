import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { AssistantCampagnes } from '@/components/performance/assistant-campagne';

/**
 * Écran `PERF-CYC-001` — création de campagne (HRP-079, `EXI-PER-02`).
 *
 * Sous `/performance` et non sous `/parametres`, à l'inverse des grilles
 * (`HRP-077`) : une grille se configure une fois et sert des années, une
 * campagne se lance, se suit (`HRP-092`) et se clôture — c'est du courant,
 * pas du réglage.
 */
export default async function CampagnesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('campagnes');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <AssistantCampagnes />
    </div>
  );
}
