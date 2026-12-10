import type * as React from 'react';
import { SuiviDeCampagne } from '@/components/performance/suivi-campagne';

/**
 * Écran `PERF-OVR-001` — vue d'ensemble d'une campagne (HRP-092,
 * `EXI-PER-08`).
 *
 * Sous la campagne qu'il suit, et non sous `/performance/suivi` : on y vient
 * depuis la liste, et l'URL d'une campagne précise se partage (`HRP-041`,
 * `HRP-052`, même arbitrage sur l'état dans l'URL).
 *
 * Le titre est celui de la campagne et vient donc du client : le poser ici
 * aurait demandé un second appel pour le même objet.
 */
export default async function SuiviCampagnePage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <SuiviDeCampagne campagneId={id} />;
}
