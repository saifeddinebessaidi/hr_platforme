import { z } from 'zod';
import {
  EXERCICE_MAX,
  EXERCICE_MIN,
  JUSTIFICATION_BUDGET_MAX,
  JUSTIFICATION_BUDGET_MIN,
  MODES_CONSOLIDATION_BUDGET,
  MONTANT_BUDGET_MAX,
  MOTIF_BUDGET_MAX,
  MOTIF_BUDGET_MIN,
} from './budget';

/**
 * Budget de primes : contrats d'écriture (HRP-119, `EXI-PRI-02`).
 *
 * **Le motif est exigé dès l'écriture** (`CA-7`) et non seulement consigné :
 * un budget modifié en cours de campagne est ce qu'une direction vient
 * relire, et « qui l'a changé, quand, et pourquoi » ne se reconstitue pas
 * après coup (`HRP-021`, `HRP-025`, même règle sur le motif obligatoire).
 */

export const allouerBudgetPrimeSchema = z
  .object({
    departementId: z.string().uuid(),
    exercice: z.number().int().min(EXERCICE_MIN).max(EXERCICE_MAX),
    montantCentimes: z.number().int().min(0).max(MONTANT_BUDGET_MAX),
    consolidation: z.enum(MODES_CONSOLIDATION_BUDGET),
    /** `CA-7` — l'avant, l'après **et le motif**. */
    motif: z.string().trim().min(MOTIF_BUDGET_MIN).max(MOTIF_BUDGET_MAX),
  })
  .strict();

export type AllouerBudgetPrimeInput = z.infer<typeof allouerBudgetPrimeSchema>;

/** Une révision : le montant et le mode, jamais le couple qui l'identifie. */
export const reviserBudgetPrimeSchema = z
  .object({
    montantCentimes: z.number().int().min(0).max(MONTANT_BUDGET_MAX),
    consolidation: z.enum(MODES_CONSOLIDATION_BUDGET),
    motif: z.string().trim().min(MOTIF_BUDGET_MIN).max(MOTIF_BUDGET_MAX),
  })
  .strict();

export type ReviserBudgetPrimeInput = z.infer<typeof reviserBudgetPrimeSchema>;

/**
 * `CA-4` — demander une exception.
 *
 * La justification est posée **ici, au service et en base** (`HRP-035`,
 * `HRP-062`, `HRP-106`, même triple pose) : l'écran n'est pas le seul chemin
 * d'écriture, et une exception sans motif est exactement ce qu'un contrôle
 * vient chercher.
 */
export const demanderExceptionBudgetSchema = z
  .object({
    montantCentimes: z.number().int().min(1).max(MONTANT_BUDGET_MAX),
    justification: z.string().trim().min(JUSTIFICATION_BUDGET_MIN).max(JUSTIFICATION_BUDGET_MAX),
    /** La recommandation qui a buté, quand l'appelant la connaît. */
    recommandationId: z.string().uuid().nullish(),
  })
  .strict();

export type DemanderExceptionBudgetInput = z.infer<typeof demanderExceptionBudgetSchema>;

/** Trancher une exception : accorder ou refuser, jamais « peut-être ». */
export const trancherExceptionBudgetSchema = z
  .object({ statut: z.enum(['ACCORDEE', 'REFUSEE']) })
  .strict();

export type TrancherExceptionBudgetInput = z.infer<typeof trancherExceptionBudgetSchema>;

/** Le suivi d'un exercice : une année, et rien d'autre comme sélecteur. */
export const suiviBudgetPrimeSchema = z
  .object({ exercice: z.coerce.number().int().min(EXERCICE_MIN).max(EXERCICE_MAX) })
  .strict();

export type SuiviBudgetPrimeInput = z.infer<typeof suiviBudgetPrimeSchema>;
