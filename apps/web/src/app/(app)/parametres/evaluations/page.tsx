import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { EditeurGrilles } from '@/components/performance/editeur-grille';

/**
 * Écran `PERF-TPL-001` — grilles d'évaluation (HRP-077, `EXI-PER-01`).
 *
 * Rangé dans les paramètres et non sous `/performance` : une grille se
 * configure, elle ne se consulte pas au fil de l'eau — même place que la
 * politique de congés (`CFG-LEA-001`) et les circuits de validation.
 */
export default async function GrillesEvaluationPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('evaluations');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <EditeurGrilles />
    </div>
  );
}
