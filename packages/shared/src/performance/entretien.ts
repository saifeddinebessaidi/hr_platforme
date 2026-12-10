import { z } from 'zod';
import type { StatutEvaluation } from './campagne.schema';

/**
 * Entretien et plan de développement (HRP-091, `PERF-MTG-001`, `EXI-PER-07`).
 *
 * Six décisions portent ce fichier.
 *
 * **Aucun espace privé, et ce n'est pas un réglage.** `EvaluationMeeting`
 * n'a **aucun champ** de notes privées, si bien qu'il n'existe nulle part où
 * en écrire — même forme que `RG-CON-05` chez `HRP-072` et que le gabarit
 * unique de `HRP-066`. Un champ « notes personnelles » qu'on aurait pris
 * soin de ne pas afficher aurait fini affiché, ou pire : lu par une requête
 * que personne n'a relue. L'asymétrie est écartée par la structure, pas par
 * une consigne.
 *
 * **Les points forts et les axes de progrès ne sont pas redupliqués**
 * (écart assumé avec l'énumération du ticket). Ils vivent sur l'évaluation
 * depuis `HRP-082`, l'écran les relit de là, et les recopier sur l'entretien
 * aurait créé deux textes pour une même question — dont l'un, modifiable
 * après la finalisation, aurait contredit une pièce arrêtée (`HRP-086`).
 *
 * **`CA-7` est une table indexée par le statut** (`HRP-080`, `HRP-088`,
 * `HRP-090`), totale et non une négation : « tout sauf brouillon » aurait
 * ouvert d'office tout statut ajouté demain, et un entretien tenu sur une
 * évaluation annulée n'a pas d'objet.
 *
 * **L'entretien se conduit avec le manager du jour, pas avec l'évaluateur
 * figé** — écart assumé avec `ouEvaluationLisible` (`HRP-081`, `HRP-088`),
 * et dans l'autre sens que d'habitude. Une évaluation est un **acte passé**,
 * attribué à son auteur et verrouillé ; un entretien est une **conversation
 * présente**, et demander à un manager qui a quitté l'équipe de la tenir
 * n'aurait décrit personne. Dans le cas courant les deux sont la même
 * personne et rien ne change ; l'évaluateur figé reste conducteur, pour que
 * la mutation d'un manager ne referme pas un entretien déjà commencé.
 *
 * **L'évalué lit tout et n'écrit rien de ce que le manager a écrit**
 * (`CA-2`, `CA-5`). Sa parole passe par le commentaire de `HRP-090`, qui est
 * déjà **le** registre de ce que l'évalué répond sur cette évaluation : un
 * second aurait fait deux endroits où chercher, et celui qu'on n'ouvre pas
 * est celui qui compte.
 *
 * **Le retard est dérivé, jamais stocké** (`HRP-038`, `HRP-055`) : une
 * échéance **atteinte** et non dépassée (`HRP-046`, `HRP-081`), et un
 * drapeau « en retard » se serait périmé à la première échéance repoussée.
 */

// ---------------------------------------------------------------------------
// Quand un entretien peut exister — CA-7
// ---------------------------------------------------------------------------

/**
 * `CA-7` — l'entretien suppose une évaluation **arrêtée**.
 *
 * Une table et non « tout sauf les brouillons » : `NON_REALISEE` et
 * `ANNULEE` sont elles aussi des fins de parcours, et tenir un entretien
 * sur une évaluation qui n'a pas eu lieu décrirait une conversation sans
 * objet.
 */
export const ENTRETIEN_OUVERT_PAR_STATUT: Readonly<Record<StatutEvaluation, boolean>> = {
  A_FAIRE: false,
  BROUILLON: false,
  SOUMISE: false,
  FINALISEE: true,
  NON_REALISEE: false,
  ANNULEE: false,
};

export function entretienOuvert(statut: StatutEvaluation): boolean {
  return ENTRETIEN_OUVERT_PAR_STATUT[statut];
}

// ---------------------------------------------------------------------------
// Qui fait quoi — CA-1, CA-2, CA-5
// ---------------------------------------------------------------------------

export const VERDICTS_ENTRETIEN = ['CONDUCTEUR', 'EVALUE', 'TIERS'] as const;

export type VerdictEntretien = (typeof VERDICTS_ENTRETIEN)[number];

/** Les trois identités qui décident, lues sur le dossier et l'évaluation. */
export interface DesignationEntretien {
  evalueId: string;
  /** Le manager **du jour** de l'évalué, `null` s'il n'en a plus. */
  managerActuelId: string | null;
  /** L'évaluateur figé au lancement (`HRP-078`), `null` (`HRP-088`). */
  evaluateurId: string | null;
}

/**
 * Qui conduit l'entretien, qui le lit, et qui n'a rien à y voir.
 *
 * **Trois verdicts et non un booléen** (`HRP-085`, `HRP-088`, même forme) :
 * les trois n'appellent ni le même écran ni le même refus — l'évalué lit et
 * commente, le tiers reçoit **404**, et seul le conducteur écrit.
 *
 * **L'évalué l'emporte sur tout** : s'il était aussi son propre manager —
 * une situation que `RG-EVA-02` exclut et qu'une contrainte `CHECK` refuse
 * déjà (`HRP-085`) —, il ne deviendrait pas conducteur de son entretien.
 */
export function verdictEntretien(
  designation: DesignationEntretien,
  acteurId: string,
): VerdictEntretien {
  if (acteurId === designation.evalueId) return 'EVALUE';
  if (acteurId === designation.managerActuelId) return 'CONDUCTEUR';
  if (acteurId === designation.evaluateurId) return 'CONDUCTEUR';
  return 'TIERS';
}

// ---------------------------------------------------------------------------
// Les actions convenues — CA-3, CA-4
// ---------------------------------------------------------------------------

export const STATUTS_ACTION = ['A_FAIRE', 'EN_COURS', 'FAITE', 'ABANDONNEE'] as const;

export type StatutAction = (typeof STATUTS_ACTION)[number];

/**
 * Les statuts qui attendent encore quelque chose.
 *
 * **Déclarés** plutôt que « tout sauf faite » : `ABANDONNEE` décrit une
 * action qu'on a cessé de poursuivre, et la compter en retard reprocherait
 * à son responsable une décision qui n'est pas la sienne.
 */
export const STATUTS_ACTION_OUVERTS: readonly StatutAction[] = ['A_FAIRE', 'EN_COURS'];

/**
 * `CA-4` — l'échéance est **atteinte**, pas dépassée (`HRP-046`, `HRP-081`).
 *
 * Calculé au serveur et jamais stocké (`HRP-038`, `HRP-055`) : l'horloge
 * d'un poste mal réglé ne décide de rien, et un drapeau se serait périmé à
 * la première échéance repoussée.
 */
export function actionEnRetard(
  action: { echeance: string; statut: StatutAction },
  aujourdhui: string,
): boolean {
  if (!STATUTS_ACTION_OUVERTS.includes(action.statut)) return false;
  return action.echeance <= aujourdhui;
}

export interface ActionDeveloppement {
  id: string;
  libelle: string;
  /** Le dossier qui en répond — souvent l'évalué, parfois le manager. */
  responsable: { id: string; nom: string };
  echeance: string;
  statut: StatutAction;
  /** `CA-4` — dérivé, jamais stocké. */
  enRetard: boolean;
  creeeLe: string;
}

// ---------------------------------------------------------------------------
// L'entretien rendu
// ---------------------------------------------------------------------------

export interface Entretien {
  id: string;
  evaluationId: string;
  /** La date à laquelle la conversation a eu lieu, au format civil. */
  tenuLe: string;
  /**
   * Les notes de discussion — **partagées**, jamais privées (`CA-2`).
   *
   * Un seul champ, et c'est la décision du ticket : un second, « privé »,
   * aurait créé l'asymétrie que le module exclut par cadrage.
   */
  notes: string;
  conduitPar: { id: string; nom: string };
  actions: readonly ActionDeveloppement[];
  creeLe: string;
  modifieLe: string;
}

/**
 * Ce que l'écran reçoit, entretien ou non.
 *
 * **Le droit d'écrire voyage avec la lecture** (`HRP-069`, `HRP-082`) :
 * c'est le serveur qui exécute `verdictEntretien`, et le rejouer à l'écran
 * en aurait fait la première règle lue et la seconde à décider.
 */
export interface EntretienLu {
  evaluationId: string;
  /** `null` tant que personne n'a consigné l'entretien. */
  entretien: Entretien | null;
  /** `CA-1`, `CA-5` — le lecteur peut-il écrire ? */
  peutSaisir: boolean;
}

/** `CA-4` — mes actions convenues, tous entretiens confondus. */
export interface ActionSuivie extends ActionDeveloppement {
  evaluationId: string;
  campagne: string;
}

// ---------------------------------------------------------------------------
// Écriture
// ---------------------------------------------------------------------------

export const NOTES_ENTRETIEN_MAX = 8_000;
export const LIBELLE_ACTION_MAX = 300;

/** Date civile, `AAAA-MM-JJ` — la même forme que partout ailleurs. */
const jourSchema = z.iso.date();

/**
 * `CA-1` — la date et les notes, ensemble.
 *
 * **Un `PUT` et non un `PATCH`** : il n'y a qu'un entretien par évaluation,
 * ses deux champs se saisissent dans le même écran et au même moment, et une
 * fusion partielle n'aurait servi qu'à rendre possible une date sans notes
 * enregistrée par mégarde.
 */
export const entretienSchema = z
  .object({
    tenuLe: jourSchema,
    notes: z.string().trim().min(1).max(NOTES_ENTRETIEN_MAX),
  })
  .strict();

export type EntretienInput = z.infer<typeof entretienSchema>;

/** `CA-3` — libellé, responsable, échéance ; le statut naît à `A_FAIRE`. */
export const actionDeveloppementSchema = z
  .object({
    libelle: z.string().trim().min(1).max(LIBELLE_ACTION_MAX),
    responsableId: z.uuid(),
    echeance: jourSchema,
  })
  .strict();

export type ActionDeveloppementInput = z.infer<typeof actionDeveloppementSchema>;

/**
 * Faire avancer une action.
 *
 * Le geste est réservé au **conducteur** (écart assumé) : le suivi par son
 * responsable est le sujet de `HRP-126`, qui livrera les objectifs et leur
 * tableau de bord. Ouvrir l'écriture ici aurait demandé une troisième
 * permission pour un écran qui n'existe pas encore.
 */
export const avancementActionSchema = z.object({ statut: z.enum(STATUTS_ACTION) }).strict();

export type AvancementActionInput = z.infer<typeof avancementActionSchema>;

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

export const REFUS_ENTRETIEN = {
  /**
   * `CA-7` — l'évaluation n'est pas arrêtée.
   *
   * **409 et non 422** : la saisie est bien formée, c'est la situation qui
   * s'y oppose (`HRP-061`), et un 422 ferait relire le formulaire là où il
   * faut attendre la finalisation.
   */
  EVALUATION_NON_FINALISEE: 'entretien-evaluation-non-finalisee',
  /**
   * `CA-5` — l'évalué lit l'entretien, il ne le rédige pas.
   *
   * **403 et non 404** : il sait que son entretien existe, l'écran le lui
   * montre, et un 404 serait un mensonge envers qui en connaît déjà la
   * moitié (`HRP-085`, `HRP-090`, même partage).
   */
  LECTURE_SEULE: 'entretien-lecture-seule',
  /** `CA-3` — le responsable désigné n'est pas de cet entretien. */
  RESPONSABLE_HORS_ENTRETIEN: 'entretien-responsable-hors-entretien',
} as const;

export type RefusEntretien = (typeof REFUS_ENTRETIEN)[keyof typeof REFUS_ENTRETIEN];
