import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { PolitiquesPrime } from '@/components/primes/politiques-prime';
import { VisibilitePrimesReglage } from '@/components/primes/primes-employe';

/**
 * Écran `REW-POL-001` — politique de primes (`HRP-118`, `EXI-PRI-01`).
 *
 * Rangé dans les paramètres, comme les fiches de poste (`HRP-109`), la
 * mobilité interne (`HRP-113`), les congés et les grilles d'évaluation : une
 * politique se configure, elle ne se consulte pas au fil de l'eau. Les
 * recommandations qu'elle produira vivront ailleurs (`HRP-120`).
 */
export default async function PolitiquesPrimePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('politiquePrime');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <PolitiquesPrime />
      {/* `HRP-125`, `CA-4` — ce que l'employé lit de ses primes est une politique. */}
      <VisibilitePrimesReglage />
    </div>
  );
}
