/**
 * L'exercice budgétaire d'une campagne : l'**année de fin de sa période
 * évaluée** (HRP-121, écart assumé).
 *
 * Extrait pour `HRP-122` : la planification lit l'enveloppe de cet exercice,
 * l'approbation Finance la consomme. Deux définitions auraient fini par ne
 * pas désigner la même enveloppe — la planification aurait affiché un
 * disponible que l'approbation n'aurait pas contrôlé (`RG-REP-01`, même
 * refus).
 */
export function exerciceDe(finDePeriode: Date): number {
  return finDePeriode.getUTCFullYear();
}
