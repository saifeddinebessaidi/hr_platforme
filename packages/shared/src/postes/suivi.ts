/**
 * Pilotage des postes : ancienneté dans l'état et signalement (`HRP-108`).
 *
 * Trois fonctions pures, et c'est tout ce que l'écran `POS-LST-001` a de
 * calculé : le reste est une lecture. Elles vivent ici plutôt que dans le
 * service parce que l'écran les relit — un « signalé » qu'on reproduirait au
 * navigateur serait la seconde vérité, celle qu'on lit au moment de décider
 * de relancer quelqu'un (`HRP-082`, `HRP-096`, même engagement).
 */

import type { StatutDemandePoste } from './demande';

/**
 * Au-delà de combien de jours un poste validé et jamais ouvert est signalé
 * (`CA-3`).
 *
 * **Une constante et non un réglage d'entreprise**, écart assumé avec la
 * spécification du ticket : aucun critère n'en demande la configuration, et
 * une table sans écran est une promesse vide (`HRP-046`, `HRP-066`,
 * `HRP-065`, même arbitrage). Le jour où une entreprise le demandera, la
 * valeur se posera sur le tenant sans qu'aucun appelant change.
 */
export const SEUIL_POSTE_SANS_OUVERTURE_JOURS = 30;

/**
 * Les repères temporels d'une demande — ceux que la table porte déjà
 * (`HRP-106`), aucun n'est ajouté pour cet écran.
 */
export interface JalonsDemandePoste {
  creeLe: Date;
  soumiseLe: Date | null;
  valideeLe: Date | null;
  ouverteLe: Date | null;
  closeLe: Date | null;
}

/**
 * Quel jalon marque l'entrée dans chaque état.
 *
 * Une **table totale indexée par le statut** et non une cascade de `if`
 * (`HRP-080`, `HRP-088`, `HRP-106`) : un statut ajouté demain sans sa ligne
 * ne compile pas, là où une cascade l'aurait silencieusement rattaché à la
 * date de création — c'est-à-dire à une ancienneté fausse, et plausible.
 *
 * Les deux états ouverts partagent `ouverteLe` : `openedAt` est posé au
 * **premier** passage à l'ouverture et ne bouge plus (`HRP-106`), si bien
 * qu'un poste ouvert en interne puis publié en externe garde l'ancienneté de
 * son ouverture — c'est le même poste, et la remettre à zéro à la
 * publication aurait effacé l'attente qu'on vient précisément mesurer.
 */
export const JALON_ENTREE_PAR_STATUT: Readonly<
  Record<StatutDemandePoste, keyof JalonsDemandePoste>
> = {
  BROUILLON: 'creeLe',
  EN_VALIDATION: 'soumiseLe',
  VALIDEE: 'valideeLe',
  OUVERTE_INTERNE: 'ouverteLe',
  OUVERTE_EXTERNE: 'ouverteLe',
  POURVUE: 'closeLe',
  CLOSE: 'closeLe',
};

/**
 * Depuis quand cette demande est-elle dans son état courant (`CA-1`) ?
 *
 * Le repli sur la création n'est pas une précaution de style : une demande
 * reprise d'un import ou d'une migration peut porter un statut sans le jalon
 * qui va avec, et rendre `null` aurait fait afficher « — » là où `CA-1`
 * demande une ancienneté. La création existe toujours.
 */
export function entreeDansLEtat(statut: StatutDemandePoste, jalons: JalonsDemandePoste): Date {
  return jalons[JALON_ENTREE_PAR_STATUT[statut]] ?? jalons.creeLe;
}

/**
 * L'ancienneté en **jours pleins écoulés**, jamais négative.
 *
 * Une durée entre deux instants, et non une différence de dates civiles
 * (`HRP-059`, qui tranche l'inverse pour un décompte d'absence) : « validé
 * depuis 31 jours » se compte en temps écoulé, pas en pages de calendrier.
 */
export function ancienneteEnJours(depuis: Date, maintenant: Date): number {
  const millisecondes = maintenant.getTime() - depuis.getTime();
  return millisecondes <= 0 ? 0 : Math.floor(millisecondes / MS_PAR_JOUR);
}

/**
 * Ce poste est-il validé, jamais ouvert, et depuis trop longtemps (`CA-3`) ?
 *
 * Le seuil est **atteint et non dépassé** (`HRP-046`, même règle) : au
 * trentième jour plein, le trente-et-unième a commencé, et un signal qui
 * attend un tour de plus se lit un jour trop tard. Il porte sur `ouverteLe`
 * et non sur le statut seul — un poste ouvert puis refermé a bien été ouvert,
 * et le signaler reviendrait à reprocher une attente qui n'a pas eu lieu.
 */
export function posteSansOuverture(
  statut: StatutDemandePoste,
  jalons: JalonsDemandePoste,
  maintenant: Date,
  seuilJours: number = SEUIL_POSTE_SANS_OUVERTURE_JOURS,
): boolean {
  if (statut !== 'VALIDEE' || jalons.ouverteLe !== null || jalons.valideeLe === null) return false;
  return ancienneteEnJours(jalons.valideeLe, maintenant) >= seuilJours;
}

const MS_PAR_JOUR = 24 * 60 * 60 * 1000;
