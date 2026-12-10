import { redirect } from 'next/navigation';

/**
 * Ancienne destination de l'entrée « Performance » (`HRP-031`).
 *
 * `HRP-090` a fait mener l'entrée à `/moi/evaluations`, et l'historique RH
 * (`PERF-HIS-001`, `HRP-094`) se lit dans l'onglet « Performance » de la
 * fiche. Cette adresse n'a donc plus d'écran à elle : elle **redirige** plutôt
 * que de répondre 404, un favori enregistré du temps de l'écran à venir ne
 * devant pas se lire comme une panne.
 */
export default function PerformancePage(): never {
  redirect('/moi/evaluations');
}
