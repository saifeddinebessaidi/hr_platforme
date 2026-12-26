import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { NouvelleDemande } from '@/components/conges/nouvelle-demande';

/** Écran `LEA-REQ-001` — nouvelle demande de congé (HRP-060). */
export default async function NouvelleDemandePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('conges');
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t('demande.titre')}</h1>
      <NouvelleDemande />
    </div>
  );
}
