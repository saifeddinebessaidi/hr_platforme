import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import type * as React from 'react';
import { HealthBadge } from '@/components/common/health-badge';

export default async function AccueilPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('accueil');

  return (
    <div className="max-w-3xl space-y-6">
      <header className="space-y-1">
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground">{t('intro')}</p>
      </header>

      <HealthBadge />

      <Link
        href="/composants"
        className="text-primary inline-block underline underline-offset-4 hover:no-underline"
      >
        {t('lienDemonstration')}
      </Link>
    </div>
  );
}
