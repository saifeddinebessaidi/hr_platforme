import { getTranslations } from 'next-intl/server';
import type * as React from 'react';
import { ImportEmployes } from '@/components/employes/import-employes';

/**
 * Import en masse des employés (HRP-047).
 *
 * Page serveur minimale : le titre, et le composant client qui porte les deux
 * étapes. Les droits ne sont pas vérifiés ici — masquer n'est jamais protéger
 * (`HRP-031`) : l'API refuse l'analyse comme l'import à qui n'a pas
 * `employes.fiche.creer`.
 */
export default async function ImportPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('import');

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('titre')}</h1>
        <p className="text-muted-foreground text-sm">{t('sousTitre')}</p>
      </header>

      <ImportEmployes />
    </div>
  );
}
