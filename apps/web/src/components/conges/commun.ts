'use client';

import { REFUS_CONGES } from '@hrp/shared';
import * as React from 'react';
import { useActionsAvec, type Traduire } from '@/components/common/ressources';
import { ApiError, RESEAU } from '@/lib/api';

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
 * Outillage commun aux trois onglets de `CFG-LEA-001` (HRP-057).
 *
 * Le vocabulaire des refus est **propre au domaine** : un code de refus
 * traduit dans deux onglets sur trois est exactement l'oubli qu'une
 * duplication produit. La mécanique d'écriture, elle, est celle de tous les
 * écrans de configuration et vit dans `@/components/common/ressources`.
 */

/**
 * Traduit un refus de l'API en phrase française.
 *
 * Par le **code** de la règle (`details[].rule`) et non par le message
 * technique : « conflit » laisserait croire à une panne, et le responsable RH
 * recommencerait la même manœuvre.
 */
export function messageDErreur(cause: unknown, t: Traduire, tErreurs: Traduire): string {
  if (!(cause instanceof ApiError)) return tErreurs('INTERNAL_ERROR');

  const regle = cause.details?.[0]?.rule;
  const parametres = cause.details?.[0]?.params ?? {};

  if (regle === REFUS_CONGES.CODE_EN_DOUBLE) return t('erreurs.codeEnDouble');
  if (regle === REFUS_CONGES.PLAFOND_SANS_REPORT) return t('erreurs.plafondSansReport');
  if (regle === REFUS_CONGES.JOUR_EN_DOUBLE)
    return t('erreurs.jourEnDouble', { date: String(parametres['date'] ?? '') });
  if (regle === REFUS_CONGES.TYPE_REFERENCE)
    return t('erreurs.typeReference', {
      nombre: Number(parametres['citations'] ?? 0) + Number(parametres['regles'] ?? 0),
    });
  if (regle === REFUS_CONGES.CALENDRIER_REFERENCE)
    return t('erreurs.calendrierReference', { nombre: Number(parametres['sites'] ?? 0) });
  if (regle === REFUS_CONGES.CALENDRIER_INCONNU) return t('erreurs.calendrierInconnu');
  if (regle === REFUS_CONGES.LIBELLE_EN_DOUBLE) return t('erreurs.libelleEnDouble');
  if (regle === REFUS_CONGES.PLAFOND_JOURNALIER_INVALIDE)
    return t('erreurs.plafondJournalierInvalide');
  if (regle === REFUS_CONGES.CRENEAU_REQUIS) return t('erreurs.creneauRequis');
  if (regle === REFUS_CONGES.DEROGATION_SANS_PREAVIS) return t('erreurs.derogationSansPreavis');

  if (cause.code === 'VALIDATION_FAILED') return t('erreurs.saisie');
  if (cause.code === RESEAU) return tErreurs('RESEAU');
  return tErreurs(cause.code);
}

/** Les écritures de `CFG-LEA-001`, avec le vocabulaire de refus de l'écran. */
export function useActions(recharger: () => void, t: Traduire, tErreurs: Traduire) {
  const traduire = React.useCallback(
    (cause: unknown) => messageDErreur(cause, t, tErreurs),
    [t, tErreurs],
  );
  return useActionsAvec(recharger, traduire);
}

/**
 * Une quantité en demi-journées, dite en **jours**.
 *
 * La base compte en demi-journées entières pour ne jamais toucher à un
 * flottant ; l'écran parle la langue de l'utilisateur, qui compte en jours.
 * La conversion est faite une fois, ici, et non dans chaque colonne.
 */
export function enJours(demiJournees: number): string {
  const entier = Math.trunc(demiJournees / 2);
  return demiJournees % 2 === 0 ? String(entier) : `${String(entier)},5`;
}

/** Une durée en minutes : « 30 min », « 2 h », « 1 h 30 ». */
export function enHeures(minutes: number): string {
  const heures = Math.trunc(minutes / 60);
  const reste = minutes % 60;
  if (heures === 0) return `${String(reste)} min`;
  return reste === 0
    ? `${String(heures)} h`
    : `${String(heures)} h ${String(reste).padStart(2, '0')}`;
}

/** Ce que coûte une demande : des heures pour une autorisation, des jours sinon. */
export function enQuantite(demande: { demiJournees: number; dureeMinutes: number | null }): string {
  return demande.dureeMinutes === null
    ? `${enJours(demande.demiJournees)} j`
    : enHeures(demande.dureeMinutes);
}

/** Une heure du jour en minutes depuis minuit : « 09:30 ». */
export function heureDuJour(minutes: number): string {
  return `${String(Math.trunc(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Les durées admises : du créneau au plafond, par pas d'un créneau. */
export function dureesPossibles(creneau: number, plafond: number): number[] {
  return Array.from({ length: Math.trunc(plafond / creneau) }, (_, rang) => (rang + 1) * creneau);
}

/** Une moyenne en centièmes de demi-journée, dite en jours signés. */
export function moyenneEnJours(centiemes: number): string {
  const jours = centiemes / 200;
  const arrondi = Math.round(jours * 10) / 10;
  return `${arrondi > 0 ? '+' : ''}${String(arrondi).replace('.', ',')}`;
}
