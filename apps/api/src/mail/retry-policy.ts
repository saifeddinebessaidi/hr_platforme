/**
 * Politique de nouvelles tentatives d'envoi (HRP-029, CA-1).
 *
 * Trois tentatives, attente croissante. Les deux bornes comptent :
 *
 *  • **croissante** — une panne de fournisseur dure plus d'une seconde ;
 *    réessayer immédiatement consomme le quota sans rien changer ;
 *  • **trois** — au-delà, l'échec n'est plus transitoire. Insister masque la
 *    panne au lieu de la signaler, et une file qui réessaie sans fin finit par
 *    envoyer, des heures plus tard, un lien expiré.
 *
 * Fonctions pures : elles s'éprouvent sans base ni horloge.
 */

/** Tentatives au total, première comprise. */
export const MAX_ATTEMPTS = 3;

/** Attente avant la tentative n° 2, puis n° 3. */
export const RETRY_DELAYS_MS: readonly number[] = [60_000, 5 * 60_000];

/** Reste-t-il une tentative après `attempts` échecs ? */
export function peutReessayer(attempts: number): boolean {
  return attempts < MAX_ATTEMPTS;
}

/**
 * Date de la prochaine tentative après `attempts` échecs,
 * ou `null` si les tentatives sont épuisées.
 */
export function prochaineTentative(attempts: number, now: Date = new Date()): Date | null {
  if (!peutReessayer(attempts)) return null;

  // `attempts` vaut 1 après le premier échec : le premier délai est à l'indice 0.
  const attente = RETRY_DELAYS_MS[attempts - 1] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1] ?? 0;
  return new Date(now.getTime() + attente);
}
