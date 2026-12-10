import type * as React from 'react';
import { SessionsCalibrationEcran } from '@/components/performance/calibration';

/** Sessions de calibration, vue des RH — `HRP-135`. */
export default function PageCalibration(): React.JSX.Element {
  return <SessionsCalibrationEcran porte="GERER" />;
}
