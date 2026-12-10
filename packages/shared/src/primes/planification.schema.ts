import { z } from 'zod';
import {
  JUSTIFICATION_RECOMMANDATION_MAX,
  JUSTIFICATION_RECOMMANDATION_MIN,
  MONTANT_RECOMMANDATION_MAX,
} from './recommandation';

/**
 * Schémas de l'écran de planification (HRP-121, `REW-PLN-001`).
 *
 * **La ligne se désigne par le dossier, pas par la pièce** : tant que rien
 * n'est saisi, il n'existe aucune recommandation à nommer — l'écriture la
 * crée. Demander un identifiant de recommandation aurait obligé l'écran à
 * en créer une à l'ouverture, c'est-à-dire à écrire au chargement d'une
 * lecture (`HRP-083`, même refus).
 *
 * `montantCentimes` **peut être nul** : effacer une case est un geste, et le
 * confondre avec « zéro euro » dirait que la politique accorde zéro à
 * quelqu'un (`HRP-083`, « rien n'est pas zéro »).
 */
export const saisirLignePlanificationSchema = z
  .object({
    montantCentimes: z.number().int().min(0).max(MONTANT_RECOMMANDATION_MAX).nullable(),
    justification: z
      .string()
      .trim()
      .min(JUSTIFICATION_RECOMMANDATION_MIN)
      .max(JUSTIFICATION_RECOMMANDATION_MAX)
      .nullish(),
  })
  .strict();

export type SaisirLignePlanificationInput = z.infer<typeof saisirLignePlanificationSchema>;
