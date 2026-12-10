import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import type * as React from 'react';
import { DelegationsConges } from '@/components/conges/delegations';
import { TableauDeBordConges } from '@/components/conges/tableau-de-bord';

/**
 * Écran `LEA-DSH-001` — tableau de bord des congés (HRP-065).
 *
 * `Suspense` parce que l'écran lit `useSearchParams` : mois, département et
 * site vivent dans l'URL, et Next exige d'isoler cette lecture du rendu
 * statique de la page.
 */
export default async function TableauDeBordCongesPage(): Promise<React.JSX.Element> {
  const t = await getTranslations('conges');
  return (
    <div className="space-y-10">
      <Suspense fallback={<p role="status">{t('tableauDeBord.chargement')}</p>}>
        <TableauDeBordConges />
      </Suspense>
      {/* HRP-127 — désigner son remplaçant là où l'on valide. */}
      <DelegationsConges />
    </div>
  );
}
