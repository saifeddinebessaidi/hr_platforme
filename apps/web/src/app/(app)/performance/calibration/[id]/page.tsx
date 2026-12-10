import type * as React from 'react';
import { SessionCalibrationEcran } from '@/components/performance/session-calibration';

/** Une session de calibration, vue des RH — `HRP-135`. */
export default async function PageSessionCalibration({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  return <SessionCalibrationEcran sessionId={id} porte="GERER" />;
}
