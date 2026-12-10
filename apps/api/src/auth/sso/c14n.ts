import { XML_URI, type ElementXml, type NoeudXml } from './xml';

/**
 * Canonicalisation XML **exclusive**, sans commentaires
 * (`http://www.w3.org/2001/10/xml-exc-c14n#`, `HRP-133`).
 *
 * La seule admise : c'est celle que les fournisseurs SAML emploient, et en
 * accepter une seconde aurait doublé la surface d'un code écrit à la main.
 * Une divergence avec la norme fait **échouer** une signature valide — elle
 * ne fait jamais passer une signature fausse, puisque le condensat et la
 * signature sont recalculés sur ce rendu et comparés à ce que le fournisseur
 * a signé.
 *
 * Règles appliquées (Exclusive XML Canonicalization 1.0, §3) :
 *  - une déclaration d'espace de noms n'est rendue que si l'élément ou un de
 *    ses attributs l'**utilise visiblement**, ou si son préfixe figure dans la
 *    liste inclusive — et seulement si l'ancêtre **rendu** ne l'a pas déjà
 *    rendue avec la même valeur ;
 *  - déclarations triées par préfixe, attributs par (URI, nom local) ;
 *  - éléments vides rendus en paire de balises ; échappements normatifs.
 */

export const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';

export interface OptionsC14n {
  /** Préfixes traités de façon inclusive (`InclusiveNamespaces PrefixList`). `#default` = défaut. */
  prefixesInclusifs?: readonly string[];
  /** Élément retiré du rendu — la transformation `enveloped-signature`. */
  exclure?: ElementXml | null;
}

export function canonicaliser(racine: ElementXml, options: OptionsC14n = {}): string {
  const inclusifs = new Set(
    (options.prefixesInclusifs ?? []).map((p) => (p === '#default' ? '' : p)),
  );
  const morceaux: string[] = [];
  rendreElement(racine, new Map(), inclusifs, options.exclure ?? null, morceaux);
  return morceaux.join('');
}

function rendreElement(
  element: ElementXml,
  rendusParLAncetre: ReadonlyMap<string, string>,
  inclusifs: ReadonlySet<string>,
  exclure: ElementXml | null,
  sortie: string[],
): void {
  // Préfixes utilisés visiblement : celui de l'élément, ceux de ses attributs.
  const utilises = new Set<string>();
  utilises.add(element.prefix ?? '');
  for (const a of element.attributes) if (a.prefix !== null) utilises.add(a.prefix);

  const candidats = new Set<string>(utilises);
  for (const p of inclusifs) if (element.inScope.has(p)) candidats.add(p);

  const rendus = new Map(rendusParLAncetre);
  const declarations: { prefixe: string; uri: string }[] = [];
  for (const prefixe of candidats) {
    if (prefixe === 'xml') continue;
    const uri = element.inScope.get(prefixe) ?? '';
    const deja = rendusParLAncetre.get(prefixe);
    if (prefixe === '') {
      // Défaut vide : à rendre (`xmlns=""`) seulement si un ancêtre rendu en
      // avait posé un non vide.
      if (uri === '' && (deja === undefined || deja === '')) continue;
    }
    if (deja === uri) continue;
    declarations.push({ prefixe, uri });
    rendus.set(prefixe, uri);
  }
  declarations.sort((a, b) => comparer(a.prefixe, b.prefixe));

  const attributs = [...element.attributes].sort(
    (a, b) => comparer(a.uri, b.uri) || comparer(a.local, b.local),
  );

  sortie.push('<', element.qname);
  for (const d of declarations) {
    sortie.push(
      ' ',
      d.prefixe === '' ? 'xmlns' : `xmlns:${d.prefixe}`,
      '="',
      echapperAttribut(d.uri),
      '"',
    );
  }
  for (const a of attributs) {
    // `xml:*` garde son préfixe ; l'URI XML n'est jamais déclarée.
    const nom = a.uri === XML_URI ? `xml:${a.local}` : a.qname;
    sortie.push(' ', nom, '="', echapperAttribut(a.value), '"');
  }
  sortie.push('>');

  for (const n of element.children) rendreNoeud(n, rendus, inclusifs, exclure, sortie);

  sortie.push('</', element.qname, '>');
}

function rendreNoeud(
  noeud: NoeudXml,
  rendus: ReadonlyMap<string, string>,
  inclusifs: ReadonlySet<string>,
  exclure: ElementXml | null,
  sortie: string[],
): void {
  if (noeud.kind === 'text') {
    sortie.push(echapperTexte(noeud.value));
    return;
  }
  if (noeud === exclure) return;
  rendreElement(noeud, rendus, inclusifs, exclure, sortie);
}

/** Ordre par points de code, que la norme prescrit — pas `localeCompare`. */
function comparer(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function echapperTexte(valeur: string): string {
  return valeur
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r/g, '&#xD;');
}

function echapperAttribut(valeur: string): string {
  return valeur
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;')
    .replace(/\t/g, '&#x9;')
    .replace(/\n/g, '&#xA;')
    .replace(/\r/g, '&#xD;');
}
