/**
 * Décompte d'une absence (HRP-059, `RG-CON-03`).
 *
 * Le calcul paraît simple et ne l'est pas : il dépend du **site** (calendrier
 * de jours fériés), du **rythme de travail** de la personne, du **mode de
 * décompte** du type de congé et des **demi-journées**. C'est pourquoi il vit
 * ici, en fonction pure, et nulle part ailleurs : la demande (`HRP-061`), sa
 * validation, le solde (`HRP-058`) et le calendrier d'équipe (`HRP-064`)
 * poseront tous la même question, et deux réponses différentes à la même
 * question seraient un bug que personne ne verrait avant la paie.
 *
 * Quatre décisions tiennent le reste.
 *
 *  • **Une date civile n'est pas un instant.** Tout le calcul se fait sur des
 *    chaînes `AAAA-MM-JJ` et en UTC, jamais sur l'horloge du serveur. Le
 *    fuseau du site (`site.time_zone`) sert à savoir quel jour il est
 *    *aujourd'hui* — question que ce module ne pose jamais : on lui donne un
 *    début et une fin. Passer par l'heure locale décalerait le décompte d'un
 *    jour selon la machine qui l'exécute.
 *  • **Le rythme et la demande sont deux masques de demi-journées**, et le
 *    décompte est leur intersection. Dit autrement : « combien de
 *    demi-journées cette personne aurait-elle travaillées si elle n'avait pas
 *    posé ce congé ». Une soustraction de totaux aurait buté sur le mi-temps
 *    du matin dont on pose l'après-midi.
 *  • **Le mode `CALENDAIRE` ne consulte ni rythme ni jours fériés** (`CA-4`).
 *    Ce n'est pas une exception greffée sur le calcul ouvré : c'est l'autre
 *    branche, et elle est aussi courte que la règle.
 *  • **Le détail jour par jour sort avec le total.** L'écran doit pouvoir
 *    dire *pourquoi* une semaine vaut quatre jours ; un total nu obligerait
 *    l'interface à refaire le calcul pour l'expliquer, et c'est exactement la
 *    seconde implémentation que ce fichier existe pour éviter.
 */

import { z } from 'zod';
import { dateCivileSchema } from '../employes/employe.schema';
import { DEMI_JOURNEES_PAR_JOUR, JOURS_SEMAINE, type RythmeTravail } from '../employes/rythme';
import { idStructureSchema } from '../organisation/structure.schema';
import type { ModeDecompte } from './politique.schema';

// ---------------------------------------------------------------------------
// Demi-journées
// ---------------------------------------------------------------------------

export const DEMI_JOURNEES = ['MATIN', 'APRES_MIDI'] as const;

export type DemiJournee = (typeof DEMI_JOURNEES)[number];

export const demiJourneeSchema = z.enum(DEMI_JOURNEES);

/** Masques de demi-journées. Le décompte est une intersection de masques. */
const MATIN = 0b01;
const APRES_MIDI = 0b10;
const JOURNEE = MATIN | APRES_MIDI;

/** Les demi-journées travaillées d'un jour de rythme. `1` vaut le matin. */
function masqueDuRythme(demiJournees: number): number {
  if (demiJournees >= DEMI_JOURNEES_PAR_JOUR) return JOURNEE;
  return demiJournees === 1 ? MATIN : 0;
}

function compterLesBits(masque: number): number {
  return (masque & MATIN ? 1 : 0) + (masque & APRES_MIDI ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

/**
 * Durée maximale d'une absence, en jours civils.
 *
 * Une borne et non une liberté : le calcul parcourt la période jour par jour,
 * et une demande de 1900 à 2100 ferait soixante-dix mille tours de boucle sur
 * une requête que personne n'a besoin de poser. Un congé sabbatique d'un an
 * tient largement dessous.
 */
export const DUREE_ABSENCE_MAX_JOURS = 400;

/** Un jour férié du calendrier du site, tel qu'il est stocké (`HRP-056`). */
export interface JourFerie {
  date: string;
  libelle: string;
}

/** Les bornes d'une absence, demi-journées comprises. */
export interface PeriodeAbsence {
  debut: string;
  fin: string;
  /** Première demi-journée posée. Par défaut le matin du premier jour. */
  debutDemiJournee: DemiJournee;
  /** Dernière demi-journée posée. Par défaut l'après-midi du dernier jour. */
  finDemiJournee: DemiJournee;
}

/**
 * Tout ce dont le décompte a besoin, et rien d'autre.
 *
 * Un objet plutôt que les cinq paramètres positionnels de la spécification :
 * `(employe, type, debut, fin, demiJournees)` se serait appelé un jour avec
 * le début et la fin inversés, et rien ne l'aurait dit. Le contenu est le
 * même — l'employé y entre par son rythme, le type par son mode.
 */
export interface EntreeDecompte extends PeriodeAbsence {
  /** Mode de décompte du type de congé (`HRP-056`). */
  modeDecompte: ModeDecompte;
  /** Rythme de travail de l'employé. */
  rythme: RythmeTravail;
  /** Jours fériés du calendrier du site couvrant la période. */
  joursFeries: readonly JourFerie[];
}

/**
 * Bornes d'une absence, validées.
 *
 * Deux refus que le calcul ne saurait pas rendre : une fin avant le début, et
 * une demande d'un seul jour qui commencerait l'après-midi pour finir le
 * matin. Les deux donneraient zéro, et zéro ressemble à un résultat.
 */
const FORME_PERIODE = {
  debut: dateCivileSchema,
  fin: dateCivileSchema,
  debutDemiJournee: demiJourneeSchema.default('MATIN'),
  finDemiJournee: demiJourneeSchema.default('APRES_MIDI'),
};

/**
 * Le contrôle est une **fonction nommée**, partagée par les deux schémas qui
 * portent une période : la recopier dans le second l'aurait vue diverger du
 * premier à la première correction.
 */
function verifierLaPeriode(valeur: PeriodeAbsence, contexte: z.RefinementCtx): void {
  if (valeur.fin < valeur.debut) {
    contexte.addIssue({
      code: 'custom',
      path: ['fin'],
      message: 'La fin ne peut pas précéder le début.',
    });
    return;
  }

  if (nombreDeJours(valeur.debut, valeur.fin) > DUREE_ABSENCE_MAX_JOURS) {
    contexte.addIssue({
      code: 'custom',
      path: ['fin'],
      message: `Une absence ne peut pas dépasser ${DUREE_ABSENCE_MAX_JOURS} jours.`,
    });
  }

  if (
    valeur.debut === valeur.fin &&
    valeur.debutDemiJournee === 'APRES_MIDI' &&
    valeur.finDemiJournee === 'MATIN'
  ) {
    contexte.addIssue({
      code: 'custom',
      path: ['finDemiJournee'],
      message: 'Une absence du même jour ne peut pas finir avant de commencer.',
    });
  }
}

export const periodeAbsenceSchema = z.object(FORME_PERIODE).superRefine(verifierLaPeriode);

/** Paramètres de l'aperçu de décompte, côté API. */
export const decompteQuerySchema = z
  .object({ typeCongeId: idStructureSchema, ...FORME_PERIODE })
  .superRefine(verifierLaPeriode);

export type DecompteQuery = z.infer<typeof decompteQuerySchema>;

// ---------------------------------------------------------------------------
// Sortie
// ---------------------------------------------------------------------------

/**
 * Pourquoi un jour compte, ou ne compte pas.
 *
 * `REPOS` l'emporte sur `FERIE` : un jour férié qui tombe sur un jour jamais
 * travaillé n'est pas un jour férié perdu, et l'annoncer comme tel ferait
 * croire à l'employé qu'il a droit à un rattrapage.
 */
export const MOTIFS_JOUR = ['TRAVAILLE', 'CALENDAIRE', 'REPOS', 'FERIE'] as const;

export type MotifJour = (typeof MOTIFS_JOUR)[number];

export interface JourDecompte {
  date: string;
  /** Demi-journées retenues ce jour-là : 0, 1 ou 2. */
  demiJournees: number;
  motif: MotifJour;
  /** Libellé du jour férié, lorsque c'est lui qui décide. */
  ferie?: string;
}

/** Part d'une absence imputable à une année civile (`CA-7`). */
export interface PortionExercice {
  annee: number;
  demiJournees: number;
}

export interface Decompte {
  /** Total retenu, en demi-journées. L'unité du solde (`HRP-058`). */
  demiJournees: number;
  /**
   * Répartition par année civile (`CA-7`).
   *
   * Toutes les années traversées y figurent, **même à zéro** : une demande du
   * 28 décembre au 2 janvier dont la part de janvier ne compte aucun jour
   * ouvré reste une demande à cheval, et l'exercice qui ne reçoit rien est
   * une information, pas une ligne à taire.
   */
  parExercice: readonly PortionExercice[];
  /** Le détail, dans l'ordre. C'est lui qui explique le total. */
  jours: readonly JourDecompte[];
}

// ---------------------------------------------------------------------------
// Dates civiles
// ---------------------------------------------------------------------------

/**
 * Une date civile en millisecondes UTC.
 *
 * Même convention que `calculerEcheance` (`HRP-055`) : une date est un jour,
 * pas un instant, et passer par l'heure locale la ferait basculer d'un jour
 * selon le fuseau de la machine.
 */
function versUtc(date: string): number {
  const [annee, mois, jour] = date.split('-').map(Number);
  return Date.UTC(annee ?? 0, (mois ?? 1) - 1, jour ?? 1);
}

const MS_PAR_JOUR = 24 * 60 * 60 * 1000;

/** Nombre de jours civils d'une période, bornes comprises. */
export function nombreDeJours(debut: string, fin: string): number {
  return (versUtc(fin) - versUtc(debut)) / MS_PAR_JOUR + 1;
}

// ---------------------------------------------------------------------------
// Le décompte
// ---------------------------------------------------------------------------

/**
 * Combien de demi-journées une absence consomme (`RG-CON-03`).
 *
 * Point d'entrée **unique** du module : aucun autre endroit ne compte des
 * jours de congé. Le jour où une convention collective demandera autre chose,
 * c'est ici que ça se passera, et nulle part ailleurs.
 */
export function calculerJoursDecomptes(entree: EntreeDecompte): Decompte {
  const feries = new Map(entree.joursFeries.map((jour) => [jour.date, jour.libelle]));
  const calendaire = entree.modeDecompte === 'CALENDAIRE';

  const jours: JourDecompte[] = [];
  const parAnnee = new Map<number, number>();

  const debut = versUtc(entree.debut);
  const fin = versUtc(entree.fin);

  for (let instant = debut; instant <= fin; instant += MS_PAR_JOUR) {
    const date = new Date(instant).toISOString().slice(0, 10);

    // Le masque de la **demande** : pleine journée, sauf aux deux bouts.
    let demande = JOURNEE;
    if (instant === debut && entree.debutDemiJournee === 'APRES_MIDI') demande &= APRES_MIDI;
    if (instant === fin && entree.finDemiJournee === 'MATIN') demande &= MATIN;

    const jour = jourDecompte(date, demande, calendaire, entree.rythme, feries);
    jours.push(jour);

    const annee = Number(date.slice(0, 4));
    parAnnee.set(annee, (parAnnee.get(annee) ?? 0) + jour.demiJournees);
  }

  return {
    demiJournees: jours.reduce((total, jour) => total + jour.demiJournees, 0),
    parExercice: [...parAnnee.entries()]
      .map(([annee, demiJournees]) => ({ annee, demiJournees }))
      .sort((gauche, droite) => gauche.annee - droite.annee),
    jours,
  };
}

function jourDecompte(
  date: string,
  demande: number,
  calendaire: boolean,
  rythme: RythmeTravail,
  feries: ReadonlyMap<string, string>,
): JourDecompte {
  // `CA-4` — en jours calendaires, ni le rythme ni le calendrier n'entrent en
  // ligne de compte. Ce n'est pas une exception : c'est l'autre règle.
  if (calendaire) {
    return { date, demiJournees: compterLesBits(demande), motif: 'CALENDAIRE' };
  }

  // Index ISO : `getUTCDay()` rend 0 pour dimanche, le rythme commence lundi.
  const index = (new Date(versUtc(date)).getUTCDay() + 6) % JOURS_SEMAINE;
  const travaille = masqueDuRythme(rythme[index] ?? 0);

  if (travaille === 0) return { date, demiJournees: 0, motif: 'REPOS' };

  const ferie = feries.get(date);
  if (ferie !== undefined) return { date, demiJournees: 0, motif: 'FERIE', ferie };

  return { date, demiJournees: compterLesBits(demande & travaille), motif: 'TRAVAILLE' };
}
