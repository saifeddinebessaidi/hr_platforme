import type { StatutCampagne, StatutEvaluation } from '@hrp/shared';
import type { EvaluationStatus } from '../generated/prisma/enums';

/**
 * Les statuts, d'une langue à l'autre (`HRP-075`, même règle partout) :
 * français au contrat, anglais en base.
 *
 * **Une table et non cinq copies.** Chaque service de ce module portait la
 * sienne depuis `HRP-078` ; tant qu'elles étaient en lecture seule, la
 * duplication ne coûtait qu'une relecture. `HRP-088` ajoute `ANNULEE`, et
 * aussi la traduction **inverse** — le `where` d'une réaffectation s'écrit
 * en statuts de base à partir d'une liste déclarée en français. Deux tables
 * qui se répondent, recopiées cinq fois, se seraient contredites au premier
 * statut ajouté : c'est la définition d'un bug qui ne se voit qu'en
 * production.
 */
export const STATUT_EVALUATION: Readonly<Record<string, StatutEvaluation>> = {
  TODO: 'A_FAIRE',
  DRAFT: 'BROUILLON',
  SUBMITTED: 'SOUMISE',
  FINALIZED: 'FINALISEE',
  NOT_COMPLETED: 'NON_REALISEE',
  CANCELLED: 'ANNULEE',
};

/** Le chemin inverse, pour les `where` (`HRP-088`). */
export const STATUT_BASE: Readonly<Record<StatutEvaluation, EvaluationStatus>> = {
  A_FAIRE: 'TODO',
  BROUILLON: 'DRAFT',
  SOUMISE: 'SUBMITTED',
  FINALISEE: 'FINALIZED',
  NON_REALISEE: 'NOT_COMPLETED',
  ANNULEE: 'CANCELLED',
};

export const STATUT_CAMPAGNE: Readonly<Record<string, StatutCampagne>> = {
  DRAFT: 'BROUILLON',
  LAUNCHED: 'LANCEE',
  CLOSED: 'CLOTUREE',
};
