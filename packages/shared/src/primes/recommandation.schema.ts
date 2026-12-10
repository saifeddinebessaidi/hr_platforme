import { z } from 'zod';
import {
  JUSTIFICATION_RECOMMANDATION_MAX,
  JUSTIFICATION_RECOMMANDATION_MIN,
  MONTANT_RECOMMANDATION_MAX,
} from './recommandation';

/**
 * Schémas de la recommandation de prime (HRP-120, `EXI-PRI-03`).
 *
 * **Aucun montant n'est reçu à la création** : le serveur calcule la
 * suggestion, le manager l'accepte ou s'en écarte par un second geste. Lui
 * laisser poser un montant d'entrée aurait fait du calcul un ornement — la
 * suggestion est ce dont on part (`RG-PRI-01`), pas ce qu'on remplit après
 * coup.
 *
 * **Aucun sélecteur de politique non plus** : la politique applicable se
 * déduit de la population que le dossier occupe (`populationCouvre`,
 * `HRP-117`), et la choisir aurait permis de chercher celle qui arrange —
 * le même refus que `HRP-118` a opposé au choix de la campagne.
 */

export const creerRecommandationSchema = z
  .object({
    campagneId: z.string().uuid(),
    employeId: z.string().uuid(),
  })
  .strict();

export type CreerRecommandationInput = z.infer<typeof creerRecommandationSchema>;

/**
 * `CA-5` — arrêter le montant retenu.
 *
 * La justification est **facultative au schéma et exigée au service** : elle
 * ne l'est que lorsque le montant s'écarte de la suggestion, et le schéma ne
 * connaît pas la suggestion (`HRP-064`, même déplacement — l'obligation
 * dépend d'un fait que le corps de la requête ne porte pas).
 */
export const modifierRecommandationSchema = z
  .object({
    montantCentimes: z.number().int().min(0).max(MONTANT_RECOMMANDATION_MAX),
    justification: z
      .string()
      .trim()
      .min(JUSTIFICATION_RECOMMANDATION_MIN)
      .max(JUSTIFICATION_RECOMMANDATION_MAX)
      .optional(),
  })
  .strict();

export type ModifierRecommandationInput = z.infer<typeof modifierRecommandationSchema>;

/**
 * La liste porte sur **une campagne**, et le `.strict()` refuse tout autre
 * sélecteur plutôt que de l'ignorer (`HRP-072`, `HRP-081`, `HRP-107`) : un
 * `?employeId=` silencieusement ignoré ferait croire qu'on a filtré.
 *
 * Il n'y a **pas de sélecteur de population** : qui voit quoi se décide par
 * la relation, au serveur.
 */
export const listerRecommandationsSchema = z
  .object({
    campagneId: z.string().uuid(),
  })
  .strict();

export type ListerRecommandationsInput = z.infer<typeof listerRecommandationsSchema>;
