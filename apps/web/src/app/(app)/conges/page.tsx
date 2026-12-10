import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import type * as React from 'react';
import { EspaceConges } from '@/components/conges/espace-conges';

export default async function CongesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('conges');
  return (
    <Suspense fallback={<p role="status">{t('mesDemandes.chargement')}</p>}>
      <EspaceConges />
    </Suspense>
  );
}
