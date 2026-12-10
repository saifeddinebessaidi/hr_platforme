import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Le mécanisme commun des filets de cadrage (HRP-085, HRP-116).
 *
 * Deux décisions de cadrage se vérifient par un filet — « seul le manager
 * direct évalue » (`HRP-085`) et « aucune donnée de candidat externe »
 * (`HRP-116`) —, et elles se vérifient de la **même façon** : des noms
 * déclarés, ramenés à des mots, passés au crible de motifs. Ce qui change
 * d'un filet à l'autre est la **liste des motifs** et celle des exemptions,
 * jamais la façon de lire un nom.
 *
 * Les recopier aurait fait deux normalisations, dont l'une aurait fini par
 * ne plus couper les mots au même endroit — et c'est le filet le plus laxiste
 * qu'on aurait cru lire (`HRP-095`, `HRP-101`, même refus du doublon).
 *
 * **Le filet regarde des noms déclarés, jamais de la prose** : scanner les
 * commentaires aurait fait échouer la suite sur les phrases qui **expliquent**
 * la décision — à commencer par celle-ci —, et la seule correction possible
 * aurait été d'effacer l'explication.
 */

export interface MotifInterdit {
  code: string;
  /** Ce que le message d'échec nomme. */
  libelle: string;
  expression: RegExp;
}

/** Un nom laissé passer nommément, avec la raison qui l'y autorise. */
export interface Exemption {
  nom: string;
  raison: string;
}

/**
 * Les deux formes d'un nom, prêtes à être confrontées à un motif.
 *
 * `selfReview`, `self_review` et `/performance/self-review` donnent tous
 * ` self review `. La **forme collée** est rendue en plus, pour attraper
 * `selfreview` : écrire une variante par graphie aurait garanti l'oubli de
 * la sixième. La frontière lettre ↔ chiffre en est une aussi — sans elle,
 * `feedback360` passerait sous le nez du motif « 360 ».
 */
export function formesDuNom(nom: string): readonly string[] {
  const mots = ` ${nom
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase()} `;
  return [mots, ` ${mots.replace(/ /g, '')} `];
}

/** Les motifs qu'un nom porte, exemptions déduites. */
export function motifsPortes(
  nom: string,
  motifs: readonly MotifInterdit[],
  exemptes: ReadonlySet<string>,
): MotifInterdit[] {
  if (exemptes.has(nom)) return [];
  const formes = formesDuNom(nom);
  return motifs.filter((motif) => formes.some((forme) => motif.expression.test(forme)));
}

/**
 * Les noms fautifs d'un lot, avec le motif qu'ils portent.
 *
 * Un échec doit **se lire** : Jest n'attache pas de message à une assertion
 * (`HRP-074`), et un tableau de noms nus laisserait chercher lequel des
 * motifs est en cause.
 */
export function fautifs(
  noms: readonly string[],
  porte: (nom: string) => readonly MotifInterdit[],
): string[] {
  return noms
    .map((nom) => ({ nom, motifs: porte(nom) }))
    .filter((ligne) => ligne.motifs.length > 0)
    .map((ligne) => `${ligne.nom} → ${ligne.motifs.map((motif) => motif.libelle).join(', ')}`);
}

/**
 * Les noms **déclarés** du schéma Prisma : modèles, champs, valeurs
 * d'énumération, et les noms de tables et de colonnes posés par `@map`.
 *
 * Les commentaires `///` et `//` sont retirés d'abord : ce sont eux qui
 * portent les décisions, pas les noms.
 */
export function nomsDeclaresPrisma(source: string): string[] {
  const sansCommentaires = source.replace(/^[ \t]*\/\/.*$/gm, '');
  const noms = new Set<string>();

  for (const trouvaille of sansCommentaires.matchAll(/@@?map\("([^"]+)"\)/g)) {
    noms.add(trouvaille[1] ?? '');
  }
  for (const trouvaille of sansCommentaires.matchAll(/^\s*(?:model|enum|view|type)\s+(\w+)/gm)) {
    noms.add(trouvaille[1] ?? '');
  }
  // Champs d'un modèle et valeurs d'une énumération : un identifiant indenté.
  // Les attributs (`@@unique`, `@@index`) commencent par `@` et n'entrent pas.
  for (const trouvaille of sansCommentaires.matchAll(/^[ \t]+(\w+)/gm)) {
    noms.add(trouvaille[1] ?? '');
  }

  noms.delete('');
  return [...noms];
}

/** Les segments d'URL du routeur web : un dossier sous `app/` est une route. */
export function segmentsDeRoutesWeb(racine: string): string[] {
  const segments: string[] = [];

  const descendre = (dossier: string): void => {
    for (const entree of readdirSync(dossier, { withFileTypes: true })) {
      if (!entree.isDirectory()) continue;
      segments.push(entree.name);
      descendre(join(dossier, entree.name));
    }
  };

  descendre(racine);
  return segments;
}

export function lireSource(chemin: string): string {
  return readFileSync(chemin, 'utf8');
}
