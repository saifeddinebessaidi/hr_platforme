import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { MesPrimesEcran } from '@/components/primes/primes-employe';

/**
 * Mes primes (HRP-125, `CA-4`).
 *
 * Sous `/moi/` : le dossier vient de la session (`HRP-068`). Ce que l'écran
 * montre dépend de la politique de l'entreprise, fermée par défaut — et ce
 * qui est encore en circuit n'y figure jamais.
 */
export default async function MesPrimesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('primesEmploye');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('mesTitre')}</h1>
      </header>
      <MesPrimesEcran />
    </div>
  );
}
