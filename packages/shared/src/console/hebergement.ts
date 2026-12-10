/**
 * Hébergement d'une entreprise : base partagée ou base dédiée (`HRP-136`).
 *
 * Le défi n'est pas l'isolation, c'est le **routage** : choisir la base selon
 * l'entreprise, sans que le code métier le sache. Ce fichier porte les deux
 * décisions qui se prennent sans base — quelle route prendre, et une base
 * est-elle à jour — en fonctions pures, pour qu'elles s'éprouvent sur un
 * tableau de cas (`HRP-061`).
 */

/**
 * Mode d'hébergement, tel que le registre de la base partagée le porte.
 *
 * `MIGRATING` est l'**interruption annoncée** de `CA-4` : pendant la copie,
 * l'entreprise n'est servie par aucune base — ni l'ancienne, dont on copie un
 * instantané, ni la nouvelle, qui n'est pas encore vérifiée.
 */
export const MODES_HEBERGEMENT = ['SHARED', 'MIGRATING', 'DEDICATED'] as const;
export type ModeHebergement = (typeof MODES_HEBERGEMENT)[number];

/**
 * Clé d'une base dédiée : un nom court, jamais une chaîne de connexion.
 *
 * La chaîne vit dans l'environnement (`DATABASE_URL__<CLE>`), comme celle de
 * la base partagée (`HRP-003`) : un registre en base qui porterait des mots de
 * passe serait un secret de plus à protéger, et lisible par la console.
 */
export const CLE_BASE_PATTERN = /^[a-z][a-z0-9_]{1,30}$/;

/** Variable d'environnement qui porte la chaîne de connexion d'une base dédiée. */
export function variableDeLaBase(cle: string): string {
  return `DATABASE_URL__${cle.toUpperCase()}`;
}

/**
 * Motifs d'un refus de routage (`CA-3`, `CA-8`). Un refus est un **503** qui
 * porte son motif : la requête échoue plutôt que d'atteindre une autre base.
 */
export const MOTIFS_ROUTAGE = {
  /** Bascule en cours : l'interruption annoncée de `CA-4`. */
  EN_MAINTENANCE: 'entreprise-en-maintenance',
  /** Base en retard de migration : servir casserait l'application (`CA-3`). */
  BASE_EN_RETARD: 'base-en-retard',
  /** Base déclarée au registre mais sans chaîne de connexion (`CA-8`). */
  BASE_NON_DECLAREE: 'base-non-declaree',
  /** Base injoignable à la dernière vérification (`CA-8`). */
  BASE_INJOIGNABLE: 'base-injoignable',
  /**
   * La requête a été épinglée sur une base, et l'entreprise ouverte vit dans
   * une autre (`CA-8`) : c'est exactement le cas où un repli lirait la mauvaise.
   */
  ROUTAGE_INCOHERENT: 'routage-incoherent',
} as const;
export type MotifRoutage = (typeof MOTIFS_ROUTAGE)[keyof typeof MOTIFS_ROUTAGE];

/**
 * État d'une base au regard des migrations (`CA-2`, `CA-3`).
 *
 * `EN_AVANCE` n'est pas un succès : une base qui porte une migration que le
 * code ne connaît pas a été migrée par une version plus récente, et ce
 * processus ne sait pas lire son schéma. Elle n'est pas servie non plus.
 */
export const ETATS_BASE = [
  'A_JOUR',
  'EN_RETARD',
  'EN_AVANCE',
  'INJOIGNABLE',
  'NON_DECLAREE',
] as const;
export type EtatBase = (typeof ETATS_BASE)[number];

/** États qui laissent servir une base. Une liste, pas « tout sauf » (`HRP-080`). */
export const ETATS_BASE_SERVIS: readonly EtatBase[] = ['A_JOUR'];

export interface ComparaisonMigrations {
  etat: 'A_JOUR' | 'EN_RETARD' | 'EN_AVANCE';
  /** Migrations attendues par le code et absentes de la base. */
  manquantes: string[];
  /** Migrations présentes en base et inconnues du code. */
  inconnues: string[];
}

/**
 * Compare les migrations attendues à celles appliquées sur une base.
 *
 * Par **noms**, et non par compte : deux bases de vingt migrations peuvent ne
 * pas porter les vingt mêmes. Une base qui manque une migration **et** en
 * porte une inconnue est en retard — la manquante suffit à casser une requête.
 */
export function comparerMigrations(
  attendues: readonly string[],
  appliquees: readonly string[],
): ComparaisonMigrations {
  const enBase = new Set(appliquees);
  const connues = new Set(attendues);
  const manquantes = attendues.filter((nom) => !enBase.has(nom)).sort();
  const inconnues = appliquees.filter((nom) => !connues.has(nom)).sort();

  return {
    etat: manquantes.length > 0 ? 'EN_RETARD' : inconnues.length > 0 ? 'EN_AVANCE' : 'A_JOUR',
    manquantes,
    inconnues,
  };
}

/** Une entreprise au registre, vue du routeur. */
export interface RouteEntreprise {
  mode: ModeHebergement;
  /** Nulle pour la base partagée. */
  cle: string | null;
}

/**
 * Décision de routage (`CA-1`, `CA-3`, `CA-8`).
 *
 * `null` désigne la base partagée. Une entreprise **absente du registre** est
 * partagée : une entreprise naît dans la base partagée (`HRP-020`) et ne la
 * quitte que par la bascule, qui la fait passer par `MIGRATING` — si bien
 * qu'aucune entreprise dédiée ne peut être inconnue d'un registre à jour.
 */
export type VerdictRoutage =
  { kind: 'base'; cle: string | null } | { kind: 'refus'; motif: MotifRoutage; cle: string | null };

export function verdictRoutage(entree: {
  /** Route de l'entreprise ouverte, s'il y en a une ; `undefined` sinon. */
  route: RouteEntreprise | undefined;
  /** Base épinglée par la requête ou la passe de tâche, s'il y en a une. */
  epinglee: { cle: string | null } | undefined;
  /** État de chaque base dédiée connue. */
  etatDe: (cle: string) => EtatBase;
}): VerdictRoutage {
  const { route, epinglee, etatDe } = entree;

  let cle: string | null;
  if (route) {
    if (route.mode === 'MIGRATING') {
      return { kind: 'refus', motif: MOTIFS_ROUTAGE.EN_MAINTENANCE, cle: route.cle };
    }
    cle = route.mode === 'DEDICATED' ? route.cle : null;
    // Une requête épinglée qui ouvre une entreprise d'une autre base n'est pas
    // « à corriger en route » : c'est l'erreur de routage elle-même.
    if (epinglee && epinglee.cle !== cle) {
      return { kind: 'refus', motif: MOTIFS_ROUTAGE.ROUTAGE_INCOHERENT, cle };
    }
  } else {
    cle = epinglee?.cle ?? null;
  }

  if (cle === null) return { kind: 'base', cle: null };

  const etat = etatDe(cle);
  if (ETATS_BASE_SERVIS.includes(etat)) return { kind: 'base', cle };

  const motif =
    etat === 'NON_DECLAREE'
      ? MOTIFS_ROUTAGE.BASE_NON_DECLAREE
      : etat === 'INJOIGNABLE'
        ? MOTIFS_ROUTAGE.BASE_INJOIGNABLE
        : MOTIFS_ROUTAGE.BASE_EN_RETARD;
  return { kind: 'refus', motif, cle };
}

// ---------------------------------------------------------------------------
// Console opérateur (`CA-2`, `CA-7`)
// ---------------------------------------------------------------------------

/** Hébergement d'une entreprise, tel que la console l'affiche (`CA-7`). */
export interface HebergementEntreprise {
  mode: ModeHebergement;
  /** Clé de la base dédiée ; nulle en base partagée. */
  base: string | null;
  /** Date du dernier changement de mode ; nulle tant qu'il n'y en a pas eu. */
  changeLe: string | null;
}

/** Une ligne du tableau de suivi des bases (`CA-2`). */
export interface SuiviBase {
  /** Nulle pour la base partagée. */
  cle: string | null;
  etat: EtatBase;
  /** Entreprises routées vers cette base, bascule en cours comprise. */
  entreprises: number;
  migrationsAttendues: number;
  migrationsAppliquees: number;
  /** Dernière migration appliquée ; nulle si la base est vide ou injoignable. */
  derniereMigration: string | null;
  manquantes: string[];
  inconnues: string[];
  verifieeLe: string;
}

export interface SuiviBases {
  /** Dernière migration connue du code : la version que chaque base doit porter. */
  versionAttendue: string | null;
  bases: SuiviBase[];
}
