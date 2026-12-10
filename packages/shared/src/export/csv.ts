/**
 * Écriture CSV (HRP-042, CA-6).
 *
 * Un format trivial en apparence, et trois pièges qui se payent tous chez
 * l'utilisateur, jamais chez nous :
 *
 *  • **l'encodage** — sans marque d'ordre d'octets, un tableur francophone
 *    lit l'UTF-8 comme du Latin-1 et affiche `BenoÃ®t` ;
 *  • **le séparateur** — la virgule est un séparateur décimal en français ;
 *    le point-virgule est ce que ces tableurs attendent ;
 *  • **l'injection de formule** — une cellule qui commence par `=` est
 *    exécutée à l'ouverture. Un nom saisi dans notre formulaire deviendrait
 *    une commande sur le poste de qui ouvre le fichier.
 */

/** Marque d'ordre d'octets. En tête de fichier, jamais ailleurs. */
export const CSV_BOM = '﻿';

/** Séparateur attendu par les tableurs francophones. */
export const CSV_SEPARATEUR = ';';

/** Fin de ligne CSV : `CRLF`, conformément à la RFC 4180. */
export const CSV_FIN_DE_LIGNE = '\r\n';

/**
 * Caractères qui font d'une cellule une **formule** à l'ouverture.
 *
 * `=` et `+` démarrent un calcul ; `-` aussi, par analogie avec un nombre
 * négatif ; `@` déclenche une référence dans certains tableurs. La tabulation
 * et le retour chariot sont dans la liste parce qu'ils sont ignorés avant
 * l'analyse — `\t=cmd` est traité comme `=cmd`.
 */
const AMORCES_DE_FORMULE = ['=', '+', '-', '@', '\t', '\r'];

/**
 * Échappe une valeur pour une cellule CSV.
 *
 * La neutralisation de formule précède la mise entre guillemets, et préfixe
 * d'une apostrophe plutôt que de retirer le caractère : le nom reste lisible,
 * et c'est une donnée de l'entreprise — on ne la censure pas, on l'empêche
 * d'être exécutée.
 */
export function celluleCsv(valeur: string | number | null | undefined): string {
  if (valeur === null || valeur === undefined) return '';

  let texte = String(valeur);
  if (texte.length > 0 && AMORCES_DE_FORMULE.includes(texte[0] as string)) {
    texte = `'${texte}`;
  }

  // Toujours entre guillemets : un séparateur, un guillemet ou un saut de
  // ligne dans la valeur casserait la ligne, et décider au cas par cas rend
  // le fichier plus difficile à relire qu'à écrire.
  return `"${texte.replace(/"/g, '""')}"`;
}

/** Une ligne CSV, terminée. */
export function ligneCsv(valeurs: readonly (string | number | null | undefined)[]): string {
  return valeurs.map(celluleCsv).join(CSV_SEPARATEUR) + CSV_FIN_DE_LIGNE;
}

/**
 * Date civile `2026-03-01` → `01/03/2026`.
 *
 * Reformatée et non rendue telle quelle : un tableur francophone interprète
 * `2026-03-01` comme du texte, et la colonne ne se trie plus.
 */
export function dateFrancaise(iso: string | null | undefined): string {
  if (!iso) return '';
  const [annee, mois, jour] = iso.slice(0, 10).split('-');
  if (!annee || !mois || !jour) return '';
  return `${jour}/${mois}/${annee}`;
}
