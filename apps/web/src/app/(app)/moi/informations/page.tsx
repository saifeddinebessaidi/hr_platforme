import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { MesInformationsEcran } from '@/components/moi/mes-informations';

/**
 * Écran `EMP-ESP-002` — « mes informations » (HRP-070, `EXI-ESP-02`).
 *
 * Atteint depuis la carte informations de Mon espace, et non par le menu :
 * c'est une page de son dossier, pas une destination à part entière.
 */
export default async function MesInformationsPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('mesInformations');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <MesInformationsEcran />
    </div>
  );
}
