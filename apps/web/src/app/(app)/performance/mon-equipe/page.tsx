import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { MesEvaluations } from '@/components/performance/mes-evaluations';

/**
 * Écran `PERF-TEAM-001` — évaluations à réaliser (HRP-081, `EXI-PER-03`).
 *
 * Sous `/performance` : c'est le point d'entrée du manager dans une campagne,
 * pas un réglage — même raison que les campagnes (`HRP-079`), et à l'inverse
 * des grilles, rangées dans les paramètres.
 */
export default async function MesEvaluationsPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('evaluationsEquipe');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <MesEvaluations />
    </div>
  );
}
