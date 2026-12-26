import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { GestionDoubleAuthentification } from '@/components/auth/gestion-double-authentification';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('doubleAuthentification');
  return { title: t('titre') };
}

/**
 * Réglage de la double authentification, écran `PLT-SEC-001` (HRP-015).
 *
 * C'est aussi la destination imposée par la politique d'entreprise : un compte
 * tenu de configurer son second facteur n'atteint rien d'autre tant qu'il ne
 * l'a pas fait (CA-5). Le chemin est déclaré une fois dans `@hrp/shared`
 * (`MFA_SETUP_PATH`) et partagé par l'API, qui renvoie ici, et par le web, qui
 * sert cet écran.
 */
export default async function DoubleAuthentificationPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('doubleAuthentification');

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('description')}</p>
      </div>

      <GestionDoubleAuthentification />
    </div>
  );
}
