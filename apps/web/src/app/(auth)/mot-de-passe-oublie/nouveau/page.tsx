import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import * as React from 'react';
import { CadreAuth } from '@/components/auth/cadre-auth';
import { FormulaireNouveauMotDePasse } from '@/components/auth/formulaire-nouveau-mot-de-passe';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nouveauMotDePasse');
  return {
    title: t('titre'),
    // Le jeton est dans l'URL : sans cela, il partirait dans l'en-tête
    // `Referer` de la première ressource tierce chargée par la page.
    referrer: 'no-referrer',
  };
}

/** Définition d'un nouveau mot de passe depuis un lien reçu par courriel (HRP-014). */
export default async function NouveauMotDePassePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('nouveauMotDePasse');

  return (
    <CadreAuth titre={t('titre')} description={t('description')}>
      {/* `useSearchParams` impose une frontière de suspense côté serveur. */}
      <React.Suspense fallback={null}>
        <FormulaireNouveauMotDePasse />
      </React.Suspense>
    </CadreAuth>
  );
}
