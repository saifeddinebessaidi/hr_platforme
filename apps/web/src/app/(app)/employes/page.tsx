import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import type * as React from 'react';
import { Annuaire } from '@/components/employes/annuaire';

/**
 * Écran `EMP-DIR-001` — annuaire des employés (HRP-041).
 *
 * `Suspense` est **obligatoire** et non décoratif : l'annuaire lit l'URL avec
 * `useSearchParams`, et Next.js refuse de pré-rendre une page qui le fait sans
 * frontière de suspension. Sans elle, le rendu statique échoue à la
 * compilation.
 *
 * Le lien de création n'est pas filtré par les permissions : masquer n'est
 * jamais protéger (`HRP-031`), et l'API refuse la création à qui n'a pas
 * `employes.fiche.creer`.
 */
export default async function AnnuairePage(): Promise<React.JSX.Element> {
  const t = await getTranslations('employes');
  const tImport = await getTranslations('import');
  const tOrganigramme = await getTranslations('organigramme');

  return (
    <div className="space-y-6">
      <Suspense>
        <Annuaire />
      </Suspense>

      <div className="flex flex-wrap gap-4">
        <Link href="/employes/nouveau" className="text-primary text-sm font-medium underline">
          {t('titreCreation')}
        </Link>
        <Link href="/employes/import" className="text-primary text-sm font-medium underline">
          {tImport('titre')}
        </Link>
        <Link href="/organigramme" className="text-primary text-sm font-medium underline">
          {tOrganigramme('titre')}
        </Link>
      </div>
    </div>
  );
}
