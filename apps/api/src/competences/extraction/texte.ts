import type { TypeFichier } from '@hrp/shared';
import { constants, inflateRawSync, inflateSync } from 'node:zlib';

/**
 * Le texte d'un document, **sans bibliothèque** (`HRP-130`).
 *
 * Aucune bibliothèque de lecture PDF ou OOXML n'est installable hors ligne
 * (`HRP-047`, `HRP-128`, même contrainte). Ce module lit ce qu'un CV
 * rédigé contient le plus souvent — le texte d'un PDF produit par un
 * traitement de texte, le corps d'un `.docx`, un CSV ou un JSON — et rend
 * `null` pour le reste plutôt que de deviner : un PDF numérisé n'a pas de
 * texte, seulement une image, et la saisie manuelle reste alors pleinement
 * disponible (`CA-7`).
 *
 * Le texte rendu **ne quitte pas ce processus** : il passe par la
 * minimisation, puis par le fournisseur, et n'est écrit nulle part.
 */

/** Plafond de décompression : un document de 10 Mo ne se déplie pas en 1 Go. */
const DECOMPRESSION_MAX = 20 * 1024 * 1024;

export function texteDuDocument(type: TypeFichier, octets: Buffer): string | null {
  try {
    switch (type) {
      case 'PDF':
        return texteDuPdf(octets);
      case 'DOCX':
        return texteDuDocx(octets);
      case 'CSV':
      case 'JSON':
        return texteBrut(octets);
      default:
        return null;
    }
  } catch {
    // Un document mal formé n'est pas une panne du serveur : c'est un
    // document illisible, et l'écran le dit.
    return null;
  }
}

function texteBrut(octets: Buffer): string {
  const utf8 = octets.toString('utf8');
  // Même règle que l'import (`HRP-047`) : UTF-8 d'abord, Windows-1252 à
  // défaut — un caractère de remplacement dit que le premier a échoué.
  return utf8.includes('�') ? octets.toString('latin1') : utf8;
}

// ---------------------------------------------------------------------------
// DOCX — une archive ZIP dont le corps est `word/document.xml`
// ---------------------------------------------------------------------------

function texteDuDocx(octets: Buffer): string | null {
  const xml = entreeZip(octets, 'word/document.xml');
  if (xml === null) return null;
  return xml
    .toString('utf8')
    .replace(/<w:tab\/>/g, ' ')
    .replace(/<w:br\/>|<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&');
}

/** Une entrée d'archive ZIP, lue par le répertoire central. */
function entreeZip(octets: Buffer, nom: string): Buffer | null {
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

// ---------------------------------------------------------------------------
// PDF — les opérateurs de texte des flux de contenu
// ---------------------------------------------------------------------------

/**
 * Lit les chaînes **littérales** des opérateurs `Tj`, `TJ`, `'` et `"`.
 *
 * Ce que ce lecteur ne lit pas, et le dit en rendant un texte vide : les
 * chaînes hexadécimales des polices composites (sans table `ToUnicode`, leurs
 * codes ne sont pas des caractères), les flux chiffrés et les images. Un CV
 * exporté par un traitement de texte courant passe ; un scan, jamais.
 */
function texteDuPdf(octets: Buffer): string {
  const binaire = octets.toString('latin1');
  const morceaux: string[] = [];
  const debutFlux = /stream\r?\n/g;

  let trouve: RegExpExecArray | null;
  while ((trouve = debutFlux.exec(binaire)) !== null) {
    const debut = trouve.index + trouve[0].length;
    const fin = binaire.indexOf('endstream', debut);
    if (fin < 0) break;
    debutFlux.lastIndex = fin + 'endstream'.length;

    const avant = binaire.slice(Math.max(0, trouve.index - 600), trouve.index);
    const dictionnaire = avant.slice(Math.max(0, avant.lastIndexOf(' obj')));
    if (/\/Subtype\s*\/Image/.test(dictionnaire)) continue;

    let donnees: Buffer = octets.subarray(debut, fin);
    if (/\/FlateDecode/.test(dictionnaire)) {
      try {
        donnees = inflateSync(donnees, {
          finishFlush: constants.Z_SYNC_FLUSH,
          maxOutputLength: DECOMPRESSION_MAX,
        });
      } catch {
        continue;
      }
    } else if (/\/Filter/.test(dictionnaire)) {
      // Un autre filtre (DCT, LZW…) : une image, ou un format qu'on ne lit pas.
      continue;
    }

    const texte = operateursDeTexte(donnees.toString('latin1'));
    if (texte.trim() !== '') morceaux.push(texte);
  }
  return morceaux.join('\n');
}

function operateursDeTexte(contenu: string): string {
  const lignes: string[] = [];
  let courante = '';
  let chaines: string[] = [];
  let nombres: number[] = [];

  const finDeLigne = (): void => {
    if (courante.trim() !== '') lignes.push(courante.trim());
    courante = '';
  };

  let i = 0;
  while (i < contenu.length) {
    const c = contenu[i] as string;

    if (c === '(') {
      const [texte, suite] = litterale(contenu, i);
      chaines.push(texte);
      i = suite;
      continue;
    }

    if (c === '[') {
      // Tableau de `TJ` : des chaînes et des décalages ; un grand décalage
      // négatif sépare deux mots.
      let j = i + 1;
      let assemble = '';
      while (j < contenu.length && contenu[j] !== ']') {
        const d = contenu[j] as string;
        if (d === '(') {
          const [texte, suite] = litterale(contenu, j);
          assemble += texte;
          j = suite;
        } else if (/[-\d.]/.test(d)) {
          const nombre = /^-?\d*\.?\d+/.exec(contenu.slice(j, j + 24));
          if (nombre !== null) {
            if (Number(nombre[0]) < -200) assemble += ' ';
            j += nombre[0].length;
          } else {
            j += 1;
          }
        } else if (d === '<') {
          const fermeture = contenu.indexOf('>', j);
          j = fermeture < 0 ? contenu.length : fermeture + 1;
        } else {
          j += 1;
        }
      }
      chaines.push(assemble);
      i = j + 1;
      continue;
    }

    if (c === '<' && contenu[i + 1] !== '<') {
      const fermeture = contenu.indexOf('>', i);
      i = fermeture < 0 ? contenu.length : fermeture + 1;
      continue;
    }

    if (/[-\d.]/.test(c)) {
      const nombre = /^-?\d*\.?\d+/.exec(contenu.slice(i, i + 24));
      if (nombre !== null) {
        nombres.push(Number(nombre[0]));
        i += nombre[0].length;
        continue;
      }
    }

    if (/[A-Za-z'"*]/.test(c)) {
      const operateur = /^[A-Za-z'"*]+/.exec(contenu.slice(i, i + 8))?.[0] ?? c;
      switch (operateur) {
        case 'Tj':
        case 'TJ':
          courante += chaines.join('');
          break;
        case "'":
        case '"':
          finDeLigne();
          courante += chaines.join('');
          break;
        case 'Td':
        case 'TD': {
          // Un déplacement vertical change de ligne ; un déplacement
          // horizontal seul sépare deux morceaux de la même ligne.
          const ty = nombres[nombres.length - 1] ?? 0;
          if (ty !== 0) finDeLigne();
          else courante += ' ';
          break;
        }
        case 'T*':
        case 'Tm':
        case 'ET':
          finDeLigne();
          break;
        default:
          break;
      }
      chaines = [];
      nombres = [];
      i += operateur.length;
      continue;
    }

    i += 1;
  }
  finDeLigne();
  return lignes.join('\n');
}

/** Une chaîne littérale PDF, parenthèses imbriquées et échappements compris. */
function litterale(contenu: string, ouverture: number): [string, number] {
  let profondeur = 1;
  let texte = '';
  let i = ouverture + 1;
  while (i < contenu.length && profondeur > 0) {
    const c = contenu[i] as string;
    if (c === '\\') {
      const suivant = contenu[i + 1] ?? '';
      const echappements: Record<string, string> = {
        n: '\n',
        r: '\r',
        t: '\t',
        b: '',
        f: '',
        '(': '(',
        ')': ')',
        '\\': '\\',
      };
      if (suivant in echappements) {
        texte += echappements[suivant];
        i += 2;
      } else if (/[0-7]/.test(suivant)) {
        const octal = /^[0-7]{1,3}/.exec(contenu.slice(i + 1, i + 4))?.[0] ?? '0';
        texte += String.fromCharCode(parseInt(octal, 8));
        i += 1 + octal.length;
      } else if (suivant === '\n' || suivant === '\r') {
        i += suivant === '\r' && contenu[i + 2] === '\n' ? 3 : 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (c === '(') profondeur += 1;
    if (c === ')') profondeur -= 1;
    if (profondeur > 0) texte += c;
    i += 1;
  }
  return [texte, i];
}
