import { deflateRawSync } from 'node:zlib';

/**
 * Documents fabriqués octet par octet pour les suites de `HRP-130` : un PDF
 * minimal à flux littéraux ou compressés, une archive ZIP (DOCX) montée à la
 * main. Aucune bibliothèque n'est installable hors ligne, et un document
 * fabriqué dit exactement ce qu'il contient.
 */

export interface FluxPdf {
  contenu: Buffer | string;
  dictionnaire?: string;
}

/** Un PDF minimal : chaque flux est un objet numéroté, sans table de références. */
export function pdf(...flux: FluxPdf[]): Buffer {
  const morceaux: Buffer[] = [Buffer.from('%PDF-1.7\n', 'latin1')];
  flux.forEach((f, rang) => {
    const donnees = typeof f.contenu === 'string' ? Buffer.from(f.contenu, 'latin1') : f.contenu;
    morceaux.push(
      Buffer.from(
        `${rang + 1} 0 obj\n<< /Length ${donnees.length} ${f.dictionnaire ?? ''} >>\nstream\n`,
        'latin1',
      ),
      donnees,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
    );
  });
  morceaux.push(Buffer.from('%%EOF\n', 'latin1'));
  return Buffer.concat(morceaux);
}

export interface EntreeZip {
  nom: string;
  contenu: Buffer;
  /** 0 : stockée ; 8 : compressée ; autre : méthode que le lecteur ignore. */
  methode?: number;
}

/** Une archive ZIP minimale, répertoire central compris (CRC non vérifié). */
export function zip(entrees: EntreeZip[]): Buffer {
  const locaux: Buffer[] = [];
  const centraux: Buffer[] = [];
  let decalage = 0;
  for (const entree of entrees) {
    const methode = entree.methode ?? 8;
    const donnees = methode === 8 ? deflateRawSync(entree.contenu) : entree.contenu;
    const nom = Buffer.from(entree.nom, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(methode, 8);
    local.writeUInt32LE(donnees.length, 18);
    local.writeUInt32LE(entree.contenu.length, 22);
    local.writeUInt16LE(nom.length, 26);
    local.writeUInt16LE(0, 28);
    locaux.push(local, nom, donnees);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(methode, 10);
    central.writeUInt32LE(donnees.length, 20);
    central.writeUInt32LE(entree.contenu.length, 24);
    central.writeUInt16LE(nom.length, 28);
    central.writeUInt32LE(decalage, 42);
    centraux.push(central, nom);

    decalage += 30 + nom.length + donnees.length;
  }
  const repertoire = Buffer.concat(centraux);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(entrees.length, 8);
  fin.writeUInt16LE(entrees.length, 10);
  fin.writeUInt32LE(repertoire.length, 12);
  fin.writeUInt32LE(decalage, 16);
  return Buffer.concat([...locaux, repertoire, fin]);
}
