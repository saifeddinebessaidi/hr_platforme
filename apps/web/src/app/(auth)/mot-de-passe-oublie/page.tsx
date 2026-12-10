import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import type { Metadata } from 'next';
import type * as React from 'react';
import { FormulaireMotDePasseOublie } from '@/components/auth/formulaire-mot-de-passe-oublie';
import { CadreAuth } from '@/components/auth/cadre-auth';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('motDePasseOublie');
  return { title: t('titre') };
}

/**
 * Demande de réinitialisation, écran `PLT-LOG-001` (HRP-014).
 *
 * Publique : quelqu'un qui a perdu son mot de passe n'a, par définition, pas
 * de session. Elle vit donc hors du groupe `(app)`.
 */
export default async function MotDePasseOubliePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('motDePasseOublie');
  const tConnexion = await getTranslations('connexion');

  return (
    <CadreAuth titre={t('titre')} description={t('description')}>
      <FormulaireMotDePasseOublie />
      <p className="text-center text-sm">
        <Link
          href="/connexion"
          className="text-primary underline underline-offset-4 hover:no-underline"
        >
          {tConnexion('retourConnexion')}
        </Link>
      </p>
    </CadreAuth>
  );
}
