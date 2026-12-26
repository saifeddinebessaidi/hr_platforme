import { Suspense } from 'react';
import type * as React from 'react';
import { Annuaire } from '@/components/employes/annuaire';

/**
 * Écran `EMP-DIR-001` — annuaire des employés (HRP-041).
 *
 * `Suspense` est **obligatoire** : l'annuaire lit l'URL avec
 * `useSearchParams`, et Next.js refuse de pré-rendre une page qui le fait sans
 * frontière de suspension.
 */
export default function AnnuairePage(): React.JSX.Element {
  return (
    <Suspense>
      <Annuaire />
    </Suspense>
  );
}
