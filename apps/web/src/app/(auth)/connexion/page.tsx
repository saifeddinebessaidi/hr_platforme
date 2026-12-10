import { motifEchecSso } from '@hrp/shared';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import type { Metadata } from 'next';
import type * as React from 'react';
import { CadreAuth } from '@/components/auth/cadre-auth';
import { FormulaireConnexion } from '@/components/auth/formulaire-connexion';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('connexion');
  return { title: t('titre') };
}

/**
 * Écran `PLT-LOG-001` — connexion (HRP-013).
 *
 * Page **publique** : elle vit hors du groupe `(app)`, qui suppose une session.
 */
export default async function ConnexionPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('connexion');
  // Confirmation d'une réinitialisation réussie (HRP-014) : l'utilisateur
  // arrive ici juste après avoir choisi son mot de passe, sans session.
  const parametres = await searchParams;
  const reinitialise = parametres['reinitialise'] === '1';
  // Retour d'un fournisseur d'identité refusé (`HRP-133`) : un **motif** et
  // rien d'autre — une valeur inconnue est ignorée plutôt que recopiée.
  const motifSso = motifEchecSso(typeof parametres['sso'] === 'string' ? parametres['sso'] : null);

  return (
    <CadreAuth titre={t('titre')}>
      {reinitialise ? (
        <p
          role="status"
          className="bg-success-surface text-success-on-surface border-success/40 rounded-md border px-3 py-2 text-sm"
        >
          {t('motDePasseReinitialise')}
        </p>
      ) : null}

      {motifSso ? (
        <p
          role="alert"
          className="bg-destructive-surface text-destructive-on-surface border-destructive/40 rounded-md border px-3 py-2 text-sm"
        >
          {t(`sso.motifs.${motifSso.toLowerCase()}`)}
        </p>
      ) : null}

      <FormulaireConnexion />

      <p className="text-center text-sm">
        <Link
          href="/mot-de-passe-oublie"
          className="text-primary underline underline-offset-4 hover:no-underline"
        >
          {t('motDePasseOublie')}
        </Link>
      </p>
    </CadreAuth>
  );
}
