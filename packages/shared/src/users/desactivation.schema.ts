/**
 * Désactivation d'un accès utilisateur (HRP-025).
 *
 * **Couper n'est pas supprimer.** Un compte désactivé perd son accès dans la
 * seconde ; il garde son identité, ses rôles et tout ce qu'il a produit. Les
 * évaluations qu'il a saisies, les congés qu'il a validés et les entrées
 * d'audit qu'il a laissées continuent de le nommer — sans quoi un départ
 * réécrirait l'histoire de l'entreprise. La suppression effective relève de la
 * politique de rétention (`HRP-099`).
 */

import { z } from 'zod';

/**
 * Motif de la coupure, **facultatif**.
 *
 * Différence assumée avec la suspension d'une entreprise (`HRP-021`), où il
 * est obligatoire : suspendre un client est rare et lourd, désactiver un
 * compte arrive à chaque départ. Un motif imposé à chaque sortie se remplirait
 * de « départ » en trois jours, et le journal n'y gagnerait rien. Donné, il
 * est consigné tel quel.
 */
export const MOTIF_DESACTIVATION_MAX = 500;

export const motifDesactivationSchema = z
  .string()
  .trim()
  .max(MOTIF_DESACTIVATION_MAX)
  .transform((valeur) => (valeur.length === 0 ? undefined : valeur))
  .optional();

/**
 * Travail laissé en plan par un compte dont l'accès est coupé (`CA-5`).
 *
 * Une demande dont il était le valideur ne disparaît pas avec son accès : elle
 * reste en attente d'une personne qui n'ouvrira plus sa messagerie. Le compte
 * est coupé quand même — c'est souvent un incident de sécurité, et le faire
 * dépendre d'une réaffectation préalable serait exactement le délai qu'on
 * cherche à éviter — mais ce qui reste est **nommé**, à l'écran et au journal.
 */
export interface TravailEnAttente {
  /** Domaine qui le signale : `conges`, `primes`, `performance`… */
  domaine: string;
  /** Nature de ce qui attend, pour la clé de traduction. */
  type: string;
  nombre: number;
}

/** Ce que rend un changement de statut : le compte, et ce qu'il laisse derrière. */
export interface ResultatChangementStatut<TCompte> {
  compte: TCompte;
  /**
   * Vide à la réactivation, et vide tant qu'aucun domaine n'a de valideur —
   * aucun n'existe avant `HRP-056`. La clé est au contrat dès maintenant pour
   * que l'écran n'ait pas à changer le jour où le premier arrive.
   */
  reaffectations: readonly TravailEnAttente[];
}

/** Total des éléments à réaffecter, pour un message d'une seule phrase. */
export function totalAReaffecter(travaux: readonly TravailEnAttente[]): number {
  return travaux.reduce((somme, travail) => somme + travail.nombre, 0);
}
