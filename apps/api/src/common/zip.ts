import { inflateRawSync } from 'node:zlib';

/**
 * Lecture d'une entrée d'archive ZIP par son répertoire central, sans
 * bibliothèque : `.docx` (`HRP-130`) et `.xlsx` (`HRP-047`) en sont.
 *
 * Une archive tronquée lève une `RangeError` : l'appelant en fait un fichier
 * illisible.
 */

/** Plafond de décompression : un document de 10 Mo ne se déplie pas en 1 Go. */
export const DECOMPRESSION_MAX = 20 * 1024 * 1024;

/** Une entrée d'archive ZIP, lue par le répertoire central. */
export function entreeZip(octets: Buffer, nom: string): Buffer | null {
  const SIGNATURE_FIN = 0x06054b50;
  const SIGNATURE_CENTRALE = 0x02014b50;

  let fin = -1;
  for (let i = octets.length - 22; i >= Math.max(0, octets.length - 65_557); i -= 1) {
    if (octets.readUInt32LE(i) === SIGNATURE_FIN) {
      fin = i;
      break;
    }
  }
  if (fin < 0) return null;

  const entrees = octets.readUInt16LE(fin + 10);
  let position = octets.readUInt32LE(fin + 16);

  for (let k = 0; k < entrees; k += 1) {
    if (octets.readUInt32LE(position) !== SIGNATURE_CENTRALE) return null;
    const methode = octets.readUInt16LE(position + 10);
    const tailleCompressee = octets.readUInt32LE(position + 20);
    const longueurNom = octets.readUInt16LE(position + 28);
    const longueurExtra = octets.readUInt16LE(position + 30);
    const longueurCommentaire = octets.readUInt16LE(position + 32);
    const enTeteLocal = octets.readUInt32LE(position + 42);
    const nomEntree = octets.toString('utf8', position + 46, position + 46 + longueurNom);

    if (nomEntree === nom) {
      const debut =
        enTeteLocal +
        30 +
        octets.readUInt16LE(enTeteLocal + 26) +
        octets.readUInt16LE(enTeteLocal + 28);
      const contenu = octets.subarray(debut, debut + tailleCompressee);
      if (methode === 0) return contenu;
      if (methode === 8) return inflateRawSync(contenu, { maxOutputLength: DECOMPRESSION_MAX });
      return null;
    }
    position += 46 + longueurNom + longueurExtra + longueurCommentaire;
  }
  return null;
}
