import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import * as React from 'react';
import { CadreAuth } from '@/components/auth/cadre-auth';
import { FormulaireInvitation } from '@/components/auth/formulaire-invitation';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('invitation');
  return {
    title: t('titre'),
    // Le jeton est dans l'URL : sans cela, il partirait dans l'en-tête
    // `Referer` de la première ressource tierce chargée par la page.
    referrer: 'no-referrer',
  };
}

/** Acceptation d'une invitation reçue par courriel (HRP-023, CA-2). */
export default async function InvitationPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('invitation');

  return (
    <CadreAuth titre={t('titre')} description={t('description')}>
      {/* `useSearchParams` impose une frontière de suspense côté serveur. */}
      <React.Suspense fallback={null}>
        <FormulaireInvitation />
      </React.Suspense>
    </CadreAuth>
  );
}
