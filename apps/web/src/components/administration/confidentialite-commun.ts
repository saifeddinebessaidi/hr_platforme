'use client';

import {
  REFUS_CONFIRMATION,
  REFUS_DEJA_ANONYMISE,
  REFUS_DOSSIER_NON_PARTI,
  REFUS_TRAITEMENT_MANQUANT,
} from '@hrp/shared';
import * as React from 'react';
import { useActionsAvec, type Traduire } from '@/components/common/ressources';
import { ApiError, RESEAU } from '@/lib/api';

export {
  useListe,
  useRessource,
  type Actions,
  type Traduire,
} from '@/components/common/ressources';

/**
 * Outillage commun aux trois onglets de `CFG-PRV-001` (`HRP-099`).
 *
 * Le vocabulaire des refus est **propre à l'écran** (`HRP-057`, même
 * arbitrage) : un code traduit dans deux onglets sur trois est exactement
 * l'oubli qu'une duplication produit. La mécanique d'écriture, elle, est celle
 * de tous les écrans de configuration et vit dans `@/components/common`.
 */

/**
 * Traduit un refus de l'API en phrase française.
 *
 * Par le **code de règle** (`details[].rule`) et jamais par le message
 * technique (`HRP-007`) : « conflit » laisserait croire à une panne, et
 * l'administrateur recommencerait la même manœuvre.
 */
export function messageDErreur(cause: unknown, t: Traduire, tErreurs: Traduire): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  const regle = cause.details?.[0]?.rule;

  if (regle === REFUS_TRAITEMENT_MANQUANT) return t('erreurs.traitementManquant');
  if (regle === REFUS_DOSSIER_NON_PARTI) return t('erreurs.dossierNonParti');
  if (regle === REFUS_DEJA_ANONYMISE) return t('erreurs.dejaAnonymise');
  if (regle === REFUS_CONFIRMATION) return t('erreurs.confirmationInvalide');

  if (cause.code === 'VALIDATION_FAILED') return t('erreurs.saisie');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}

/**
 * Le refus d'anonymisation que l'aperçu porte, dit en français.
 *
 * Même vocabulaire que `messageDErreur` et **par les mêmes constantes** : le
 * refus arrive ici dans un champ de l'aperçu et là dans un code de règle, mais
 * c'est le même refus, et deux traductions auraient fini par ne pas dire la
 * même chose.
 */
export function phraseDeRefusAnonymisation(
  refus: typeof REFUS_DOSSIER_NON_PARTI | typeof REFUS_DEJA_ANONYMISE | typeof REFUS_CONFIRMATION,
  t: Traduire,
): string {
  if (refus === REFUS_DOSSIER_NON_PARTI) return t('erreurs.dossierNonParti');
  if (refus === REFUS_DEJA_ANONYMISE) return t('erreurs.dejaAnonymise');
  return t('erreurs.confirmationInvalide');
}

/** Les écritures de `CFG-PRV-001`, avec le vocabulaire de refus de l'écran. */
export function useActions(recharger: () => void, t: Traduire, tErreurs: Traduire) {
  const traduire = React.useCallback(
    (cause: unknown) => messageDErreur(cause, t, tErreurs),
    [t, tErreurs],
  );
  return useActionsAvec(recharger, traduire);
}
