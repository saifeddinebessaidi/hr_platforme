import {
  LIBELLES_DIMENSION,
  ligneCsv,
  type CodeIndicateur,
  type Indicateur,
  type RapportCalcule,
  type UniteIndicateur,
  type ValeurComposee,
  type ValeurDimension,
} from '@hrp/shared';

/**
 * Un rapport composé en CSV (`HRP-132`, `CA-5`).
 *
 * **Le format long, une ligne par chiffre** — axes, indicateur, ligne de
 * répartition, population, valeur, unité, masquage — plutôt qu'un tableau
 * croisé : un indicateur de répartition n'a pas une valeur par cellule mais
 * dix, et un format long est ce qu'un tableur sait pivoter sans qu'on ait
 * deviné à sa place quel croisement on voulait.
 *
 * **Les totaux d'abord**, marqués comme tels sur chaque axe : ce sont les
 * chiffres du tableau de bord (`CA-2`), et le lecteur du fichier doit
 * pouvoir les reconnaître.
 *
 * **Une valeur masquée reste masquée** (`CA-4`) : cellule vide et motif
 * nommé — jamais zéro, qui dirait « personne » là où le seuil dit « trop peu
 * de monde » (`HRP-095`). La neutralisation des formules est celle de
 * `ligneCsv` (`HRP-042`), sans exception.
 */
export function entetesCsvRapport(rapport: RapportCalcule): readonly string[] {
  return [
    ...rapport.axes.map((axe) => LIBELLES_DIMENSION[axe.dimension]),
    'Indicateur',
    'Ligne',
    'Population',
    'Valeur',
    'Unité',
    'Masquage',
  ];
}

export function lignesCsvRapport(rapport: RapportCalcule): readonly string[] {
  const declarations = new Map<CodeIndicateur, Indicateur>(
    rapport.indicateurs.map((indicateur) => [indicateur.code, indicateur]),
  );
  const total = rapport.axes.map(() => 'Total');
  const lignes: string[] = [];

  const ecrire = (axes: readonly string[], valeurs: readonly ValeurComposee[]): void => {
    for (const valeur of valeurs) {
      const declaration = declarations.get(valeur.code);
      if (!declaration) continue;
      lignes.push(
        ligneCsv([
          ...axes,
          declaration.libelle,
          '',
          valeur.population,
          valeur.masque ? '' : chiffre(valeur.valeur, declaration.unite),
          declaration.unite,
          valeur.motifMasquage ?? '',
        ]),
      );
      for (const serie of valeur.series) {
        lignes.push(
          ligneCsv([
            ...axes,
            declaration.libelle,
            serie.libelle,
            serie.population,
            serie.masque ? '' : chiffre(serie.valeur, declaration.unite),
            declaration.unite,
            serie.motifMasquage ?? '',
          ]),
        );
      }
    }
  };

  ecrire(total, rapport.totaux);
  for (const cellule of rapport.cellules) {
    ecrire(cellule.coordonnees.map(libelle), cellule.valeurs);
  }
  return lignes;
}

function libelle(valeur: ValeurDimension): string {
  return valeur.libelle;
}

/**
 * L'entier du registre lu dans son unité, **sans flottant** (ADR 0001) :
 * les centièmes se coupent par division entière, la virgule est celle d'un
 * tableur francophone.
 */
function chiffre(valeur: number | null, unite: UniteIndicateur): string {
  if (valeur === null) return '';
  switch (unite) {
    case 'CENTIEMES_POURCENT':
    case 'CENTIEMES_JOUR':
    case 'CENTIEMES_DEMI_JOURNEE': {
      const signe = valeur < 0 ? '-' : '';
      const absolu = Math.abs(valeur);
      return `${signe}${String(Math.trunc(absolu / 100))},${String(absolu % 100).padStart(2, '0')}`;
    }
    case 'PERSONNES':
    case 'ABSENCES':
    case 'DOCUMENTS':
    case 'EVALUATIONS':
    case 'DEMANDES':
      return String(valeur);
  }
}

/** Le nom du fichier : l'identifiant, jamais le nom saisi, qui n'est pas un nom de fichier. */
export function nomFichierRapportCompose(id: string): string {
  return `rapport-compose-${id.slice(-12)}.csv`;
}
