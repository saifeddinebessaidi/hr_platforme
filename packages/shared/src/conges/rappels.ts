/**
 * Rappels du circuit de congés (HRP-066, `EXI-SOC-05`).
 *
 * Trois rappels, et la règle qui dit lesquels sont dus aujourd'hui. Tout se
 * décide **sans la base** : une table de seuils s'éprouve sur un tableau de
 * cas, pas à travers une tâche planifiée et une horloge qu'on avance.
 *
 * Trois décisions tiennent ce fichier.
 *
 *  • **Les seuils sont ceux du tableau de bord** (`HRP-065`), importés et non
 *    recopiés : l'écran affiche « en retard » et la tâche envoie la relance,
 *    et deux constantes auraient fini par diverger — l'écran dirait « à
 *    l'heure » le matin où le courriel part.
 *  • **Les trois rappels sont indépendants.** L'urgence ne découle pas de la
 *    relance : une demande posée hier pour demain n'a pas attendu deux jours
 *    et doit pourtant être signalée (`CA-5`). Chacun a sa condition, chacun
 *    part une fois.
 *  • **« Atteint », jamais « égal »** — comme les rappels de documents
 *    (`HRP-046`) : un serveur arrêté trois jours doit rattraper, et une
 *    comparaison d'égalité aurait laissé passer le jour exact.
 */

import {
  DELAI_ESCALADE_JOURS,
  DELAI_TRAITEMENT_JOURS,
  joursEcoules,
  type RetardDemande,
} from './calendrier';

/**
 * Les trois rappels du circuit.
 *
 * Ce sont les valeurs de l'énumération PostgreSQL : aucune traduction entre
 * la base et le code.
 */
export const TYPES_RAPPEL = ['RELANCE', 'URGENCE', 'ESCALADE'] as const;

export type TypeRappel = (typeof TYPES_RAPPEL)[number];

/**
 * Jours restants avant le début au-delà desquels rien n'est urgent (`CA-5`).
 *
 * Deux, comme le délai de traitement, et pour la même raison qu'il vaut deux :
 * c'est le temps qu'on accorde à un valideur. Passé ce point, le congé
 * commence avant qu'on ait pu lui laisser ce temps.
 */
export const DELAI_URGENCE_JOURS = 2;

/** Ce qu'il faut savoir d'une demande pour dire ce qu'elle appelle. */
export interface DemandeARelancer {
  /** Soumission, en `AAAA-MM-JJ` ou en instant ISO. */
  soumiseLe: string;
  /** Premier jour de l'absence. */
  debut: string;
}

/**
 * Les rappels dus **aujourd'hui** pour une demande encore en attente.
 *
 * Rend une liste et non un rappel : le jour où un serveur redémarre après
 * une semaine d'arrêt, une même demande peut appeler la relance *et*
 * l'escalade *et* l'urgence. Les rendre un par un aurait obligé la tâche à
 * repasser trois fois, ou — pire — à n'en envoyer qu'un et à oublier les
 * autres jusqu'au lendemain.
 *
 * L'ordre est celui de la gravité croissante : c'est celui dans lequel on
 * veut les lire dans un journal.
 */
export function rappelsDus(demande: DemandeARelancer, aujourdhui: string): TypeRappel[] {
  const attente = joursEcoules(demande.soumiseLe.slice(0, 10), aujourdhui);
  const avantDebut = joursEcoules(aujourdhui, demande.debut);

  const dus: TypeRappel[] = [];
  if (attente >= DELAI_TRAITEMENT_JOURS) dus.push('RELANCE');

  /*
   * `CA-5` — « à moins de 48 h » se compte **vers l'avant**, et une absence
   * dont le premier jour est déjà passé reste urgente : la tâche ne doit pas
   * cesser de signaler ce qu'elle n'a pas réussi à faire traiter à temps.
   */
  if (avantDebut <= DELAI_URGENCE_JOURS) dus.push('URGENCE');

  if (attente >= DELAI_ESCALADE_JOURS) dus.push('ESCALADE');
  return dus;
}

/**
 * Le retard d'une demande selon ses rappels dus.
 *
 * Pont vers le vocabulaire du tableau de bord (`HRP-065`) : les deux écrans
 * parlent du même état, et le traduire deux fois aurait produit un « en
 * retard » qui ne coïncide pas avec la relance effectivement partie.
 */
export function retardDepuisLesRappels(dus: readonly TypeRappel[]): RetardDemande {
  if (dus.includes('ESCALADE')) return 'ESCALADE';
  if (dus.includes('RELANCE')) return 'RELANCE';
  return 'AUCUN';
}
