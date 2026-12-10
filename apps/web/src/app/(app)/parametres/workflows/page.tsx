import type * as React from 'react';
import { CircuitsValidation } from '@/components/workflows/circuits-validation';

/**
 * Écran `CFG-WFL-001` — circuits de validation (HRP-067).
 *
 * Sous `/parametres` comme les autres écrans de configuration : c'est là que
 * l'administrateur cherche ce qui se règle une fois et se relit rarement.
 */
export default function CircuitsValidationPage(): React.JSX.Element {
  return <CircuitsValidation />;
}
