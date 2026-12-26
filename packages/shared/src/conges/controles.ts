/**
 * Contrôles à la demande de congé (HRP-061, `EXI-CON-03`).
 *
 * Quatre contrôles sont exigés — solde suffisant, absence de chevauchement,
 * préavis respecté, pièce justificative si requise — auxquels s'ajoutent le
 * statut de l'employé (`CA-7`) et la période passée (`CA-6`). Tout ce qui
 * peut se décider **sans la base** se décide ici, en fonctions pures : une
 * règle éprouvée sur un tableau de cas vaut mieux que la même règle éprouvée
 * à travers trois couches et une transaction.
 *
 * Trois décisions tiennent le reste.
 *
 *  • **Un code de refus par règle** (`CA-*` de la spécification). « Demande
 *    refusée » obligerait l'employé à deviner, et l'écran à traduire un
 *    message technique. Chaque refus porte en outre ses **paramètres** — le
 *    disponible, les dates en conflit, le nombre de jours de préavis — parce
 *    qu'un refus qui ne dit pas de combien on s'écarte ne se corrige pas.
 *  • **L'ordre des contrôles est déclaré, pas émergent.** Il va du plus
 *    structurel au plus coûteux : statut, type, dates, période passée,
 *    préavis, chevauchement, solde, justificatif. Les deux derniers exigent
 *    la base et un verrou ; les premiers se tranchent sur ce qu'on a déjà en
 *    main, et refuser tôt évite d'ouvrir une transaction pour rien.
 *  • **Le premier refus arrête tout.** Égrener six refus à la fois ferait
 *    une liste que personne ne lit, et la plupart découleraient du premier.
 *
 * Hors de ce fichier : la lecture du solde et des demandes existantes, qui
 * demandent la base et le verrou (`HRP-058`, `HRP-060`).
 */

import { decalerDeJours } from '../calculs/dates';

/** Codes de refus, portés par `details[].rule`. Un par règle violée. */
export const REFUS_CONTROLE = {
  /** Autorisation : titre, motif, heure et durée sont exigés. */
  AUTORISATION_INCOMPLETE: 'controle-autorisation-incomplete',
  /** Autorisation : une seule journée, et la fin avant minuit. */
  AUTORISATION_HORS_JOUR: 'controle-autorisation-hors-jour',
  /** Autorisation : la durée n'est pas un multiple du créneau. */
  CRENEAU_NON_RESPECTE: 'controle-creneau',
  /** Autorisation : le total du jour dépasse le plafond. */
  PLAFOND_JOURNALIER: 'controle-plafond-journalier',
  /** Autorisation : le jour demandé n'est pas travaillé. */
  JOUR_NON_TRAVAILLE: 'controle-jour-non-travaille',
  /** Maladie : le total de l'année dépasse le plafond. */
  PLAFOND_ANNUEL: 'controle-plafond-annuel',
  /** `CA-7` — l'employé n'est ni actif ni en préavis. */
  EMPLOYE_INELIGIBLE: 'controle-employe-ineligible',
  /** `CA-6` — la période est passée et la politique ne régularise pas. */
  PERIODE_PASSEE: 'controle-periode-passee',
  /** `CA-3` — le préavis n'est pas respecté. */
  PREAVIS_NON_RESPECTE: 'controle-preavis',
  /** `CA-3` — une dérogation est invoquée là où la politique l'interdit. */
  DEROGATION_INTERDITE: 'controle-derogation-interdite',
  /** `CA-2`, `RG-CON-01` — une autre demande couvre déjà ces jours. */
  CHEVAUCHEMENT: 'controle-chevauchement',
  /** `CA-4` — le type exige une pièce et aucune n'est jointe. */
  JUSTIFICATIF_REQUIS: 'controle-justificatif-requis',
} as const;

export type CodeRefusControle = (typeof REFUS_CONTROLE)[keyof typeof REFUS_CONTROLE];

/** Un refus, avec de quoi le corriger. */
export interface RefusControle {
  code: CodeRefusControle;
  /** Le champ que l'écran doit désigner. */
  champ: string;
  /** De quoi formuler la phrase : dates en conflit, jours manquants… */
  params?: Record<string, string | number | boolean>;
}

/**
 * Statuts d'employé qui peuvent poser un congé (`CA-7`).
 *
 * Ni `PRE_ONBOARDING` — on ne pose pas de congé sur un contrat qui n'a pas
 * commencé — ni `LEFT`. `NOTICE` reste ouvert : un préavis se solde souvent
 * en congés, et le fermer obligerait les RH à le faire à la main.
 */
export const STATUTS_DEMANDEURS: readonly string[] = ['ACTIVE', 'NOTICE'];

/** Une période d'absence, réduite à ce que les contrôles en lisent. */
export interface Intervalle {
  debut: string;
  fin: string;
  /** Autorisation : début et durée. Absents pour une absence en jours. */
  heureDebutMinutes?: number | null | undefined;
  dureeMinutes?: number | null | undefined;
}

/** Une demande déjà posée, telle que le contrôle de chevauchement la voit. */
export interface DemandeExistante extends Intervalle {
  id: string;
  statut: string;
}

/** La politique du type, telle que les contrôles la lisent. */
export interface PolitiqueControle {
  preavisJours: number;
  derogationPreavisAutorisee: boolean;
  regularisationAutorisee: boolean;
  justificatifRequis: boolean;
}

// ---------------------------------------------------------------------------
// Contrôles unitaires
// ---------------------------------------------------------------------------

/**
 * Deux périodes se chevauchent-elles (`RG-CON-01`) ?
 *
 * Bornes **comprises** : deux demandes qui se touchent sur un seul jour se
 * chevauchent, et c'est le cas limite que `CA-2` vise — un jour compté deux
 * fois est un jour de trop, qu'il soit au milieu ou au bord.
 *
 * La comparaison porte sur des chaînes `AAAA-MM-JJ`, dont l'ordre
 * lexicographique est l'ordre chronologique : pas de `Date`, donc pas de
 * fuseau à se tromper.
 */
export function seChevauchent(gauche: Intervalle, droite: Intervalle): boolean {
  if (gauche.debut > droite.fin || droite.debut > gauche.fin) return false;

  // Deux autorisations du même jour cohabitent si leurs heures ne se touchent
  // pas. Une autorisation posée sur un jour d'absence, elle, chevauche.
  const [a, b] = [gauche, droite];
  if (
    a.heureDebutMinutes == null ||
    a.dureeMinutes == null ||
    b.heureDebutMinutes == null ||
    b.dureeMinutes == null
  ) {
    return true;
  }
  return (
    a.heureDebutMinutes < b.heureDebutMinutes + b.dureeMinutes &&
    b.heureDebutMinutes < a.heureDebutMinutes + a.dureeMinutes
  );
}

/**
 * Le préavis est-il respecté (`CA-3`) ?
 *
 * En **jours civils** et bornes comprises : « quinze jours de préavis »
 * signifie que la demande posée le 1er vaut pour le 16, pas pour le 15. La
 * comparaison se fait sur la date seuil plutôt que sur une différence de
 * jours — une soustraction de dates passerait par `Date` et son fuseau.
 */
export function preavisRespecte(debut: string, aujourdhui: string, preavisJours: number): boolean {
  if (preavisJours <= 0) return true;
  return debut >= decalerDeJours(aujourdhui, preavisJours);
}

/**
 * Une date civile décalée de `jours`, en UTC.
 *
 * **Réexportée, plus définie ici** (`HRP-112`) : le décalage a rejoint
 * `calculs/dates.ts` quand la mobilité interne en a eu besoin, plutôt que
 * d'être recopié ou d'obliger le domaine des postes à dépendre de celui des
 * absences (`HRP-095`, même déménagement pour `arrondirDivision`). Le nom
 * reste atteignable ici : c'est de ce module que les congés l'importent
 * depuis `HRP-061`.
 */
export { decalerDeJours } from '../calculs/dates';

// ---------------------------------------------------------------------------
// L'enchaînement
// ---------------------------------------------------------------------------

/** Tout ce que les contrôles lisent. Rien d'autre n'entre. */
export interface EntreeControles {
  periode: Intervalle;
  aujourdhui: string;
  /** Statut du dossier demandeur. */
  statutEmploye: string;
  politique: PolitiqueControle;
  /** Demandes **actives** du même employé (`EN_ATTENTE` ou `VALIDEE`). */
  demandesExistantes: readonly DemandeExistante[];
  /** Motif de dérogation au préavis, lorsqu'il en est invoqué un. */
  motifDerogation?: string | null;
  /** Une pièce justificative est-elle jointe ? */
  justificatifJoint: boolean;
  /** Présent pour un type de nature `AUTORISATION`, et pour lui seul. */
  autorisation?: ControleAutorisation | undefined;
  /** Présent quand le type porte un plafond annuel. */
  plafondAnnuel?: ControlePlafondAnnuel | undefined;
}

export interface ControleAutorisation {
  creneauMinutes: number;
  plafondJournalierMinutes: number;
  titre: string | null;
  motif: string | null;
  /** Le jour demandé est-il travaillé, au rythme et au calendrier de l'employé ? */
  jourTravaille: boolean;
  /** Minutes déjà demandées ce jour-là sur ce type, demandes actives seules. */
  minutesDejaPosees: number;
}

export interface ControlePlafondAnnuel {
  annee: number;
  plafondDemiJournees: number;
  /** Déjà posé sur ce type cette année, demandes actives seules. */
  dejaPoseDemiJournees: number;
  /** Ce que la demande ajoute à **cette** année. */
  demandeDemiJournees: number;
}

function refusDAutorisation(entree: EntreeControles): RefusControle[] {
  const regle = entree.autorisation;
  if (!regle) return [];

  const { debut, fin, heureDebutMinutes, dureeMinutes } = entree.periode;
  if (heureDebutMinutes == null || dureeMinutes == null) {
    return [
      {
        code: REFUS_CONTROLE.AUTORISATION_INCOMPLETE,
        champ: heureDebutMinutes == null ? 'heureDebutMinutes' : 'dureeMinutes',
      },
    ];
  }

  const refus: RefusControle[] = [];
  // Un texte manquant n'empêche pas de juger la durée : l'aperçu dit tout.
  if (!regle.titre || !regle.motif) {
    refus.push({
      code: REFUS_CONTROLE.AUTORISATION_INCOMPLETE,
      champ: regle.titre ? 'motif' : 'titre',
    });
  }
  if (debut !== fin || heureDebutMinutes + dureeMinutes > 1440) {
    refus.push({ code: REFUS_CONTROLE.AUTORISATION_HORS_JOUR, champ: 'dureeMinutes' });
  }
  if (dureeMinutes % regle.creneauMinutes !== 0) {
    refus.push({
      code: REFUS_CONTROLE.CRENEAU_NON_RESPECTE,
      champ: 'dureeMinutes',
      params: { creneauMinutes: regle.creneauMinutes },
    });
  }
  if (regle.minutesDejaPosees + dureeMinutes > regle.plafondJournalierMinutes) {
    refus.push({
      code: REFUS_CONTROLE.PLAFOND_JOURNALIER,
      champ: 'dureeMinutes',
      params: {
        plafondMinutes: regle.plafondJournalierMinutes,
        dejaPoseMinutes: regle.minutesDejaPosees,
      },
    });
  }
  if (!regle.jourTravaille) {
    refus.push({ code: REFUS_CONTROLE.JOUR_NON_TRAVAILLE, champ: 'debut' });
  }
  return refus;
}

function refusDePlafondAnnuel(entree: EntreeControles): RefusControle[] {
  const regle = entree.plafondAnnuel;
  if (!regle) return [];
  if (regle.dejaPoseDemiJournees + regle.demandeDemiJournees <= regle.plafondDemiJournees) {
    return [];
  }
  return [
    {
      code: REFUS_CONTROLE.PLAFOND_ANNUEL,
      champ: 'debut',
      params: {
        annee: String(regle.annee),
        plafondDemiJournees: regle.plafondDemiJournees,
        dejaPoseDemiJournees: regle.dejaPoseDemiJournees,
      },
    },
  ];
}

/**
 * Tous les refus que l'on peut prononcer sans toucher au solde.
 *
 * Rend une **liste** et non le premier refus : l'aperçu de `LEA-REQ-001` les
 * montre tous pour que l'employé corrige en une fois, tandis que l'envoi
 * s'arrête au premier — `premierRefus` le fait, à partir de la même liste.
 * Deux parcours de la même règle auraient fini par diverger.
 *
 * Le **solde** n'est pas ici : il exige la base et un verrou, et le mêler à
 * des règles pures ferait de ce fichier un service.
 */
export function controler(entree: EntreeControles): RefusControle[] {
  const refus: RefusControle[] = [];
  const { periode, politique } = entree;

  // `CA-7` — avant tout le reste : un dossier qui ne peut pas demander rend
  // les autres questions sans objet.
  if (!STATUTS_DEMANDEURS.includes(entree.statutEmploye)) {
    refus.push({
      code: REFUS_CONTROLE.EMPLOYE_INELIGIBLE,
      champ: 'employeId',
      params: { statut: entree.statutEmploye },
    });
    return refus;
  }

  // `CA-6` — la **fin** et non le début : une absence qui court encore se
  // régularise mal mais se pose encore ; une absence close est du passé.
  if (periode.fin < entree.aujourdhui && !politique.regularisationAutorisee) {
    refus.push({
      code: REFUS_CONTROLE.PERIODE_PASSEE,
      champ: 'debut',
      params: { fin: periode.fin, aujourdhui: entree.aujourdhui },
    });
  }

  refus.push(...refusDAutorisation(entree));
  refus.push(...refusDePreavis(entree));

  // `CA-2`, `RG-CON-01` — nommer **la** demande en conflit et ses dates : un
  // « chevauchement » sans dates oblige l'employé à relire son historique.
  const conflit = entree.demandesExistantes.find((existante) => seChevauchent(periode, existante));
  if (conflit) {
    refus.push({
      code: REFUS_CONTROLE.CHEVAUCHEMENT,
      champ: 'debut',
      params: { demandeId: conflit.id, debut: conflit.debut, fin: conflit.fin },
    });
  }

  refus.push(...refusDePlafondAnnuel(entree));

  // `CA-4` — la pièce est exigée par le **type**, pas par l'écran.
  if (politique.justificatifRequis && !entree.justificatifJoint) {
    refus.push({ code: REFUS_CONTROLE.JUSTIFICATIF_REQUIS, champ: 'justificatifId' });
  }

  return refus;
}

/**
 * Le préavis et sa dérogation (`CA-3`).
 *
 * Deux refus distincts et non un seul : invoquer une dérogation là où la
 * politique l'interdit n'est pas « le préavis n'est pas respecté » — c'est
 * une tentative de la contourner, et l'employé doit savoir que ce n'est pas
 * la bonne porte plutôt que de croire qu'il a mal compté ses jours.
 *
 * Une dérogation **sur une demande qui respecte déjà le préavis** n'est pas
 * refusée : elle est sans objet, et refuser serait pédant.
 */
function refusDePreavis(entree: EntreeControles): RefusControle[] {
  const { politique } = entree;
  const derogation = (entree.motifDerogation ?? '').trim();

  if (derogation !== '' && !politique.derogationPreavisAutorisee) {
    return [{ code: REFUS_CONTROLE.DEROGATION_INTERDITE, champ: 'motifDerogation' }];
  }

  if (preavisRespecte(entree.periode.debut, entree.aujourdhui, politique.preavisJours)) {
    return [];
  }

  // Une dérogation justifiée lève le préavis, et elle seule : la politique
  // l'autorise, l'employé l'a motivée.
  if (derogation !== '' && politique.derogationPreavisAutorisee) return [];

  return [
    {
      code: REFUS_CONTROLE.PREAVIS_NON_RESPECTE,
      champ: 'debut',
      params: {
        preavisJours: politique.preavisJours,
        premierJourPossible: decalerDeJours(entree.aujourdhui, politique.preavisJours),
        derogationPossible: politique.derogationPreavisAutorisee ? 1 : 0,
      },
    },
  ];
}

/** Le refus qui arrête l'envoi, ou `null`. Même règle que `controler`. */
export function premierRefus(entree: EntreeControles): RefusControle | null {
  return controler(entree)[0] ?? null;
}
