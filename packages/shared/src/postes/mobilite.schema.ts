import { z } from 'zod';
import { EMPLOYE_STATUTS } from '../employes/employe.schema';
import type { PolitiqueMobiliteInterne } from './mobilite';

/**
 * Politique « interne d'abord » : contrat d'écriture (HRP-113, `EXI-POS-08`).
 *
 * **Le jeu s'envoie en entier, jamais par delta** (`HRP-024`, `HRP-098`,
 * `HRP-110`, même engagement) : une politique à moitié appliquée est ce qu'on
 * ne rattrape pas à l'œil, et c'est l'état en base qui fait l'avant, pas ce
 * que le client croit savoir.
 *
 * **Enregistrer, c'est versionner** (`HRP-056`, `HRP-067`, même règle) : il
 * n'existe ni `PATCH` ni `DELETE`, et un poste ouvert garde la version qui
 * courait à son ouverture (`CA-5`). Changer la politique en septembre ne doit
 * pas réécrire les règles d'un recrutement lancé en mars.
 */

/** Les bornes, dites une fois pour le schéma, l'écran et la base. */
export const BORNES_POLITIQUE_MOBILITE = {
  fenetreInterneJoursMax: 180,
  ancienneteMoisMax: 120,
  delaiInformationManagerJoursMax: 90,
  /** Le pourcentage d'une évaluation, en dixièmes (`HRP-083`). */
  scoreMinimalDixiemesMax: 1_000,
} as const;

/** Codes de refus propres à l'enregistrement d'une politique. */
export const REFUS_POLITIQUE_MOBILITE = {
  /** `CA-4` — activer le critère de performance se confirme explicitement. */
  CONFIRMATION_SCORE_REQUISE: 'politique-mobilite-confirmation-score',
  /** Le seuil manque alors que le critère est actif, ou l'inverse. */
  SEUIL_INCOHERENT: 'politique-mobilite-seuil-incoherent',
} as const;

export const politiqueMobiliteSchema = z
  .object({
    fenetreInterneJours: z
      .number()
      .int()
      .min(1)
      .max(BORNES_POLITIQUE_MOBILITE.fenetreInterneJoursMax)
      .nullable(),
    parallelismeAutorise: z.boolean(),
    ancienneteMinEntrepriseMois: z
      .number()
      .int()
      .min(0)
      .max(BORNES_POLITIQUE_MOBILITE.ancienneteMoisMax),
    ancienneteMinPosteMois: z
      .number()
      .int()
      .min(0)
      .max(BORNES_POLITIQUE_MOBILITE.ancienneteMoisMax),
    /**
     * **Au moins un statut** : une liste vide n'est pas une politique
     * restrictive, c'est une porte murée — et personne ne la voudrait
     * délibérément (`HRP-098`, l'invariant qui empêche de se verrouiller).
     */
    statutsEligibles: z.array(z.enum(EMPLOYE_STATUTS)).min(1),
    scoreMinimalActif: z.boolean(),
    scoreMinimalDixiemes: z
      .number()
      .int()
      .min(0)
      .max(BORNES_POLITIQUE_MOBILITE.scoreMinimalDixiemesMax)
      .nullable(),
    delaiInformationManagerJours: z
      .number()
      .int()
      .min(0)
      .max(BORNES_POLITIQUE_MOBILITE.delaiInformationManagerJoursMax),
  })
  .strict()
  .refine((politique) => !politique.scoreMinimalActif || politique.scoreMinimalDixiemes !== null, {
    message: REFUS_POLITIQUE_MOBILITE.SEUIL_INCOHERENT,
    path: ['scoreMinimalDixiemes'],
  });

export type PolitiqueMobiliteInput = z.infer<typeof politiqueMobiliteSchema>;

/**
 * Le corps de l'enregistrement : la politique, et la confirmation.
 *
 * **La confirmation n'est pas un champ de la politique** : elle décrit le
 * geste, pas la règle, et la stocker aurait fait croire qu'on peut
 * « déconfirmer ». Elle est **exigée au serveur** (`HRP-087`, `HRP-098`,
 * `HRP-099`) — une case cochée dans un formulaire disparaît au premier appel
 * direct à l'API — et seulement à l'**activation** : refermer un critère ne
 * met personne en danger, et une confirmation demandée des deux côtés est une
 * case qu'on coche sans lire (`HRP-098`, même arbitrage).
 */
export const enregistrerPolitiqueMobiliteSchema = z
  .object({
    politique: politiqueMobiliteSchema,
    confirmationScoreMinimal: z.boolean().optional(),
  })
  .strict();

export type EnregistrerPolitiqueMobiliteInput = z.infer<typeof enregistrerPolitiqueMobiliteSchema>;

/** La politique en vigueur, telle que l'écran la lit. */
export interface PolitiqueMobiliteFiche {
  politique: PolitiqueMobiliteInterne;
  /**
   * `HRP-112` l'avait posé : l'absence de configuration **est** une
   * configuration (`HRP-067`), et ce drapeau dit laquelle des deux situations
   * on regarde — « nous avons choisi ces règles » ou « nous n'avons jamais
   * regardé » (`HRP-040`, `HRP-110`, même soin).
   */
  parDefaut: boolean;
  /** Le numéro de version en vigueur, ou `null` si aucune n'a été votée. */
  version: number | null;
  majLe: string | null;
}
