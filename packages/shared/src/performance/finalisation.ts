/**
 * Finalisation et verrouillage d'une évaluation (HRP-086, `RG-EVA-06`,
 * `EXI-PER-06`, `CA-EVA-04`, `TST-019`).
 *
 * Quatre décisions portent ce fichier.
 *
 * **La soumission et la finalisation sont deux gestes de deux personnes.**
 * Le manager soumet — il rend sa copie ; les RH finalisent — ils en font un
 * acte de gestion, sur lequel se fondent une recommandation de prime
 * (`HRP-120`), les rapports et la vue de l'évalué (`RG-EVA-08`). Les
 * confondre aurait laissé le rédacteur arrêter lui-même la pièce qui juge
 * quelqu'un, et il n'y aurait plus eu de moment où la relire.
 *
 * **Le verrou est une liste déclarée, pas une négation** (`HRP-080`, même
 * règle) : `STATUTS_VERROUILLES` nomme les statuts où plus rien ne s'écrit.
 * « Tout sauf brouillon » aurait verrouillé d'office un statut ajouté
 * demain, sans que personne ait décidé qu'il le devait.
 *
 * **La clôture range chaque évaluation dans un seul geste, décidé ici.**
 * `marquageCloture` est une fonction totale sur les statuts : une évaluation
 * soumise se finalise, une évaluation jamais rendue devient `NON_REALISEE`,
 * et ce qui est déjà arrêté ne bouge pas. Écrire ce tri dans la transaction
 * de clôture aurait mis une règle métier dans un `UPDATE … WHERE`, où elle
 * ne s'éprouve qu'avec une base.
 *
 * **Non réalisée n'est pas « oubliée »** (`CA-6`) : c'est un fait qui se
 * compte. Une évaluation laissée `A_FAIRE` sur une campagne close aurait
 * décrit un travail encore attendu, et les tableaux d'avancement auraient
 * promis un 100 % qui ne viendrait jamais.
 */

import type { StatutEvaluation } from './campagne.schema';

// ---------------------------------------------------------------------------
// Les statuts — CA-1, CA-2, CA-3
// ---------------------------------------------------------------------------

/**
 * Les statuts depuis lesquels on peut finaliser (`CA-1`, `CA-3`).
 *
 * **Seulement `SOUMISE`.** Finaliser un brouillon reviendrait à arrêter une
 * évaluation que son auteur n'a pas rendue, et à figer un score que le
 * moteur dit lui-même provisoire (`HRP-083`).
 */
export const STATUTS_FINALISABLES: readonly StatutEvaluation[] = ['SOUMISE'];

/**
 * Les statuts où **plus rien ne s'écrit** (`RG-EVA-06`, `CA-2`).
 *
 * `NON_REALISEE` y figure autant que `FINALISEE` : la campagne est close, et
 * rouvrir la saisie sur une évaluation que personne n'a rendue demande la
 * même décision qu'une réouverture (`HRP-087`).
 */
export const STATUTS_VERROUILLES: readonly StatutEvaluation[] = [
  'FINALISEE',
  'NON_REALISEE',
  /**
   * `HRP-088`, `CA-7` — l'évalué est parti : il n'y a plus personne à
   * évaluer, et plus rien à écrire. Verrouillée comme les deux autres, mais
   * sans réouverture possible (`REOUVERTURES`) : un départ est un fait, pas
   * une décision qu'on défait.
   */
  'ANNULEE',
];

/**
 * Les statuts qu'une clôture marque **non réalisés** (`CA-6`).
 *
 * `A_FAIRE` et `BROUILLON` : dans les deux cas, personne n'a rendu. Un
 * brouillon commencé n'est pas une évaluation — c'est précisément ce que la
 * soumission distingue.
 */
export const STATUTS_NON_REALISES: readonly StatutEvaluation[] = ['A_FAIRE', 'BROUILLON'];

export function evaluationVerrouillee(statut: StatutEvaluation): boolean {
  return STATUTS_VERROUILLES.includes(statut);
}

// ---------------------------------------------------------------------------
// Le verdict — CA-1, CA-2, CA-3
// ---------------------------------------------------------------------------

/**
 * Ce que la finalisation répond, et **trois verdicts plutôt qu'un booléen**
 * (`HRP-085`, même forme) : les refus n'appellent pas la même correction.
 *
 * - `FINALISABLE` — l'évaluation est soumise, elle s'arrête ici ;
 * - `DEJA_ARRETEE` — finalisée ou non réalisée : le geste a déjà eu lieu, et
 *   le refaire ne changerait rien ; c'est une réouverture qu'il faut
 *   (`HRP-087`) ;
 * - `NON_SOUMISE` — le manager n'a pas rendu : il n'y a rien à arrêter.
 */
export const VERDICTS_FINALISATION = ['FINALISABLE', 'DEJA_ARRETEE', 'NON_SOUMISE'] as const;

export type VerdictFinalisation = (typeof VERDICTS_FINALISATION)[number];

/** `CA-1`, `CA-3` — fonction pure : un statut, un verdict. */
export function verdictFinalisation(statut: StatutEvaluation): VerdictFinalisation {
  if (STATUTS_FINALISABLES.includes(statut)) return 'FINALISABLE';
  if (evaluationVerrouillee(statut)) return 'DEJA_ARRETEE';
  return 'NON_SOUMISE';
}

// ---------------------------------------------------------------------------
// La clôture — CA-5, CA-6
// ---------------------------------------------------------------------------

/**
 * Ce qu'une clôture fait d'une évaluation, selon son statut et la politique
 * de la campagne (`CA-5`, `CA-6`).
 *
 * - `FINALISER` — soumise, et la campagne finalise automatiquement ;
 * - `MARQUER_NON_REALISEE` — jamais rendue, quelle que soit la politique :
 *   `CA-6` ne dépend d'aucun réglage, une évaluation non faite est non faite ;
 * - `INCHANGE` — déjà arrêtée, ou soumise sur une campagne qui attend une
 *   finalisation à la main.
 */
export const GESTES_CLOTURE = ['FINALISER', 'MARQUER_NON_REALISEE', 'INCHANGE'] as const;

export type GesteCloture = (typeof GESTES_CLOTURE)[number];

export function marquageCloture(
  statut: StatutEvaluation,
  politique: { finalisationAutomatique: boolean },
): GesteCloture {
  if (STATUTS_NON_REALISES.includes(statut)) return 'MARQUER_NON_REALISEE';
  if (statut === 'SOUMISE' && politique.finalisationAutomatique) return 'FINALISER';
  return 'INCHANGE';
}

// ---------------------------------------------------------------------------
// Contrats de sortie
// ---------------------------------------------------------------------------

/**
 * Ce que la finalisation rend (`CA-1`).
 *
 * **Pas la fiche de saisie** : `PERF-REV-001` est l'écran du manager, et son
 * chargement passe par le couple `(id, evaluateur)` (`HRP-081`) que les RH ne
 * satisfont pas. Rendre ce qui vient de changer — le statut, l'horodatage et
 * le chiffre figé — dit exactement ce que le geste a produit.
 */
export interface EvaluationArretee {
  id: string;
  statut: StatutEvaluation;
  /** `null` sur une évaluation non réalisée : il n'y a rien eu à arrêter. */
  finaliseeLe: string | null;
  /** Score figé, en **centièmes de point** (`HRP-083`). */
  scoreCentiemes: number | null;
}

/**
 * Ce qu'une clôture a fait des évaluations (`CA-5`, `CA-6`).
 *
 * Les deux nombres voyagent ensemble parce qu'ils se lisent ensemble : « dix
 * finalisées, deux non réalisées » décrit la campagne, là où le seul premier
 * chiffre laisserait croire qu'elle est complète.
 */
export interface RapportCloture {
  finalisees: number;
  nonRealisees: number;
  /** Évalués prévenus que leur évaluation est consultable (`CA-4`). */
  notifies: number;
  /**
   * `HRP-135` — copies soumises **laissées soumises** parce qu'elles
   * attendent leur validation N+2 ou sont en calibration ouverte : la
   * clôture ne contourne ni l'une ni l'autre, et elle le dit.
   */
  retenues: number;
}
