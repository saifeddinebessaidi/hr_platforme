import { z } from 'zod';
import { MODES_POURVOI } from './recrutement';

/**
 * Contrat de la clôture « pourvu » (HRP-115, `EXI-POS-07`).
 *
 * **Le mode est obligatoire** : il n'a pas de défaut, parce qu'un défaut
 * aurait choisi à la place des RH entre une mobilité et une embauche — et
 * c'est la différence entre promouvoir quelqu'un et lui créer un second
 * dossier (`HRP-036`, une réembauche est un nouveau dossier, jamais une
 * résurrection).
 *
 * `employeId` n'est exigé **que** par le mode interne, et **refusé** par le
 * mode externe : accepté en silence, il aurait fait croire à un rattachement
 * que personne n'écrit (`HRP-068`, l'identifiant est refusé, pas ignoré).
 */
export const pourvoirDemandePosteSchema = z
  .object({
    mode: z.enum(MODES_POURVOI),
    employeId: z.uuid().optional(),
    commentaire: z.string().trim().min(1).max(1_000).optional(),
  })
  .strict();

export type PourvoirDemandePosteInput = z.infer<typeof pourvoirDemandePosteSchema>;
