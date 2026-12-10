import type * as React from 'react';
import { ListeRapportsComposes } from '@/components/rapports/generateur/generateur';

/**
 * Rapports composés (`HRP-132`, `EXI-REP-04`).
 *
 * **Aucune entrée de menu** (`HRP-092`, `HRP-129`) : on y arrive depuis le
 * tableau de bord, dont c'est le prolongement. L'URL reste gardée au serveur
 * par la permission de la porte empruntée (`HRP-031`).
 */
export default function RapportsComposesPage(): React.JSX.Element {
  return <ListeRapportsComposes />;
}
