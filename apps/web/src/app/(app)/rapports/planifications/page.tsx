import type * as React from 'react';
import { PlanificationsRapports } from '@/components/rapports/planifications-rapports';

/**
 * Rapports planifiés par courriel (`HRP-129`, `EXI-REP-04`).
 *
 * **Aucune entrée de menu** (`HRP-092`, `HRP-111`) : on y arrive depuis le
 * tableau de bord, dont c'est le prolongement. L'URL reste gardée par
 * `rapports.planification.gerer` au serveur (`HRP-031`).
 */
export default function PlanificationsRapportsPage(): React.JSX.Element {
  return <PlanificationsRapports />;
}
