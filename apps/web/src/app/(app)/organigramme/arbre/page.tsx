import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import type * as React from 'react';
import { ArbreOrganigramme } from '@/components/employes/arbre-organigramme';
import { SelecteurVue } from '@/components/employes/selecteur-vue';

/**
 * Écran `EMP-ORG-002` — organigramme en arbre (HRP-050).
 *
 * Une page distincte de la vue tableau plutôt qu'un onglet : les deux ont
 * leurs propres paramètres d'URL — un dépliage et un zoom ici, un tri et une
 * page là — et les mêler dans une seule adresse rendrait chaque lien partagé
 * ambigu. Ce qui traverse, ce sont les **filtres**, transposés par
 * `SelecteurVue` (HRP-052).
 */
export default async function ArbrePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('organigramme');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      {/* HRP-052 — la bascule conserve les filtres ; elle lit donc l'URL. */}
      <Suspense>
        <SelecteurVue vue="arbre" />
      </Suspense>

      <Suspense>
        <ArbreOrganigramme />
      </Suspense>
    </div>
  );
}
