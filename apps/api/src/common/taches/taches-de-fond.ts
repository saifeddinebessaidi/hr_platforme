/**
 * Les tâches planifiées tournent-elles ? **Non par défaut** (`TACHES_DE_FOND`).
 *
 * Éteintes, rien n'interroge la base sans qu'un utilisateur l'ait demandé :
 * une base hébergée s'endort et ne consomme rien. Ce qui dépend d'elles ne se
 * fait plus — départs, effets différés, acquisition des congés, rappels,
 * rapports planifiés, rétention — et se **rattrape** à la première passe une
 * fois rallumées.
 *
 * Jamais sous les tests, qui pilotent chaque passe directement.
 */
export function tachesDeFondActives(): boolean {
  return process.env['NODE_ENV'] !== 'test' && process.env['TACHES_DE_FOND'] === 'oui';
}
