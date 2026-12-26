import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { FicheEntreprise } from '@/components/console/fiche-entreprise';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('console.fiche');
  return { title: t('titre') };
}

/**
 * Écran `OPS-CMP-003` — fiche d'exploitation d'une entreprise (HRP-021).
 *
 * Aucun filtrage de rôle ici : l'API refuse l'appel à qui ne détient pas la
 * permission, et l'écran affiche alors l'erreur. Cacher l'écran serait une
 * politesse, jamais une protection.
 */
export default async function FicheEntreprisePage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('console.fiche');
  const { id } = await params;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
      <FicheEntreprise id={id} />
    </div>
  );
}
