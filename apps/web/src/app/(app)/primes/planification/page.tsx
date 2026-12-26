import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import type * as React from 'react';
import { PlanificationPrimes } from '@/components/primes/planification-primes';

/**
 * Écran `REW-PLN-001` — planification des primes de l'équipe (HRP-121,
 * `EXI-PRI-03`).
 *
 * Hors des paramètres, à l'inverse de la politique (`HRP-118`) : une
 * recommandation se fait au fil d'une campagne, elle ne se configure pas
 * (`HRP-079`, même partage). `Suspense` parce que la campagne vit dans
 * l'URL (`useSearchParams`).
 */
export default async function PlanificationPrimesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('planificationPrime');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <Suspense fallback={<p role="status">{t('chargement')}</p>}>
        <PlanificationPrimes />
      </Suspense>
    </div>
  );
}
