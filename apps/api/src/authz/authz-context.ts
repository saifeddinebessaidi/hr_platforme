import { AsyncLocalStorage } from 'node:async_hooks';
import type { PorteeAccordee } from './scope-condition';

/**
 * Portée d'autorisation de la requête en cours (HRP-017).
 *
 * Même principe que le contexte d'isolation (`HRP-011`) et pour la même
 * raison : aucun service ne doit écrire sa condition de portée à la main. La
 * garde calcule la portée une fois, l'ouvre ici, et l'extension Prisma la pose
 * sur chaque requête des modèles concernés.
 *
 * Absence de portée = **aucun filtre de portée**, et non « tout voir » : les
 * chemins qui tournent hors requête HTTP — amorçage, travailleur de courriels,
 * migrations — ne manipulent aucune ressource portée par un employé. Le jour
 * où l'un d'eux le ferait, il devrait ouvrir sa portée explicitement, comme
 * `runWithoutTenant` exige un motif.
 */

const storage = new AsyncLocalStorage<PorteeAccordee>();

export function runWithAuthzScope<T>(portee: PorteeAccordee, callback: () => T): T {
  return storage.run(portee, callback);
}

export function currentAuthzScope(): PorteeAccordee | undefined {
  return storage.getStore();
}

/**
 * Exécute `callback` **hors** de toute portée d'autorisation.
 *
 * Nécessaire aux lectures que la garde fait pour elle-même — charger les
 * attributions de l'appelant, résoudre son périmètre hiérarchique — qui ne
 * doivent évidemment pas être filtrées par la portée qu'elles servent à
 * calculer.
 */
export function runWithoutAuthzScope<T>(callback: () => T): T {
  return storage.exit(callback);
}
