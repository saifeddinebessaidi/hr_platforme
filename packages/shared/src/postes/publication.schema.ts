import { z } from 'zod';
import { ISSUES_CLOTURE, lienOffreValide, REFUS_PUBLICATION } from './publication';

/**
 * Contrats d'écriture du suivi de publication (HRP-114, `EXI-POS-06`).
 *
 * **Le lien est exigé par le schéma, par le service et par la base**
 * (`HRP-035`, `HRP-106`, `HRP-109`, même triple) : `TST-020` passe par
 * l'API, et un contrôle qui ne vivrait qu'au formulaire se contourne avec
 * `curl`. Ce qui est vérifié est la **même fonction pure** aux trois
 * endroits, jamais trois expressions voisines.
 */

const jour = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'date')
  .describe('AAAA-MM-JJ');

/** `CA-1`, `CA-3` — une publication, c'est une plateforme et un lien. */
export const enregistrerPublicationSchema = z
  .object({
    plateforme: z.string().trim().min(1).max(80),
    lienOffre: z
      .string()
      .trim()
      .min(1)
      .max(2_048)
      .refine(lienOffreValide, { message: REFUS_PUBLICATION.LIEN_INVALIDE }),
    /** Celle du jour par défaut, mais une offre se déclare parfois après coup. */
    publieeLe: jour.optional(),
    clotureLePrevue: jour.nullable().optional(),
    /**
     * La justification d'une publication anticipée (`HRP-113`, `CA-6`).
     *
     * Elle voyage **ici** et non sur un endpoint à part : publier pendant la
     * fenêtre interne et publier après sont le même geste, et c'est le
     * serveur qui dit si la justification est due.
     */
    justification: z.string().trim().min(1).max(1_000).optional(),
  })
  .strict();

export type EnregistrerPublicationInput = z.infer<typeof enregistrerPublicationSchema>;

/**
 * `CA-4`, `RG-POS-03` — clôturer est un geste **explicite**.
 *
 * L'issue est obligatoire : « pourvu » et « clos » ne décrivent pas le même
 * recrutement, et un défaut aurait fait choisir le produit à la place des RH.
 */
export const cloturerPublicationSchema = z
  .object({
    issue: z.enum(ISSUES_CLOTURE as [string, ...string[]]),
    commentaire: z.string().trim().min(1).max(1_000).optional(),
  })
  .strict();

export type CloturerPublicationInput = z.infer<typeof cloturerPublicationSchema>;

/** Prolonger : une seule date bouge, et elle n'est jamais effacée. */
export const prolongerPublicationSchema = z.object({ clotureLePrevue: jour }).strict();

export type ProlongerPublicationInput = z.infer<typeof prolongerPublicationSchema>;
