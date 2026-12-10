import type * as React from 'react';
import { SessionsCalibrationEcran } from '@/components/performance/calibration';

/** Les sessions où l'on est convié — `HRP-135`, `CA-9`. */
export default function PageMesCalibrations(): React.JSX.Element {
  return <SessionsCalibrationEcran porte="PARTICIPER" />;
}
