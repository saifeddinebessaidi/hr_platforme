import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { MesObjectifsEcran } from '@/components/objectifs/objectifs';

/**
 * Mes objectifs (HRP-126, `CA-7`).
 *
 * Sous `/moi/` : le dossier vient de la session (`HRP-068`). L'employé lit
 * ses objectifs, renseigne l'avancement et coche ses jalons ; il ne réécrit
 * ni le critère ni l'échéance (`CA-8`).
 */
export default async function MesObjectifsPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('objectifs');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('mesTitre')}</h1>
      </header>
      <MesObjectifsEcran />
    </div>
  );
}
