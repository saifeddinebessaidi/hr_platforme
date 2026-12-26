import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { ListeEntreprises } from '@/components/console/liste-entreprises';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('console.entreprises');
  return { title: t('titre') };
}

/**
 * Écran `OPS-CMP-001` — entreprises clientes (HRP-019).
 *
 * Aucun filtrage de rôle ici : l'API refuse l'appel à qui ne détient pas
 * `plateforme.entreprise.lire` (`CA-2`), et l'écran affiche alors l'erreur.
 * Cacher l'écran serait une politesse, jamais une protection.
 */
export default async function EntreprisesConsolePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('console.entreprises');

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('description')}</p>
      </div>

      <ListeEntreprises />
    </div>
  );
}
