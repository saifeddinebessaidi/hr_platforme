/**
 * Qui saisit une évaluation (HRP-085, `RG-EVA-02`, `CA-EVA-01`, `TST-013`).
 *
 * Le cadrage produit est explicite et figure en tête de la documentation :
 * **seul le manager direct évalue**. Ni auto-évaluation, ni feedback
 * ascendant, ni 360°, ni anonymat. Ce fichier en fait une fonction, pour que
 * la règle ait **un seul auteur** plutôt qu'un `if` par endpoint.
 *
 * **Trois verdicts et non un booléen**, parce que les deux refus n'ont ni le
 * même code HTTP ni la même conséquence — exactement l'arbitrage de
 * `HRP-063` sur l'auto-validation d'une demande de congé.
 *
 * - `TIERS` : l'évaluation n'est pas la sienne. Elle **n'est pas lue**, le
 *   filtre est dans le `where` (`HRP-081`) — **404**, jamais 403, y compris
 *   pour un responsable RH (`CA-3`).
 * - `AUTO_EVALUATION` : l'évaluation **le concerne**. Un 404 serait un
 *   mensonge — il sait qu'elle existe, la campagne a été annoncée — et
 *   surtout il ne laisserait aucune trace. C'est un **403**, consigné au
 *   journal d'audit (`CA-2`).
 * - `EVALUATEUR` : c'est le sien.
 *
 * **L'auto-évaluation l'emporte sur tout le reste.** Si l'acteur était à la
 * fois l'évalué et l'évaluateur désigné, la règle absolue tranche la première
 * et la saisie est refusée. Cette situation n'est pas censée exister — un
 * dossier ne peut pas être son propre manager (`HRP-037`) et l'évaluateur est
 * figé depuis ce lien (`HRP-078`) —, mais « pas censée exister » n'est pas
 * une décision : une contrainte en base la refuse aussi, et cette fonction
 * dit laquelle des deux règles gagnerait si elle survenait.
 */

export const VERDICTS_EVALUATEUR = ['EVALUATEUR', 'AUTO_EVALUATION', 'TIERS'] as const;

export type VerdictEvaluateur = (typeof VERDICTS_EVALUATEUR)[number];

export interface EvaluationDesignation {
  /** Le dossier évalué. */
  evalueId: string;
  /** L'évaluateur figé au lancement de la campagne (`HRP-078`). */
  evaluateurId: string | null;
}

/**
 * Qui est l'acteur vis-à-vis de cette évaluation ?
 *
 * `acteurId` est le **dossier** du compte en session, jamais un identifiant
 * reçu du client : `RG-SEC-02` est une règle de forme, et un champ fermé au
 * formulaire n'empêche personne d'écrire une requête (`HRP-060`, `HRP-068`).
 */
export function verdictEvaluateur(
  acteurId: string,
  evaluation: EvaluationDesignation,
): VerdictEvaluateur {
  if (acteurId === evaluation.evalueId) return 'AUTO_EVALUATION';
  if (acteurId === evaluation.evaluateurId) return 'EVALUATEUR';
  return 'TIERS';
}
