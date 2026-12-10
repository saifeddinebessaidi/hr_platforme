import { z } from 'zod';
import { PROFONDEUR_ARBRE_MAX } from './arbre.schema';

/**
 * Export de l'organigramme en PDF ou en image (`HRP-128`, `EXI-ORG-06`).
 *
 * **Deux formats au serveur, trois à l'écran.** Le PDF est écrit par le
 * serveur, vectoriel et paginé ; l'image est un **SVG** que le serveur
 * compose et que le navigateur pixellise en PNG à 300 dpi. Aucune
 * bibliothèque de rendu n'est installable hors ligne côté API, et le
 * navigateur a, lui, les polices : c'est le seul endroit où rendre du texte
 * en pixels sans l'approximer. Le contenu, lui, ne quitte la plateforme
 * qu'une fois — par cette route, sous sa permission et avec sa trace
 * (`TST-027`) ; la pixellisation ne fait que changer d'encodage un fichier
 * déjà sorti.
 */
export const FORMATS_EXPORT_ORGANIGRAMME = ['PDF', 'SVG'] as const;
export type FormatExportOrganigramme = (typeof FORMATS_EXPORT_ORGANIGRAMME)[number];

/**
 * `PAGINEE` découpe en A4 ; `PAGE_UNIQUE` tient tout sur une page à la
 * hauteur de l'arbre — ce qu'on colle dans une présentation. Une image est
 * **toujours** une page unique.
 */
export const MISES_EN_PAGE_EXPORT = ['PAGINEE', 'PAGE_UNIQUE'] as const;
export type MiseEnPageExport = (typeof MISES_EN_PAGE_EXPORT)[number];

/**
 * `CA-3` — au-delà de cent personnes sur une page, les libellés ne se
 * lisent plus à l'impression. C'est un **avertissement**, pas un refus : une
 * affiche murale est un usage légitime, et l'écran propose de restreindre
 * plutôt que de l'interdire.
 */
export const SEUIL_DENSITE_PAGE_UNIQUE = 100;

/** Rangées par page A4 en mise en page paginée — une constante de la mise en page serveur. */
export const RANGEES_PAR_PAGE_EXPORT = 20;

/**
 * `CA-2` — le périmètre : **l'arbre complet** sans `racine`, **une branche**
 * avec, et une **profondeur maximale** qui se combine aux deux (« le comité
 * de direction » est l'arbre complet sur deux niveaux).
 *
 * `.strict()` : aucun sélecteur de population de plus. Un `?departementId=`
 * ignoré en silence laisserait croire qu'il a servi (`HRP-072`, `HRP-081`),
 * et la population vient de la **portée** de la permission (`CA-5`).
 */
export const exportOrganigrammeSchema = z
  .object({
    format: z.enum(FORMATS_EXPORT_ORGANIGRAMME),
    racine: z.uuid().optional(),
    profondeur: z.coerce.number().int().min(1).max(PROFONDEUR_ARBRE_MAX).optional(),
    miseEnPage: z.enum(MISES_EN_PAGE_EXPORT).default('PAGINEE'),
  })
  .strict();
export type ExportOrganigrammeQuery = z.infer<typeof exportOrganigrammeSchema>;

/** Ce que l'écran sait avant de télécharger : combien, sur combien de pages, et si c'est lisible. */
export interface ApercuExportOrganigramme {
  personnes: number;
  pages: number;
  pageUnique: boolean;
  /** `CA-3` — page unique au-delà du seuil. */
  densiteExcessive: boolean;
  seuil: number;
}

/** Une personne telle que l'export la lit — la projection minimale de l'arbre (`HRP-049`). */
export interface LigneExportOrganigramme {
  id: string;
  managerId: string | null;
  nom: string;
  poste: string;
  departement: string | null;
}

/** Une personne placée : son rang de lecture, sa profondeur et son parent **dans l'export**. */
export interface NoeudExportOrganigramme extends LigneExportOrganigramme {
  profondeur: number;
  /** Index du parent dans la liste rendue ; `null` pour une racine de l'export. */
  parent: number | null;
  /** Rattachée par une boucle de hiérarchie : rendue une fois, marquée (`HRP-050`, `CA-7`). */
  boucle: boolean;
}

export function estPageUnique(
  format: FormatExportOrganigramme,
  miseEnPage: MiseEnPageExport,
): boolean {
  return format === 'SVG' || miseEnPage === 'PAGE_UNIQUE';
}

/**
 * Le même calcul pour l'aperçu et pour le fichier : l'avertissement annoncé
 * est celui du fichier qu'on produira (`HRP-076`, une fonction pour deux usages).
 */
export function apercuExport(
  personnes: number,
  format: FormatExportOrganigramme,
  miseEnPage: MiseEnPageExport,
): ApercuExportOrganigramme {
  const pageUnique = estPageUnique(format, miseEnPage);
  return {
    personnes,
    pages: pageUnique ? 1 : Math.max(1, Math.ceil(personnes / RANGEES_PAR_PAGE_EXPORT)),
    pageUnique,
    densiteExcessive: pageUnique && personnes > SEUIL_DENSITE_PAGE_UNIQUE,
    seuil: SEUIL_DENSITE_PAGE_UNIQUE,
  };
}

/**
 * Ordonne la population en **ordre de lecture** — chaque personne suivie de
 * ses collaborateurs, frères par nom — et applique branche et profondeur.
 *
 * Fonction pure, sur la population **déjà portée** : `CA-5` et `CA-8` se
 * jouent dans la requête, pas ici. Ce qui se décide ici :
 *
 * - **est racine** celui dont le manager n'est pas dans la population
 *   regardée (`HRP-052`) — sous la portée d'un manager, son équipe a pour
 *   sommet des personnes dont le manager est hors du fichier, et l'arbre ne
 *   doit pas se vider pour autant ;
 * - une **boucle** n'a pas de racine : ses membres, que la descente n'a pas
 *   atteints, sont rendus à la fin, marqués, plutôt que de disparaître
 *   (`HRP-050`) — un export amputé en silence se lirait comme complet ;
 * - une **branche** dont la racine n'est pas dans la population rend `null` :
 *   la personne est hors périmètre, ou n'existe pas, et l'appelant répond 404.
 */
export function selectionnerExport(
  lignes: readonly LigneExportOrganigramme[],
  options: { racine?: string | undefined; profondeur?: number | undefined },
): NoeudExportOrganigramme[] | null {
  const parId = new Map(lignes.map((ligne) => [ligne.id, ligne]));
  if (options.racine !== undefined && !parId.has(options.racine)) return null;

  const enfants = new Map<string, LigneExportOrganigramme[]>();
  for (const ligne of lignes) {
    if (ligne.managerId === null || !parId.has(ligne.managerId)) continue;
    const fratrie = enfants.get(ligne.managerId) ?? [];
    fratrie.push(ligne);
    enfants.set(ligne.managerId, fratrie);
  }
  const parNom = (a: LigneExportOrganigramme, b: LigneExportOrganigramme): number =>
    a.nom.localeCompare(b.nom, 'fr') || a.id.localeCompare(b.id);
  for (const fratrie of enfants.values()) fratrie.sort(parNom);

  const limite = options.profondeur ?? Number.POSITIVE_INFINITY;
  const rendus: NoeudExportOrganigramme[] = [];
  const vus = new Set<string>();

  const descendre = (depart: LigneExportOrganigramme, boucle: boolean): void => {
    // Pile explicite : une chaîne de deux mille niveaux ne doit pas épuiser
    // la pile d'appels du serveur.
    const pile: { ligne: LigneExportOrganigramme; profondeur: number; parent: number | null }[] = [
      { ligne: depart, profondeur: 0, parent: null },
    ];
    while (pile.length > 0) {
      const { ligne, profondeur, parent } = pile.pop()!;
      if (vus.has(ligne.id)) continue;
      vus.add(ligne.id);
      const index = rendus.length;
      rendus.push({ ...ligne, profondeur, parent, boucle });
      if (profondeur + 1 >= limite) continue;
      const suite = enfants.get(ligne.id) ?? [];
      // À l'envers sur la pile, pour dépiler dans l'ordre alphabétique.
      for (let i = suite.length - 1; i >= 0; i -= 1) {
        pile.push({ ligne: suite[i]!, profondeur: profondeur + 1, parent: index });
      }
    }
  };

  if (options.racine !== undefined) {
    descendre(parId.get(options.racine)!, false);
    return rendus;
  }

  const racines = lignes
    .filter((ligne) => ligne.managerId === null || !parId.has(ligne.managerId))
    .sort(parNom);
  for (const racine of racines) descendre(racine, false);

  // Les membres d'une boucle sont ceux qu'aucune racine n'atteint **sans
  // limite de profondeur** — compter ceux que la profondeur a coupés les
  // aurait fait reparaître, marqués à tort, au bas du fichier.
  const atteints = new Set<string>();
  const aParcourir = racines.map((racine) => racine.id);
  while (aParcourir.length > 0) {
    const id = aParcourir.pop()!;
    if (atteints.has(id)) continue;
    atteints.add(id);
    for (const enfant of enfants.get(id) ?? []) aParcourir.push(enfant.id);
  }
  for (const ligne of [...lignes].sort(parNom)) {
    if (!atteints.has(ligne.id) && !vus.has(ligne.id)) descendre(ligne, true);
  }
  return rendus;
}
