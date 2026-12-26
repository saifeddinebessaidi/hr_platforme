import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { FileChangements } from '@/components/employes/changements-dossier';

/**
 * File des changements structurants à quatre yeux.
 *
 * Route **statique** : elle l'emporte sur `/employes/[id]`, qui aurait sinon
 * pris « changements » pour un identifiant de dossier. Gouvernée côté API par
 * `employes.changement.approuver` — l'URL ouverte sans ce droit répond 403
 * (`HRP-031`, masquer n'est jamais protéger).
 */
export default async function ChangementsDossierPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('changementsDossier');
  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>
      <FileChangements />
    </div>
  );
}
