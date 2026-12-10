import { deflateSync } from 'node:zlib';

/**
 * Écriture d'un PDF minimal, sans bibliothèque (`HRP-128`).
 *
 * Aucune bibliothèque PDF n'est installable hors ligne, et le besoin est
 * étroit : du texte, des rectangles et des traits, en deux polices. Le
 * format le permet sans approximation — les **polices standard** (Helvetica
 * et Helvetica-Bold) n'ont pas à être embarquées, tout lecteur PDF les
 * fournit, et l'encodage `WinAnsiEncoding` couvre le français, ligatures
 * comprises. Le document reste **vectoriel** : il s'imprime net à toute
 * échelle, ce que `CA-1` demande.
 */

export interface PagePdf {
  largeur: number;
  hauteur: number;
  /** Flux d'opérateurs PDF, en chaîne dont chaque caractère est un octet (Latin-1). */
  flux: string;
}

/**
 * Caractères hors Latin-1 que `WinAnsiEncoding` place dans 0x80–0x9F.
 * Tout le reste au-delà de 0xFF devient `?` : un caractère qu'on ne sait pas
 * dessiner ne doit pas en devenir un autre en silence.
 */
const WIN_ANSI: Readonly<Record<string, number>> = {
  '€': 0x80,
  '‚': 0x82,
  ƒ: 0x83,
  '„': 0x84,
  '…': 0x85,
  '†': 0x86,
  '‡': 0x87,
  ˆ: 0x88,
  '‰': 0x89,
  Š: 0x8a,
  '‹': 0x8b,
  Œ: 0x8c,
  Ž: 0x8e,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
  '˜': 0x98,
  '™': 0x99,
  š: 0x9a,
  '›': 0x9b,
  œ: 0x9c,
  ž: 0x9e,
  Ÿ: 0x9f,
  // Espaces insécables qu'`Intl` glisse dans les dates et les nombres.
  ' ': 0x20,
  ' ': 0x20,
};

/** Texte → octets `WinAnsiEncoding`, échappés pour une chaîne littérale PDF. */
export function chainePdf(texte: string): string {
  let sortie = '';
  for (const caractere of texte.normalize('NFC')) {
    const code = caractere.codePointAt(0)!;
    let octet: number;
    if (WIN_ANSI[caractere] !== undefined) octet = WIN_ANSI[caractere]!;
    else if (code < 0x20) octet = 0x20;
    else if (code <= 0xff && !(code >= 0x80 && code <= 0x9f)) octet = code;
    else octet = 0x3f;
    if (octet === 0x28 || octet === 0x29 || octet === 0x5c) sortie += '\\';
    sortie += String.fromCharCode(octet);
  }
  return `(${sortie})`;
}

/** Nombre PDF : deux décimales au plus, sans zéros inutiles. */
export function n(valeur: number): string {
  return String(Math.round(valeur * 100) / 100);
}

/** Chaîne de texte d'information (`/Title`) : UTF-16BE avec marque d'ordre, en hexadécimal. */
function texteUnicode(texte: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < texte.length; i += 1) {
    hex += texte.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  }
  return `<${hex}>`;
}

function datePdf(date: Date): string {
  const iso = date.toISOString();
  return `(D:${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z)`;
}

/**
 * Assemble le document. Numérotation fixe : 1 catalogue, 2 arbre des pages,
 * 3 et 4 les polices, 5 les informations, puis une page et son flux par
 * paire. La table de références croisées porte les **positions en octets**,
 * d'où un assemblage en tampons et non en chaîne.
 */
export function documentPdf(
  pages: readonly PagePdf[],
  meta: { titre: string; creeLe: Date },
): Buffer {
  const premierePage = 6;
  const objets: (string | Buffer)[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages
      .map((_, i) => `${premierePage + 2 * i} 0 R`)
      .join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Title ${texteUnicode(meta.titre)} /Producer (HR Platform) /CreationDate ${datePdf(meta.creeLe)} >>`,
  ];

  pages.forEach((page, i) => {
    objets.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(page.largeur)} ${n(page.hauteur)}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${premierePage + 2 * i + 1} 0 R >>`,
    );
    const compresse = deflateSync(Buffer.from(page.flux, 'latin1'));
    objets.push(
      Buffer.concat([
        Buffer.from(`<< /Length ${compresse.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
        compresse,
        Buffer.from('\nendstream', 'latin1'),
      ]),
    );
  });

  // L'en-tête binaire signale aux outils de transfert un fichier non textuel.
  const morceaux: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let position = morceaux[0]!.length;
  const positions: number[] = [];
  objets.forEach((objet, i) => {
    positions.push(position);
    const bloc = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, 'latin1'),
      typeof objet === 'string' ? Buffer.from(objet, 'latin1') : objet,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    morceaux.push(bloc);
    position += bloc.length;
  });

  const xref =
    `xref\n0 ${objets.length + 1}\n0000000000 65535 f \n` +
    positions.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objets.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${position}\n%%EOF\n`;
  morceaux.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(morceaux);
}
