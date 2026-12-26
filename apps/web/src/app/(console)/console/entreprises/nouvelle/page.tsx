import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import type * as React from 'react';
import { FormulaireCreationEntreprise } from '@/components/console/formulaire-creation-entreprise';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('console.creation');
  return { title: t('titre') };
}

/**
 * Écran `OPS-CMP-002` — création d'une entreprise cliente (HRP-020).
 *
 * Aucun filtrage de rôle ici : l'API refuse l'appel à qui ne détient pas
 * `plateforme.entreprise.creer`, et l'écran affiche alors l'erreur. Cacher
 * l'écran serait une politesse, jamais une protection.
 */
export default async function NouvelleEntreprisePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('console.creation');

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('description')}</p>
      </div>

      <FormulaireCreationEntreprise />
    </div>
  );
}
