import type * as React from 'react';
import { SessionCalibrationEcran } from '@/components/performance/session-calibration';

/** Une session où l'on est convié, en lecture seule — `HRP-135`, `CA-9`. */
export default async function PageMaSessionCalibration({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <SessionCalibrationEcran sessionId={id} porte="PARTICIPER" />;
}
