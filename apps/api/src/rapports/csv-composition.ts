import {
  dateFrancaise,
  ligneCsv,
  type ColonneComposition,
  type LigneComposition,
} from '@hrp/shared';

/**
 * Une ligne de composition en CSV, dans l'ordre des colonnes retenues.
 *
 * Les dates sont reformatées **ici et pas avant** : le contrat JSON porte des
 * dates ISO, qu'un écran trie et compare, et c'est le fichier seul qui a
 * besoin de `JJ/MM/AAAA` (`CA-5`).
 */
export function ligneCsvDe(
  ligne: LigneComposition,
  colonnes: readonly ColonneComposition[],
): string {
  return ligneCsv(
    colonnes.map((colonne) => {
      const valeur = ligne.valeurs[colonne.cle] ?? '';
      return colonne.format === 'DATE' ? dateFrancaise(valeur) : valeur;
    }),
  );
}
