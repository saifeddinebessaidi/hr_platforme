import { entreeZip } from './zip';

/**
 * Lecteur de classeur `.xlsx`, sans bibliothèque (`HRP-047`).
 *
 * Il rend la **première feuille visible** en lignes de texte, comme le lecteur
 * CSV : l'import valide ensuite l'un et l'autre de la même façon. Les dates,
 * qu'un tableur stocke en nombre de jours, ressortent en `AAAA-MM-JJ`.
 *
 * L'analyse se fait par jetons, en temps linéaire : le fichier vient d'un
 * utilisateur, et une balise jamais refermée ne doit pas bloquer le serveur.
 */

/** Au-delà, ce sont des colonnes mises en forme par erreur jusqu'à `XFD`. */
const COLONNES_MAX = 200;

/** Formats de date prédéfinis d'Excel ; les formats d'heure seule en sont exclus. */
const FORMATS_DATE = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53]);

export function estUneArchive(octets: Buffer): boolean {
  return octets.length > 4 && octets.readUInt32LE(0) === 0x04034b50;
}

/** Ancien format `.xls`, ou classeur protégé par mot de passe : illisibles ici. */
export function estUnClasseurAncien(octets: Buffer): boolean {
  return octets.length > 4 && octets.readUInt32BE(0) === 0xd0cf11e0;
}

/** Une ligne non vide, au numéro que le tableur affiche. */
export interface LigneFeuille {
  numero: number;
  cellules: string[];
}

/** `null` : ce n'est pas un classeur lisible. */
export function lireXlsx(octets: Buffer): LigneFeuille[] | null {
  try {
    const classeur = texte(octets, 'xl/workbook.xml');
    if (classeur === null) return null;

    const chemin = premiereFeuille(classeur, texte(octets, 'xl/_rels/workbook.xml.rels') ?? '');
    const feuille = chemin === null ? null : texte(octets, chemin);
    if (feuille === null) return null;

    return lignesDe(feuille, {
      partages: textesPartages(texte(octets, 'xl/sharedStrings.xml') ?? ''),
      dates: stylesDeDate(texte(octets, 'xl/styles.xml') ?? ''),
      depuis1904: /\bdate1904="(1|true)"/.test(classeur),
    });
  } catch {
    return null;
  }
}

function texte(octets: Buffer, nom: string): string | null {
  return entreeZip(octets, nom)?.toString('utf8') ?? null;
}

// ---------------------------------------------------------------------------
// XML
// ---------------------------------------------------------------------------

type Jeton =
  | { genre: 'ouvre'; nom: string; attributs: string; vide: boolean }
  | { genre: 'ferme'; nom: string }
  | { genre: 'texte'; valeur: string };

function* jetons(xml: string): Generator<Jeton> {
  for (const m of xml.matchAll(/<(\/?)(?:[\w.-]+:)?([\w.-]+)([^<>]*)>|([^<]+)/g)) {
    if (m[4] !== undefined) yield { genre: 'texte', valeur: decoderXml(m[4]) };
    else if (m[1] === '/') yield { genre: 'ferme', nom: m[2] ?? '' };
    else {
      const attributs = m[3] ?? '';
      yield { genre: 'ouvre', nom: m[2] ?? '', attributs, vide: attributs.endsWith('/') };
    }
  }
}

function attribut(attributs: string, nom: string): string | null {
  const trouve = new RegExp(`(?:^|\\s)${nom}="([^"]*)"`).exec(attributs);
  return trouve ? decoderXml(trouve[1] ?? '') : null;
}

const ENTITES: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

function decoderXml(valeur: string): string {
  return valeur.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (entier, corps: string) => {
    if (!corps.startsWith('#')) return ENTITES[corps] ?? entier;
    const code = /^#x/i.test(corps) ? parseInt(corps.slice(2), 16) : Number(corps.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

// ---------------------------------------------------------------------------
// Classeur, textes et styles
// ---------------------------------------------------------------------------

function premiereFeuille(classeur: string, relations: string): string | null {
  let identifiant: string | null = null;
  for (const jeton of jetons(classeur)) {
    if (jeton.genre !== 'ouvre' || jeton.nom !== 'sheet') continue;
    if ((attribut(jeton.attributs, 'state') ?? 'visible') !== 'visible') continue;
    identifiant = attribut(jeton.attributs, '(?:[\\w.-]+:)?id');
    break;
  }
  if (identifiant === null) return null;

  for (const jeton of jetons(relations)) {
    if (jeton.genre !== 'ouvre' || jeton.nom !== 'Relationship') continue;
    if (attribut(jeton.attributs, 'Id') !== identifiant) continue;
    const cible = attribut(jeton.attributs, 'Target') ?? '';
    return cible.startsWith('/') ? cible.slice(1) : `xl/${cible}`;
  }
  return null;
}

function textesPartages(xml: string): string[] {
  const textes: string[] = [];
  let courant: string | null = null;
  let dansTexte = false;
  // `rPh` : la prononciation d'un texte japonais, pas le texte.
  let phonetique = false;

  for (const jeton of jetons(xml)) {
    if (jeton.genre === 'texte') {
      if (courant !== null && dansTexte && !phonetique) courant += jeton.valeur;
    } else if (jeton.nom === 'si') {
      if (jeton.genre === 'ferme') {
        textes.push(courant ?? '');
        courant = null;
      } else if (jeton.vide) textes.push('');
      else courant = '';
    } else if (jeton.nom === 't') dansTexte = jeton.genre === 'ouvre' && !jeton.vide;
    else if (jeton.nom === 'rPh') phonetique = jeton.genre === 'ouvre' && !jeton.vide;
  }
  return textes;
}

/** Pour chaque style de cellule : affiche-t-il une date ? */
function stylesDeDate(xml: string): boolean[] {
  const personnalises = new Map<number, boolean>();
  const styles: boolean[] = [];
  let dansCellules = false;

  for (const jeton of jetons(xml)) {
    if (jeton.genre === 'texte') continue;
    if (jeton.nom === 'cellXfs') dansCellules = jeton.genre === 'ouvre';
    if (jeton.genre !== 'ouvre') continue;
    if (jeton.nom === 'numFmt') {
      const code = attribut(jeton.attributs, 'formatCode') ?? '';
      const nu = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
      personnalises.set(
        Number(attribut(jeton.attributs, 'numFmtId')),
        /[dy]/i.test(nu) && !/^(general|standard)$/i.test(nu),
      );
    } else if (jeton.nom === 'xf' && dansCellules) {
      const format = Number(attribut(jeton.attributs, 'numFmtId') ?? 0);
      styles.push(personnalises.get(format) ?? FORMATS_DATE.has(format));
    }
  }
  return styles;
}

// ---------------------------------------------------------------------------
// Feuille
// ---------------------------------------------------------------------------

interface Contexte {
  partages: readonly string[];
  dates: readonly boolean[];
  depuis1904: boolean;
}

function lignesDe(xml: string, contexte: Contexte): LigneFeuille[] {
  const lignes: LigneFeuille[] = [];
  let numero = 0;
  let ligne: string[] = [];
  let colonne = -1;
  let type = 'n';
  let style = 0;
  let valeur = '';
  let dansValeur = false;

  for (const jeton of jetons(xml)) {
    if (jeton.genre === 'texte') {
      if (dansValeur) valeur += jeton.valeur;
      continue;
    }
    const ouvre = jeton.genre === 'ouvre';
    switch (jeton.nom) {
      case 'row':
        if (ouvre) {
          ligne = [];
          colonne = -1;
          numero = Number(attribut(jeton.attributs, 'r') ?? numero + 1);
        } else if (ligne.some((cellule) => cellule !== '')) {
          lignes.push({ numero, cellules: ligne });
        }
        break;
      case 'c':
        if (ouvre) {
          const reference = /^[A-Z]+/.exec(attribut(jeton.attributs, 'r') ?? '')?.[0];
          colonne = reference === undefined ? colonne + 1 : rangDeColonne(reference);
          type = attribut(jeton.attributs, 't') ?? 'n';
          style = Number(attribut(jeton.attributs, 's') ?? 0);
          valeur = '';
        } else if (colonne < COLONNES_MAX) {
          while (ligne.length < colonne) ligne.push('');
          ligne[colonne] = valeurDe(type, style, valeur, contexte).trim();
        }
        break;
      // `v` : la valeur ; `t` : un texte écrit dans la cellule. `f`, la
      // formule, est ignorée : c'est son résultat qu'on importe.
      case 'v':
      case 't':
        dansValeur = ouvre && !jeton.vide;
        break;
      default:
        break;
    }
  }
  return lignes;
}

function rangDeColonne(lettres: string): number {
  let rang = 0;
  for (const lettre of lettres) rang = rang * 26 + lettre.charCodeAt(0) - 64;
  return rang - 1;
}

function valeurDe(type: string, style: number, brut: string, contexte: Contexte): string {
  switch (type) {
    case 's':
      return contexte.partages[Number(brut)] ?? '';
    case 'str':
    case 'inlineStr':
      return brut;
    case 'd':
      return brut.slice(0, 10);
    case 'b':
      return brut === '1' ? 'VRAI' : 'FAUX';
    case 'e':
      return '';
    default: {
      if (brut.trim() === '') return '';
      const nombre = Number(brut);
      if (!Number.isFinite(nombre)) return brut;
      if (contexte.dates[style] !== true) return String(nombre);
      const jours = Math.floor(nombre) + (contexte.depuis1904 ? 1462 : 0);
      const date = new Date(Date.UTC(1899, 11, 30) + jours * 86_400_000);
      return Number.isNaN(date.getTime()) ? brut : date.toISOString().slice(0, 10);
    }
  }
}
