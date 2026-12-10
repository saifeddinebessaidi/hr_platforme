/**
 * Budget de primes par département (HRP-119, `EXI-PRI-02`, `RG-PRI-02`).
 *
 * `RG-PRI-02` : la somme des primes **approuvées** d'un département ne peut
 * dépasser son budget sans exception justifiée et approuvée.
 *
 * **Le contrôle porte sur l'approuvé, jamais sur le recommandé**, et c'est
 * la décision qui porte le ticket : bloquer la recommandation empêcherait de
 * remonter le besoin réel, et l'écart entre ce besoin et l'enveloppe est
 * précisément ce que les RH et la Finance viennent arbitrer (`CA-2`,
 * `CA-3`).
 *
 * **Aucun compteur** : alloué est une donnée, recommandé et approuvé sont
 * des **sommes** relues à chaque lecture (`HRP-058`, même refus). Un
 * compteur dérive au premier incident et ne sait pas dire pourquoi il vaut
 * ce qu'il vaut — et c'est lui qu'on aurait cru au moment de refuser une
 * prime.
 */

/**
 * `CA-6` — le mode de consolidation, **configuré et jamais deviné**.
 *
 * Un département hiérarchique peut porter son propre budget, ou une
 * enveloppe qui couvre aussi ses sous-départements. Les deux existent dans
 * les entreprises, et choisir pour elles aurait fait d'un arbre
 * d'organisation une règle financière : `HRP-057` a refusé l'héritage de
 * département pour les populations, et pour la même raison — personne ne
 * l'avait demandé. Ici `CA-6` le demande, **explicitement**, donc il se
 * déclare.
 */
export const MODES_CONSOLIDATION_BUDGET = ['PROPRE', 'CONSOLIDE'] as const;
export type ModeConsolidationBudget = (typeof MODES_CONSOLIDATION_BUDGET)[number];

/**
 * `CA-4` — la justification d'une exception.
 *
 * Vingt caractères, comme la réouverture d'une évaluation (`HRP-087`) et la
 * publication anticipée d'un poste (`HRP-113`) : le double d'un refus de
 * congé (`HRP-062`), parce qu'on défait ici une règle que l'entreprise s'est
 * donnée et qu'un montant est engagé au bout.
 */
export const JUSTIFICATION_BUDGET_MIN = 20;
export const JUSTIFICATION_BUDGET_MAX = 2000;

/** Bornes de saisie, dites une fois pour le schéma, l'écran et la base. */
export const EXERCICE_MIN = 2000;
export const EXERCICE_MAX = 2100;
export const MONTANT_BUDGET_MAX = 1_000_000_000_00;
export const MOTIF_BUDGET_MIN = 10;
export const MOTIF_BUDGET_MAX = 1000;

export const STATUTS_EXCEPTION_BUDGET = ['DEMANDEE', 'ACCORDEE', 'REFUSEE'] as const;
export type StatutExceptionBudget = (typeof STATUTS_EXCEPTION_BUDGET)[number];

export const REFUS_BUDGET_PRIME = {
  /** `CA-1`, `RG-PRI-02` — l'approbation dépasserait l'enveloppe. */
  BUDGET_DEPASSE: 'prime-budget-depasse',
  /** Aucun budget n'a été alloué à ce département pour cet exercice. */
  BUDGET_ABSENT: 'prime-budget-absent',
  /** Un budget existe déjà pour ce couple : on le modifie, on ne l'ajoute pas. */
  BUDGET_EXISTANT: 'prime-budget-existant',
  /** `CA-4` — l'exception se justifie, et longuement. */
  JUSTIFICATION_INSUFFISANTE: 'prime-exception-justification',
  /** `CA-4` — nul n'accorde l'exception qu'il a demandée. */
  EXCEPTION_AUTO_ACCORDEE: 'prime-exception-auto-accordee',
  /** Une exception déjà tranchée ne se retranche pas. */
  EXCEPTION_TRANCHEE: 'prime-exception-tranchee',
} as const;

export type RefusBudgetPrime = (typeof REFUS_BUDGET_PRIME)[keyof typeof REFUS_BUDGET_PRIME];

// ---------------------------------------------------------------------------
// Formes
// ---------------------------------------------------------------------------

/** Le budget tel qu'il est lu. */
export interface BudgetPrime {
  id: string;
  departementId: string;
  departement: string;
  /** Année civile de l'exercice. */
  exercice: number;
  alloueCentimes: number;
  consolidation: ModeConsolidationBudget;
  /** Rang de révision : un budget se corrige, et chaque correction se compte. */
  version: number;
  devise: string;
}

/** Une exception accordée ou demandée sur une enveloppe. */
export interface ExceptionBudgetPrime {
  id: string;
  budgetId: string;
  /**
   * La recommandation qui a buté sur l'enveloppe, quand il y en a une.
   *
   * Sans clé étrangère : la table n'existe pas encore (`HRP-120`), et un
   * identifiant sans contrainte vaut mieux qu'une colonne absente qu'il
   * faudrait ajouter en réécrivant le contrôle (`HRP-056`, `target_id`,
   * même arbitrage).
   */
  recommandationId: string | null;
  montantCentimes: number;
  justification: string;
  statut: StatutExceptionBudget;
  demandeeLe: string;
  trancheeLe: string | null;
}

/**
 * `CA-3` — le suivi d'un département : alloué, recommandé, approuvé, écart.
 *
 * Les quatre voyagent **ensemble** : l'écart seul ne dit pas de combien on
 * part, et l'alloué seul ne dit pas ce qu'on en a fait (`HRP-071`,
 * `HRP-084`, `HRP-094` : ce qui nuance un chiffre voyage avec lui).
 */
export interface SuiviBudgetPrime {
  departementId: string;
  departement: string;
  exercice: number;
  consolidation: ModeConsolidationBudget;
  /** Les départements effectivement comptés — soi seul, ou soi et sa branche. */
  perimetre: readonly string[];
  devise: string;
  alloueCentimes: number;
  /** Exceptions **accordées** : elles relèvent le plafond, pas l'enveloppe. */
  exceptionsCentimes: number;
  /** `alloue + exceptions` — ce qu'une approbation ne peut pas dépasser. */
  plafondCentimes: number;
  recommandeCentimes: number;
  approuveCentimes: number;
  /** `plafond − approuvé`, jamais négatif à l'affichage près d'une exception. */
  disponibleCentimes: number;
  /** `recommandé − alloué` : signé, positif quand le besoin dépasse. */
  ecartCentimes: number;
  /** `CA-2` — le besoin remonté dépasse l'enveloppe allouée. */
  horsEnveloppe: boolean;
}

// ---------------------------------------------------------------------------
// Les calculs
// ---------------------------------------------------------------------------

/**
 * Le plafond effectif : l'enveloppe, relevée des exceptions **accordées**.
 *
 * Une exception **relève le plafond, elle ne réécrit pas le budget** : le
 * montant alloué reste celui qui a été voté, et l'écart entre les deux est
 * exactement ce qu'un contrôle vient relire — « de combien a-t-on dépassé,
 * et qui l'a autorisé ? ». Réécrire l'alloué aurait effacé la question.
 */
export function plafondBudget(alloueCentimes: number, exceptionsCentimes: number): number {
  return alloueCentimes + exceptionsCentimes;
}

/** Ce qui reste engageable. Jamais négatif : un dépassement se dit à part. */
export function disponibleBudget(plafondCentimes: number, approuveCentimes: number): number {
  return Math.max(0, plafondCentimes - approuveCentimes);
}

/**
 * `CA-1`, `RG-PRI-02` — cette approbation tient-elle dans l'enveloppe ?
 *
 * **Fonction pure** : trois nombres entrent, un verdict sort, et l'éprouver
 * sur un tableau de cas vaut mieux que de l'éprouver à travers une
 * transaction et un verrou (`HRP-061`, `HRP-083`, même arbitrage). Le
 * verdict **porte le dépassement** plutôt qu'un booléen : « il manque
 * 1 200 € » se corrige, « budget dépassé » se subit (`HRP-061`, `HRP-076`,
 * même exigence).
 */
export interface VerdictApprobationBudget {
  autorise: boolean;
  depassementCentimes: number;
}

export function verdictApprobationBudget(
  plafondCentimes: number,
  approuveCentimes: number,
  montantCentimes: number,
): VerdictApprobationBudget {
  const apres = approuveCentimes + montantCentimes;
  return {
    autorise: apres <= plafondCentimes,
    depassementCentimes: Math.max(0, apres - plafondCentimes),
  };
}

/** `CA-2` — le besoin remonté dépasse-t-il l'enveloppe votée ? */
export function horsEnveloppe(recommandeCentimes: number, alloueCentimes: number): boolean {
  return recommandeCentimes > alloueCentimes;
}

/** `CA-4` — la justification d'une exception tient-elle ? */
export function justificationSuffisante(justification: string): boolean {
  return justification.trim().length >= JUSTIFICATION_BUDGET_MIN;
}

/** Compose le suivi d'un département : la seule façon de le calculer. */
export function composerSuivi(entree: {
  budget: BudgetPrime;
  perimetre: readonly string[];
  exceptionsCentimes: number;
  recommandeCentimes: number;
  approuveCentimes: number;
}): SuiviBudgetPrime {
  const plafondCentimes = plafondBudget(entree.budget.alloueCentimes, entree.exceptionsCentimes);

  return {
    departementId: entree.budget.departementId,
    departement: entree.budget.departement,
    exercice: entree.budget.exercice,
    consolidation: entree.budget.consolidation,
    perimetre: entree.perimetre,
    devise: entree.budget.devise,
    alloueCentimes: entree.budget.alloueCentimes,
    exceptionsCentimes: entree.exceptionsCentimes,
    plafondCentimes,
    recommandeCentimes: entree.recommandeCentimes,
    approuveCentimes: entree.approuveCentimes,
    disponibleCentimes: disponibleBudget(plafondCentimes, entree.approuveCentimes),
    ecartCentimes: entree.recommandeCentimes - entree.budget.alloueCentimes,
    horsEnveloppe: horsEnveloppe(entree.recommandeCentimes, entree.budget.alloueCentimes),
  };
}
