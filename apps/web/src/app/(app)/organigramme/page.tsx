import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import type * as React from 'react';
import { Organigramme } from '@/components/employes/organigramme';
import { SelecteurVue } from '@/components/employes/selecteur-vue';

/**
 * Écran `EMP-ORG-001` — organigramme, vue tableau (HRP-049).
 *
 * `Suspense` est obligatoire : la vue lit l'URL avec `useSearchParams`, et
 * Next.js refuse de pré-rendre une page qui le fait sans frontière de
 * suspension.
 */
export default async function OrganigrammePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('organigramme');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      {/* HRP-052 — la bascule conserve les filtres ; elle lit donc l'URL. */}
      <Suspense>
        <SelecteurVue vue="tableau" />
      </Suspense>

      <Suspense>
        <Organigramme />
      </Suspense>
    </div>
  );
}
