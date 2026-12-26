import * as React from 'react';
import { Select } from '@/components/ui/select';

/** Échelle livrée avec le produit ; le serveur confronte à celle de l'entreprise. */
const NIVEAU_MAX = 4;

/** Niveau de compétence : on le choisit, on ne le tape pas. */
export function SelecteurNiveau({
  value,
  onChange,
  max = NIVEAU_MAX,
  ...props
}: Omit<React.ComponentProps<'select'>, 'value' | 'onChange'> & {
  value: number;
  onChange: (niveau: number) => void;
  max?: number;
}): React.JSX.Element {
  // Un niveau enregistré au-delà reste affiché plutôt que d'être remplacé.
  const niveaux = Array.from({ length: Math.max(max, value) }, (_, rang) => rang + 1);
  return (
    <Select
      {...props}
      value={value}
      onChange={(evenement) => onChange(Number(evenement.target.value))}
    >
      {niveaux.map((niveau) => (
        <option key={niveau} value={niveau}>
          {niveau}
        </option>
      ))}
    </Select>
  );
}
