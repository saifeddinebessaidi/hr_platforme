import type * as React from 'react';
import { Suspense } from 'react';
import { TableauDeBordRapports } from '@/components/rapports/tableau-de-bord';

/**
 * Écran `REP-DSH-001` — tableau de bord analytique RH (HRP-096,
 * `EXI-REP-01`).
 *
 * Destination de l'entrée de menu « Rapports » (`HRP-031`), et sans
 * paramètre d'URL propre : la période et le périmètre vivent dans la requête,
 * et c'est l'écran qui les lit (`HRP-041`, `HRP-065`).
 */
export default function RapportsPage(): React.JSX.Element {
  // Lit l'URL (`useSearchParams`) : sans `Suspense`, le prérendu échoue.
  return (
    <Suspense>
      <TableauDeBordRapports />
    </Suspense>
  );
}
