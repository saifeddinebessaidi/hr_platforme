'use client';

import { REFUS_STRUCTURE } from '@hrp/shared';
import * as React from 'react';
import { ApiError, RESEAU } from '@/lib/api';
import { useActionsAvec, type Actions, type Traduire } from '@/components/common/ressources';

export {
  cheminListe,
  useListe,
  useRessource,
  type Actions,
  type EtatListe,
  type EtatRessource,
  type Traduire,
} from '@/components/common/ressources';

/**
 * Outillage commun aux trois onglets de `CFG-SET-001` (HRP-034).
 *
 * Les sites, les départements et les grades se lisent, se créent, s'archivent
 * et se suppriment de la même façon ; seules leurs colonnes diffèrent. Ce qui
 * est ici est ce qui serait recopié trois fois sans cela — et un refus traduit
 * dans deux onglets sur trois est exactement le genre d'oubli qu'une
 * duplication produit.
 */

/**
 * Traduit un refus de l'API en phrase française.
 *
 * Les règles métier se disent par leur **code** (`details[].rule`) et non par
 * le message technique : « conflit » laisserait croire à une panne, et
 * l'administrateur recommencerait la même manœuvre.
 */
export function messageDErreur(cause: unknown, t: Traduire, tErreurs: Traduire): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  const regle = cause.details?.[0]?.rule;
  const parametres = cause.details?.[0]?.params ?? {};

  if (regle === REFUS_STRUCTURE.BOUCLE_DEPARTEMENT) return t('erreurs.boucle');
  if (regle === REFUS_STRUCTURE.CODE_EN_DOUBLE) return t('erreurs.codeEnDouble');
  if (regle === REFUS_STRUCTURE.NOM_EN_DOUBLE) {
    const nom = String(parametres['nom'] ?? '');
    return parametres['archivee'] === 'oui'
      ? t('erreurs.nomArchive', { nom })
      : t('erreurs.nomEnDouble', { nom });
  }
  if (regle === REFUS_STRUCTURE.PARENT_ARCHIVE) return t('erreurs.parentArchive');
  if (regle === REFUS_STRUCTURE.NIVEAU_EN_DOUBLE) return t('erreurs.niveauEnDouble');
  if (regle === REFUS_STRUCTURE.ENTITE_REFERENCEE) {
    const enfants = Number(parametres['enfants'] ?? 0);
    const citations = Number(parametres['citations'] ?? 0);
    return enfants > 0
      ? t('erreurs.porteDesEnfants', { nombre: enfants })
      : t('erreurs.encoreCitee', { nombre: citations });
  }

  if (cause.code === 'VALIDATION_FAILED') return t('erreurs.saisie');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}

/** Les écritures de `CFG-SET-001`, avec le vocabulaire de refus de l'écran. */
export function useActions(recharger: () => void, t: Traduire, tErreurs: Traduire): Actions {
  const traduire = React.useCallback(
    (cause: unknown) => messageDErreur(cause, t, tErreurs),
    [t, tErreurs],
  );
  return useActionsAvec(recharger, traduire);
}
