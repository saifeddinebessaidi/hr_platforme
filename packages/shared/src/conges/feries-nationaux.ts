/**
 * Jours fériés nationaux, calculés hors ligne (HRP-057, CA-3).
 *
 * **Aucun service extérieur** : la plateforme se construit sans appel réseau,
 * et une API de jours fériés serait de toute façon une dépendance de plus
 * pour une donnée qui change une fois par décennie. Le catalogue est une
 * fonction pure, éprouvable année par année.
 *
 * **Ce que le catalogue ne sait pas, il ne l'invente pas.** Les fêtes du
 * calendrier lunaire — Aïd el-Fitr, Aïd el-Adha, Mouled, nouvel an hégirien —
 * dépendent d'une observation et non d'un algorithme : elles ne sont pas
 * générées, et l'écran le dit (`joursNonGeneres`). Les proposer à une date
 * calculée serait pire que de ne rien proposer : personne ne relit une liste
 * qui a l'air complète. Les fêtes mobiles **chrétiennes**, elles, se
 * calculent exactement depuis Pâques, et sont générées.
 *
 * Les jours importés sont des **lignes ordinaires** : modifiables et
 * supprimables une à une (`CA-3`). Le catalogue amorce la saisie, il ne la
 * gouverne pas.
 */

import type { JourFerieInput } from './politique.schema';

/** Pays pour lesquels un calendrier national est proposé. */
export const PAYS_AVEC_CALENDRIER = ['TN', 'FR'] as const;

export type PaysAvecCalendrier = (typeof PAYS_AVEC_CALENDRIER)[number];

export function aUnCalendrierNational(pays: string): pays is PaysAvecCalendrier {
  return (PAYS_AVEC_CALENDRIER as readonly string[]).includes(pays.toUpperCase());
}

/** Ce qu'une importation propose, et ce qu'elle reconnaît ne pas savoir. */
export interface CalendrierNational {
  jours: JourFerieInput[];
  /**
   * Clés de traduction des fêtes que le catalogue ne calcule pas, à saisir à
   * la main. Des **clés** et non des phrases : le contrat ne transporte pas
   * de texte, comme les notifications (`HRP-028`).
   */
  joursNonGeneres: string[];
}

interface JourFixe {
  mois: number;
  jour: number;
  libelle: string;
}

/** Fêtes civiles tunisiennes, toutes à date fixe. */
const TN_FIXES: readonly JourFixe[] = [
  { mois: 1, jour: 1, libelle: "Jour de l'An" },
  { mois: 1, jour: 14, libelle: 'Fête de la Révolution et de la Jeunesse' },
  { mois: 3, jour: 20, libelle: "Fête de l'Indépendance" },
  { mois: 4, jour: 9, libelle: 'Jour des Martyrs' },
  { mois: 5, jour: 1, libelle: 'Fête du Travail' },
  { mois: 7, jour: 25, libelle: 'Fête de la République' },
  { mois: 8, jour: 13, libelle: 'Fête de la Femme' },
  { mois: 10, jour: 15, libelle: "Fête de l'Évacuation" },
];

const FR_FIXES: readonly JourFixe[] = [
  { mois: 1, jour: 1, libelle: "Jour de l'An" },
  { mois: 5, jour: 1, libelle: 'Fête du Travail' },
  { mois: 5, jour: 8, libelle: 'Victoire 1945' },
  { mois: 7, jour: 14, libelle: 'Fête nationale' },
  { mois: 8, jour: 15, libelle: 'Assomption' },
  { mois: 11, jour: 1, libelle: 'Toussaint' },
  { mois: 11, jour: 11, libelle: 'Armistice 1918' },
  { mois: 12, jour: 25, libelle: 'Noël' },
];

/** Fêtes lunaires, laissées à la saisie manuelle. */
const TN_NON_GENERES = [
  'conges.feries.aidElFitr',
  'conges.feries.aidElAdha',
  'conges.feries.nouvelAnHegirien',
  'conges.feries.mouled',
];

/**
 * Le dimanche de Pâques, algorithme de Meeus/Jones/Butcher (grégorien).
 *
 * Exact et sans table : les fêtes mobiles françaises s'en déduisent toutes
 * par un décalage de jours, et une table recopiée se périmerait à la première
 * année non prévue.
 */
export function dimancheDePaques(annee: number): string {
  const a = annee % 19;
  const b = Math.floor(annee / 100);
  const c = annee % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mois = Math.floor((h + l - 7 * m + 114) / 31);
  const jour = ((h + l - 7 * m + 114) % 31) + 1;

  return jourIso(Date.UTC(annee, mois - 1, jour));
}

/**
 * Les jours fériés d'un pays pour une année.
 *
 * Triés par date : une liste importée se relit, et l'ordre d'un catalogue
 * interne n'a aucune raison d'être celui du calendrier.
 */
export function joursFeriesNationaux(pays: string, annee: number): CalendrierNational {
  const code = pays.toUpperCase();

  if (code === 'TN') {
    return {
      jours: trier(TN_FIXES.map((fixe) => jourDe(fixe, annee))),
      joursNonGeneres: [...TN_NON_GENERES],
    };
  }

  if (code === 'FR') {
    const paques = dimancheDePaques(annee);
    const mobiles: JourFerieInput[] = [
      { date: decaler(paques, 1), libelle: 'Lundi de Pâques', chome: true },
      { date: decaler(paques, 39), libelle: 'Ascension', chome: true },
      { date: decaler(paques, 50), libelle: 'Lundi de Pentecôte', chome: true },
    ];
    return {
      jours: trier([...FR_FIXES.map((fixe) => jourDe(fixe, annee)), ...mobiles]),
      joursNonGeneres: [],
    };
  }

  return { jours: [], joursNonGeneres: [] };
}

function jourDe(fixe: JourFixe, annee: number): JourFerieInput {
  return {
    date: jourIso(Date.UTC(annee, fixe.mois - 1, fixe.jour)),
    libelle: fixe.libelle,
    chome: true,
  };
}

function trier(jours: JourFerieInput[]): JourFerieInput[] {
  return [...jours].sort((gauche, droite) => gauche.date.localeCompare(droite.date));
}

function decaler(date: string, jours: number): string {
  const [annee, mois, jour] = date.split('-').map(Number);
  return jourIso(Date.UTC(annee ?? 0, (mois ?? 1) - 1, (jour ?? 1) + jours));
}

function jourIso(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10);
}
