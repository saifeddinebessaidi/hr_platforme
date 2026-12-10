/**
 * Rappels d'expiration des documents (HRP-046).
 *
 * Un contrat à durée déterminée, un titre de séjour, une visite médicale :
 * autant de dates dont l'oubli a des conséquences légales. La plateforme
 * **alerte, elle n'agit pas** — le renouvellement reste une décision humaine.
 *
 * Tout ce qui décide *quand* et *vers qui* est ici, en fonctions pures : une
 * règle de rappel doit pouvoir s'éprouver sur un calendrier, sans base ni
 * tâche de fond.
 */

import type { CategorieDocument } from './document.schema';

// ---------------------------------------------------------------------------
// Destinataires
// ---------------------------------------------------------------------------

export const DESTINATAIRES_RAPPEL = ['RH', 'EMPLOYE', 'MANAGER'] as const;

export type DestinataireRappel = (typeof DESTINATAIRES_RAPPEL)[number];

/** Politique de rappel d'une catégorie de document. */
export interface PolitiqueRappel {
  /** Jours **avant** l'expiration où un rappel part. Décroissants. */
  echeances: readonly number[];
  destinataires: readonly DestinataireRappel[];
}

/**
 * Politique par catégorie.
 *
 * Trois échéances — 60, 30 et 7 jours — pour ce qui se renouvelle avec un
 * délai administratif, et une seule pour ce qui ne se renouvelle pas.
 *
 * **L'employé n'est prévenu que de ce qu'il doit lui-même renouveler** : son
 * contrat, dont il connaît déjà le terme, et son diplôme ou sa certification,
 * qu'il est seul à pouvoir refaire. Une attestation éditée par les RH ne le
 * concerne pas — le prévenir lui donnerait une tâche qui n'est pas la sienne.
 *
 * Un tableau vide ferme la catégorie : aucun rappel n'en part.
 */
export const POLITIQUES_RAPPEL: Readonly<Record<CategorieDocument, PolitiqueRappel>> = {
  CONTRAT: { echeances: [60, 30, 7], destinataires: ['RH', 'EMPLOYE'] },
  AVENANT: { echeances: [30, 7], destinataires: ['RH'] },
  ATTESTATION: { echeances: [30], destinataires: ['RH'] },
  DIPLOME: { echeances: [60, 30], destinataires: ['RH', 'EMPLOYE'] },
  AUTRE: { echeances: [30, 7], destinataires: ['RH'] },
};

// ---------------------------------------------------------------------------
// Calendrier — CA-1, CA-2, CA-3
// ---------------------------------------------------------------------------

const MS_PAR_JOUR = 24 * 60 * 60 * 1000;

/**
 * Jours restants avant l'expiration. **Négatif** une fois dépassée (`CA-3`).
 *
 * Un entier signé plutôt qu'un booléen `expire` doublé d'un compteur : une
 * seule valeur ne peut pas se contredire, et « −12 » dit à la fois que c'est
 * passé et de combien.
 */
export function joursAvantExpiration(expiration: string, aujourdhui: string): number {
  const fin = Date.parse(`${expiration}T00:00:00.000Z`);
  const jour = Date.parse(`${aujourdhui}T00:00:00.000Z`);
  return Math.round((fin - jour) / MS_PAR_JOUR);
}

/**
 * Échéances **atteintes** pour ce document, à cette date (`CA-1`).
 *
 * Atteintes, et non « égales » : la tâche doit **rattraper**. Un arrêt de
 * trois jours ferait manquer l'échéance à 30 jours si elle n'était reconnue
 * que le jour exact — et c'est précisément le rappel qu'on ne peut pas se
 * permettre de perdre. Celles déjà envoyées sont écartées par la clé
 * `(document, échéance)`, pas par ce calcul (`CA-2`).
 *
 * Une échéance n'est pas rattrapée au-delà de l'expiration : passé le terme,
 * le document est signalé comme expiré, et répéter « il expire dans 30 jours »
 * serait faux.
 */
export function echeancesAtteintes(
  expiration: string,
  aujourdhui: string,
  echeances: readonly number[],
): number[] {
  const restants = joursAvantExpiration(expiration, aujourdhui);
  if (restants < 0) return [];

  return echeances.filter((echeance) => restants <= echeance).sort((a, b) => b - a);
}

/**
 * Horizon de sélection : la plus grande échéance de toutes les politiques.
 *
 * Sert à ne charger que les documents qui peuvent concerner quelqu'un, plutôt
 * que la table entière à chaque passage.
 */
export const HORIZON_RAPPELS = Math.max(
  ...Object.values(POLITIQUES_RAPPEL).flatMap((politique) => [...politique.echeances, 0]),
);
