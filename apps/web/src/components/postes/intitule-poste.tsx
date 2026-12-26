'use client';

import { cleLibelle, type ReferentielDemandePoste } from '@hrp/shared';
import * as React from 'react';
import { useRessource } from '@/components/common/ressources';
import { SelecteurAjout } from '@/components/common/selecteur-ajout';

/**
 * Intitulé de poste : les rôles RH déjà définis, ceux du département d'abord
 * filtrés quand il est choisi. Un poste qui n'existe pas encore s'ajoute à la
 * main — ouvrir un poste nouveau est justement l'objet de la demande.
 */
export function IntitulePoste({
  value,
  onChange,
  departementId,
  source = '/postes/demandes/referentiel',
  ...props
}: {
  value: string;
  onChange: (intitule: string) => void;
  departementId?: string;
  /** La même liste, sous la permission de l'écran qui la montre. */
  source?: '/postes/demandes/referentiel' | '/postes/modeles/referentiel';
} & Omit<
  React.ComponentProps<typeof SelecteurAjout>,
  'value' | 'onChange' | 'options' | 'onAjouter' | 'dejaPris'
>): React.JSX.Element {
  const referentiel = useRessource<ReferentielDemandePoste>(source, 0);
  const roles = referentiel.valeur?.roles ?? [];
  const retenus = departementId
    ? roles.filter((role) => role.departementId === departementId)
    : roles;
  // Deux équipes peuvent porter le même rôle : on ne le propose qu'une fois.
  const noms = new Map(retenus.map((role) => [cleLibelle(role.nom), role.nom]));

  return (
    <SelecteurAjout
      {...props}
      value={value}
      options={[...noms.values()].map((nom) => ({ value: nom, label: nom }))}
      onChange={onChange}
      onAjouter={onChange}
    />
  );
}
