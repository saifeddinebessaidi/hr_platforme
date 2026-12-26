import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { MonCalendrierEcran } from '@/components/moi/mon-calendrier';

/**
 * Calendrier de Mon espace (HRP-072, `EXI-ESP-04`, `CA-ESP-03`).
 *
 * Ce n'est pas le tableau de bord du manager (`LEA-DSH-001`, `HRP-065`) :
 * celui-ci porte le **type** de chaque absence, que `EXI-CON-05` réserve au
 * manager et aux RH. Deux écrans, deux endpoints, deux projections.
 */
export default async function MonCalendrierPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('monCalendrier');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <MonCalendrierEcran />
    </div>
  );
}
