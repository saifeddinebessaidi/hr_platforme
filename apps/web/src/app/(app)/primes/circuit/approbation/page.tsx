import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { ApprobationPrimes } from '@/components/primes/approbation-primes';
import { ExportPrimes } from '@/components/primes/primes-employe';

/**
 * Écran `REW-APP-001`, porte `APPROBATION_FINANCE` (HRP-124).
 *
 * Une page par porte, comme une route de lecture par porte : chacune se
 * gouverne par sa permission (`CA-8`), et l'entrée de menu qui y mène est
 * celle de cette permission (`HRP-031`).
 */
export default async function ApprobationPrimesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('circuitPrime');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titres.approbation_finance')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitres.approbation_finance')}</p>
      </header>
      <ApprobationPrimes porte="APPROBATION_FINANCE" />
      {/* `HRP-125` — le fichier de paie, à la fin du circuit qu\'il prolonge. */}
      <ExportPrimes />
    </div>
  );
}
