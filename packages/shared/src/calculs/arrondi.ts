/**
 * Arithmétique entière partagée (`HRP-083`, `HRP-095`).
 *
 * Le produit calcule en entiers de bout en bout — centièmes de pour cent,
 * centièmes de point, demi-journées —, et « pas de flottant » n'a qu'un seul
 * sens utile : qu'aucune fraction décimale ne soit jamais représentée, parce
 * que c'est `0.1 + 0.2 !== 0.3` que la règle interdit. Reste la division,
 * seul endroit où une moyenne s'invite, et donc le seul endroit où le mode
 * d'arrondi est une décision.
 *
 * Ce fichier existe pour que cette décision soit prise **une fois**. Le
 * moteur de score la portait seul depuis `HRP-083` ; le socle de reporting
 * divise lui aussi — un turnover, un taux de complétion, une moyenne par
 * personne — et deux arrondis écrits séparément se seraient contredits non
 * pas tout de suite, mais sur un chiffre qu'on recompte à la main six mois
 * plus tard.
 */

/**
 * Division entière arrondie au plus proche, **moitié loin de zéro**.
 *
 * « Vers le haut » décrit bien les positifs et décrit mal les négatifs :
 * `-2,5` rend `-3` et non `-2`. La règle est symétrique à dessein — un écart
 * entre deux périodes (`HRP-094`) doit avoir la même amplitude quel que soit
 * son signe —, et `arrondi.test.ts` la fige dans les deux sens (`HRP-100`).
 *
 * Le mode d'arrondi est une décision, pas un détail : le cas de référence du
 * produit tombe pile sur une moitié (4,105), et l'arrondi « au pair le plus
 * proche » qu'applique `Math.round` d'une bibliothèque décimale y aurait rendu
 * 4,10 là où quiconque recompte à la main écrit 4,11. On arrondit donc comme
 * on l'apprend à l'école, parce que c'est ce que fera la personne qui
 * conteste.
 *
 * La division porte sur des entiers largement inférieurs à 2^53, exacts en
 * IEEE 754, et son plancher l'est donc aussi.
 */
export function arrondirDivision(numerateur: number, denominateur: number): number {
  const signe = numerateur < 0 ? -1 : 1;
  const absolu = Math.abs(numerateur);
  const resultat = signe * Math.floor((absolu * 2 + denominateur) / (denominateur * 2));

  // `+ 0` normalise `-0` (`HRP-100`, `CA-5`). Un numérateur négatif qui
  // arrondit à zéro — `-1 / 3` — donnait `-0` : identique à l'affichage,
  // distinct de `0` pour `Object.is` et pour l'égalité stricte d'un test, et
  // c'est exactement le genre d'écart qu'on passe une journée à chercher.
  return resultat + 0;
}
