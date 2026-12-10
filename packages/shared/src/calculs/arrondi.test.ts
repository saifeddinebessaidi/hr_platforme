import { describe, expect, it } from 'vitest';
import { arrondirDivision } from './arrondi';

/**
 * Cas limites de la division arrondie (`HRP-100`, `CA-5`).
 *
 * `arrondirDivision` est la seule division du produit : le score d'une
 * évaluation (`HRP-083`), le turnover, le taux de complétion et les moyennes
 * du reporting (`HRP-095`) en sortent tous. Elle n'avait **aucun test en
 * propre** — elle était éprouvée à travers ses appelants, c'est-à-dire sur les
 * valeurs qu'ils lui passent et jamais sur celles qui la mettent en défaut.
 *
 * Le jeu de cas limites que `CA-5` demande, pour cette fonction :
 *
 * | Nature        | Cas                      | Attendu                      |
 * | ------------- | ------------------------ | ---------------------------- |
 * | Valeur nulle  | `0 / d`                  | `0`, jamais `-0`             |
 * | Valeur nulle  | résultat nul et négatif  | `0`, jamais `-0`             |
 * | Borne         | dénominateur `0`         | `Infinity`, **documenté**    |
 * | Borne         | numérateur très grand    | exact sous 2^53              |
 * | Arrondi       | moitié exacte, positive  | vers le haut                 |
 * | Arrondi       | moitié exacte, négative  | **loin de zéro**             |
 * | Arrondi       | juste sous / sur la demie| pas d'effet de flottant      |
 * | Concurrence   | —                        | sans objet : fonction pure   |
 *
 * Deux de ces lignes méritent d'être dites plutôt que devinées.
 *
 * **La moitié négative s'éloigne de zéro, elle ne monte pas.** `-2,5` rend
 * `-3` et non `-2`. Le commentaire de la fonction dit « moitié vers le haut »,
 * ce qui est exact pour les positifs et faux pour les négatifs : la règle
 * réellement implantée est symétrique. C'est le bon choix — un score et son
 * opposé doivent s'arrondir de la même façon, sans quoi une différence entre
 * deux périodes (`HRP-094`) changerait d'amplitude selon son signe — mais le
 * mot juste est « loin de zéro ».
 *
 * **Le dénominateur nul rend `Infinity` en silence.** Aucun appelant ne lui
 * passe zéro : `HRP-083` rend `null` avant de diviser quand rien n'est noté,
 * et `HRP-095` masque sous le seuil de ré-identification. Le cas est donc
 * **figé tel qu'il est** plutôt que transformé en exception : lever ici ferait
 * tomber un rapport entier là où l'appelant a déjà décidé de ne pas montrer le
 * chiffre. Le test existe pour qu'un changement de ce comportement soit un
 * acte et non un effet de bord.
 */
describe('arrondirDivision — cas limites (CA-5)', () => {
  describe('valeurs nulles', () => {
    it('rend zéro pour un numérateur nul', () => {
      expect(arrondirDivision(0, 3)).toBe(0);
    });

    it('ne rend jamais −0, qui n’est pas 0 pour Object.is ni pour toBe', () => {
      // `-1 / 3` arrondit à zéro, et le signe appliqué à ce zéro donnait un
      // `-0` : indiscernable à l'affichage, distinct de `0` à la comparaison.
      const resultat = arrondirDivision(-1, 3);
      expect(resultat).toBe(0);
      expect(Object.is(resultat, -0)).toBe(false);
    });
  });

  describe('arrondi à la moitié', () => {
    it('monte sur une moitié exacte positive — le cas de référence de HRP-083', () => {
      // 4,105 point → 4,11 : c'est le chiffre que recompte la personne qui
      // conteste, et la raison pour laquelle le mode d'arrondi est une
      // décision et non un défaut de bibliothèque.
      expect(arrondirDivision(4105, 1000)).toBe(4);
      expect(arrondirDivision(5, 2)).toBe(3);
      expect(arrondirDivision(1, 2)).toBe(1);
      expect(arrondirDivision(7, 2)).toBe(4);
    });

    it('s’éloigne de zéro sur une moitié exacte négative', () => {
      expect(arrondirDivision(-5, 2)).toBe(-3);
      expect(arrondirDivision(-1, 2)).toBe(-1);
      expect(arrondirDivision(-7, 2)).toBe(-4);
    });

    it('arrondit symétriquement : le signe ne change pas l’amplitude', () => {
      for (const [n, d] of [
        [5, 2],
        [7, 2],
        [10, 4],
        [1, 3],
        [2, 3],
      ] as const) {
        // `+ 0` des deux côtés : l'opposé de zéro est `-0`, que la fonction
        // ne rend justement plus (voir le cas « valeurs nulles » plus haut).
        expect(arrondirDivision(-n, d)).toBe(-arrondirDivision(n, d) + 0);
      }
    });
  });

  describe('bornes', () => {
    it('reste exact sur de grands entiers, sous 2^53', () => {
      expect(arrondirDivision(1_000_000_000, 3)).toBe(333_333_333);
      expect(arrondirDivision(Number.MAX_SAFE_INTEGER - 1, 1)).toBe(Number.MAX_SAFE_INTEGER - 1);
    });

    it('rend Infinity sur un dénominateur nul, sans lever — comportement figé', () => {
      expect(arrondirDivision(10_000, 0)).toBe(Infinity);
    });

    it('n’introduit pas d’écart de flottant juste autour de la demie', () => {
      // 33,33 × 3 ne fait pas 100 en flottant (`HRP-075`) : la division entière
      // est précisément ce qui évite d'avoir à tolérer cet écart.
      expect(arrondirDivision(3333, 100)).toBe(33);
      expect(arrondirDivision(3350, 100)).toBe(34);
      expect(arrondirDivision(3349, 100)).toBe(33);
    });
  });
});
