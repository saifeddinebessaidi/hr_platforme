/**
 * Lecteur XML **strict et minimal**, pour les assertions SAML (`HRP-133`).
 *
 * Écrit à la main faute de bibliothèque installable hors ligne (`HRP-128`,
 * `HRP-130`, même contrainte). Ce qu'il refuse compte autant que ce qu'il
 * lit :
 *
 *  - **aucune DTD** — `<!DOCTYPE` est refusé d'entrée, ce qui ferme
 *    l'expansion d'entités (« milliard de rires ») et les entités externes
 *    (XXE) sans avoir à les désarmer une à une ;
 *  - **aucune instruction de traitement** hors la déclaration XML : une
 *    assertion n'en a pas besoin, et la canonicalisation aurait à les rendre ;
 *  - **une seule racine**, des balises équilibrées, des attributs uniques.
 *
 * C'est le **même** arbre qui sert à vérifier la signature et à lire les
 * données : deux lecteurs auraient pu ne pas voir le même document, ce qui
 * est exactement la porte des attaques par enveloppement.
 */

export const XMLNS_URI = 'http://www.w3.org/2000/xmlns/';
export const XML_URI = 'http://www.w3.org/XML/1998/namespace';

export interface AttributXml {
  /** Nom tel qu'écrit (`saml:Format`). */
  qname: string;
  prefix: string | null;
  local: string;
  /** Espace de noms résolu, chaîne vide si aucun. */
  uri: string;
  value: string;
}

export interface ElementXml {
  kind: 'element';
  qname: string;
  prefix: string | null;
  local: string;
  uri: string;
  attributes: AttributXml[];
  /** Déclarations portées par l'élément lui-même : préfixe (`''` = défaut) → URI. */
  declarations: Map<string, string>;
  /** Espaces de noms en vigueur sur l'élément, déclarations héritées comprises. */
  inScope: Map<string, string>;
  children: NoeudXml[];
  parent: ElementXml | null;
}

export interface TexteXml {
  kind: 'text';
  value: string;
}

export type NoeudXml = ElementXml | TexteXml;

export class XmlInvalide extends Error {
  constructor(motif: string) {
    super(`XML refusé : ${motif}`);
    this.name = 'XmlInvalide';
  }
}

const NOM = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;

/** Taille maximale d'un document accepté — une assertion tient en quelques ko. */
export const XML_TAILLE_MAX = 256 * 1024;

export function analyserXml(source: string): ElementXml {
  if (source.length > XML_TAILLE_MAX) throw new XmlInvalide('document trop volumineux');
  // Fins de ligne normalisées, comme le prescrit XML 1.0 §2.11.
  const texte = source.replace(/\r\n?/g, '\n');
  let i = 0;
  let racine: ElementXml | null = null;
  const pile: ElementXml[] = [];

  const ajouterTexte = (valeur: string): void => {
    const courant = pile[pile.length - 1];
    if (!courant) {
      if (valeur.trim() !== '') throw new XmlInvalide('texte hors de la racine');
      return;
    }
    const dernier = courant.children[courant.children.length - 1];
    if (dernier?.kind === 'text') dernier.value += valeur;
    else courant.children.push({ kind: 'text', value: valeur });
  };

  while (i < texte.length) {
    const ouvrant = texte.indexOf('<', i);
    if (ouvrant === -1) {
      ajouterTexte(decoderEntites(texte.slice(i)));
      break;
    }
    if (ouvrant > i) ajouterTexte(decoderEntites(texte.slice(i, ouvrant)));
    i = ouvrant;

    if (texte.startsWith('<?', i)) {
      const fin = texte.indexOf('?>', i);
      if (fin === -1) throw new XmlInvalide('instruction non fermée');
      // Seule la déclaration XML, en tête de document, est admise.
      if (i !== 0 || !/^<\?xml[\s?]/.test(texte.slice(i, i + 6))) {
        throw new XmlInvalide('instruction de traitement');
      }
      i = fin + 2;
      continue;
    }
    if (texte.startsWith('<!--', i)) {
      const fin = texte.indexOf('-->', i + 4);
      if (fin === -1) throw new XmlInvalide('commentaire non fermé');
      // Les commentaires disparaissent : la canonicalisation retenue les exclut.
      i = fin + 3;
      continue;
    }
    if (texte.startsWith('<![CDATA[', i)) {
      const fin = texte.indexOf(']]>', i + 9);
      if (fin === -1) throw new XmlInvalide('section CDATA non fermée');
      if (pile.length === 0) throw new XmlInvalide('CDATA hors de la racine');
      ajouterTexte(texte.slice(i + 9, fin));
      i = fin + 3;
      continue;
    }
    if (texte.startsWith('<!', i)) throw new XmlInvalide('DTD ou déclaration refusée');

    if (texte.startsWith('</', i)) {
      const fin = texte.indexOf('>', i);
      if (fin === -1) throw new XmlInvalide('balise fermante non fermée');
      const nom = texte.slice(i + 2, fin).trim();
      const courant = pile.pop();
      if (!courant || courant.qname !== nom) throw new XmlInvalide('balises non équilibrées');
      i = fin + 1;
      continue;
    }

    // Balise ouvrante.
    const { element, fin, vide } = lireBalise(texte, i, pile[pile.length - 1] ?? null);
    i = fin;
    const parent = pile[pile.length - 1];
    if (parent) parent.children.push(element);
    else if (racine) throw new XmlInvalide('plusieurs racines');
    else racine = element;
    if (!vide) pile.push(element);
  }

  if (pile.length > 0) throw new XmlInvalide('balises non fermées');
  if (!racine) throw new XmlInvalide('document vide');
  return racine;
}

function lireBalise(
  texte: string,
  debut: number,
  parent: ElementXml | null,
): { element: ElementXml; fin: number; vide: boolean } {
  let i = debut + 1;
  const nomMatch = /^[^\s/>]+/.exec(texte.slice(i));
  if (!nomMatch) throw new XmlInvalide('balise sans nom');
  const qname = nomMatch[0];
  if (!NOM.test(qname)) throw new XmlInvalide('nom de balise invalide');
  i += qname.length;

  const brut: { qname: string; value: string }[] = [];
  for (;;) {
    while (i < texte.length && /\s/.test(texte[i] ?? '')) i++;
    if (texte.startsWith('/>', i)) {
      i += 2;
      return { ...construire(qname, brut, parent), vide: true, fin: i };
    }
    if (texte[i] === '>') {
      i += 1;
      return { ...construire(qname, brut, parent), vide: false, fin: i };
    }
    const attrMatch = /^([^\s=/>]+)\s*=\s*(["'])/.exec(texte.slice(i));
    if (!attrMatch) throw new XmlInvalide('attribut mal formé');
    const nomAttr = attrMatch[1] ?? '';
    const guillemet = attrMatch[2] ?? '"';
    if (!NOM.test(nomAttr)) throw new XmlInvalide('nom d’attribut invalide');
    i += attrMatch[0].length;
    const finValeur = texte.indexOf(guillemet, i);
    if (finValeur === -1) throw new XmlInvalide('valeur d’attribut non fermée');
    const valeurBrute = texte.slice(i, finValeur);
    if (valeurBrute.includes('<')) throw new XmlInvalide('« < » dans une valeur d’attribut');
    // Normalisation des valeurs d'attribut (XML 1.0 §3.3.3) : les blancs
    // littéraux deviennent des espaces, **avant** le décodage des références.
    const valeur = decoderEntites(valeurBrute.replace(/[\t\n]/g, ' '));
    if (brut.some((a) => a.qname === nomAttr)) throw new XmlInvalide('attribut en double');
    brut.push({ qname: nomAttr, value: valeur });
    i = finValeur + 1;
  }
}

function construire(
  qname: string,
  brut: { qname: string; value: string }[],
  parent: ElementXml | null,
): { element: ElementXml } {
  const declarations = new Map<string, string>();
  const ordinaires: { qname: string; value: string }[] = [];
  for (const a of brut) {
    if (a.qname === 'xmlns') declarations.set('', a.value);
    else if (a.qname.startsWith('xmlns:')) declarations.set(a.qname.slice(6), a.value);
    else ordinaires.push(a);
  }
  const inScope = new Map(parent?.inScope ?? [['xml', XML_URI]]);
  for (const [prefixe, uri] of declarations) inScope.set(prefixe, uri);

  const [prefix, local] = decouper(qname);
  const uri = prefix === null ? (inScope.get('') ?? '') : inScope.get(prefix);
  if (uri === undefined) throw new XmlInvalide(`préfixe non déclaré : ${prefix ?? ''}`);

  const attributes: AttributXml[] = ordinaires.map((a) => {
    const [p, l] = decouper(a.qname);
    // Un attribut sans préfixe n'appartient à aucun espace de noms (XML
    // Namespaces §6.2), pas même à l'espace par défaut.
    const u = p === null ? '' : inScope.get(p);
    if (u === undefined) throw new XmlInvalide(`préfixe non déclaré : ${p ?? ''}`);
    return { qname: a.qname, prefix: p, local: l, uri: u, value: a.value };
  });
  const vus = new Set<string>();
  for (const a of attributes) {
    const cle = `${a.uri}|${a.local}`;
    if (vus.has(cle)) throw new XmlInvalide('attribut en double');
    vus.add(cle);
  }

  return {
    element: {
      kind: 'element',
      qname,
      prefix,
      local,
      uri,
      attributes,
      declarations,
      inScope,
      children: [],
      parent,
    },
  };
}

function decouper(qname: string): [string | null, string] {
  const deux = qname.indexOf(':');
  return deux === -1 ? [null, qname] : [qname.slice(0, deux), qname.slice(deux + 1)];
}

const ENTITES: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

function decoderEntites(brut: string): string {
  return brut.replace(/&([^;]*);?/g, (tout, nom: string) => {
    if (!tout.endsWith(';')) throw new XmlInvalide('référence non terminée');
    if (nom.startsWith('#x')) return codePoint(Number.parseInt(nom.slice(2), 16));
    if (nom.startsWith('#')) return codePoint(Number.parseInt(nom.slice(1), 10));
    const valeur = ENTITES[nom];
    // Aucune DTD, donc aucune autre entité : une référence inconnue est refusée.
    if (valeur === undefined) throw new XmlInvalide(`entité inconnue : ${nom}`);
    return valeur;
  });
}

function codePoint(n: number): string {
  if (!Number.isInteger(n) || n <= 0 || n > 0x10ffff) throw new XmlInvalide('référence invalide');
  return String.fromCodePoint(n);
}

// ---------------------------------------------------------------------------
// Parcours
// ---------------------------------------------------------------------------

export function enfants(element: ElementXml, uri: string, local: string): ElementXml[] {
  return element.children.filter(
    (n): n is ElementXml => n.kind === 'element' && n.uri === uri && n.local === local,
  );
}

export function enfant(element: ElementXml, uri: string, local: string): ElementXml | null {
  return enfants(element, uri, local)[0] ?? null;
}

/** Tous les descendants (l'élément compris) qui portent ce nom. */
export function descendants(element: ElementXml, uri: string, local: string): ElementXml[] {
  const trouves: ElementXml[] = [];
  const parcourir = (e: ElementXml): void => {
    if (e.uri === uri && e.local === local) trouves.push(e);
    for (const n of e.children) if (n.kind === 'element') parcourir(n);
  };
  parcourir(element);
  return trouves;
}

/** Tous les éléments du document, la racine comprise. */
export function tousLesElements(racine: ElementXml): ElementXml[] {
  const trouves: ElementXml[] = [];
  const parcourir = (e: ElementXml): void => {
    trouves.push(e);
    for (const n of e.children) if (n.kind === 'element') parcourir(n);
  };
  parcourir(racine);
  return trouves;
}

/** Attribut sans espace de noms. */
export function attribut(element: ElementXml, local: string): string | null {
  return element.attributes.find((a) => a.uri === '' && a.local === local)?.value ?? null;
}

/** Texte de l'élément, enfants textuels seulement, blancs de bord retirés. */
export function texteDe(element: ElementXml): string {
  return element.children
    .filter((n): n is TexteXml => n.kind === 'text')
    .map((n) => n.value)
    .join('')
    .trim();
}
