import { POIDS_SOURCE, type SourceCompetence } from './referentiel';

/**
 * Fusion de deux compétences en doublon (`HRP-105`, `CA-5`, `CA-6`).
 *
 * **Pourquoi fusionner plutôt que supprimer.** `CA-5` refuse de supprimer une
 * compétence citée — c'est la règle des entités de référence du produit
 * (`HRP-033`) — mais un doublon n'est pas une ligne qu'on veut garder : c'est
 * une ligne qui **casse la correspondance** de `HRP-110`, puisque « JS » et
 * « JavaScript » ne se rencontrent jamais. Refuser sans offrir la fusion
 * aurait laissé le référentiel pourrir ; d'où un geste, et non un refus seul.
 */

/** Ce qu'une association employé → compétence porte pour être départagée. */
export interface AssociationComparable {
  readonly niveau: number;
  readonly source: SourceCompetence;
  /** Date d'évaluation, en ISO `AAAA-MM-JJ`. */
  readonly evalueeLe: string;
}

/**
 * Laquelle des deux associations survit à la fusion.
 *
 * Un employé peut détenir **les deux** compétences en doublon ; les reporter
 * toutes deux sur la conservée violerait l'unicité `(employé, compétence)`,
 * et en garder une au hasard ferait d'une fusion un tirage au sort.
 *
 * L'ordre de départage est **déclaré**, du plus décisif au moins :
 *
 *  1. **la source**, et non le niveau — c'est l'arbitrage du ticket
 *     lui-même : « une auto-déclaration et une validation par le manager
 *     n'ont pas le même poids ». Un niveau 4 auto-déclaré ne l'emporte donc
 *     pas sur un niveau 2 constaté par le manager, et c'est voulu : le second
 *     est une observation, le premier une opinion ;
 *  2. **le niveau**, à source égale — la plus haute maîtrise constatée par
 *     une même autorité est la bonne ;
 *  3. **la date**, à source et niveau égaux — la plus récente décrit
 *     aujourd'hui ;
 *  4. à égalité parfaite, **celle qu'on conserve**, pour que la fusion soit
 *     déterministe et rejouable.
 *
 * @returns `'CONSERVEE'` ou `'ABSORBEE'` — laquelle écrire.
 */
export function associationRetenue(
  conservee: AssociationComparable,
  absorbee: AssociationComparable,
): 'CONSERVEE' | 'ABSORBEE' {
  const ecartSource = POIDS_SOURCE[absorbee.source] - POIDS_SOURCE[conservee.source];
  if (ecartSource !== 0) return ecartSource > 0 ? 'ABSORBEE' : 'CONSERVEE';

  const ecartNiveau = absorbee.niveau - conservee.niveau;
  if (ecartNiveau !== 0) return ecartNiveau > 0 ? 'ABSORBEE' : 'CONSERVEE';

  // Comparaison lexicographique : les dates sont en ISO, donc l'ordre des
  // chaînes **est** l'ordre chronologique. Pas de `Date` ici — en construire
  // une ferait entrer un fuseau dans une comparaison de jours civils
  // (`HRP-059`, même raison).
  if (absorbee.evalueeLe > conservee.evalueeLe) return 'ABSORBEE';
  return 'CONSERVEE';
}
