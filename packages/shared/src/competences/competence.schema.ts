import { z } from 'zod';
import {
  CATEGORIES_COMPETENCE,
  NIVEAU_COMPETENCE_MIN,
  type CategorieCompetence,
  type SourceCompetence,
} from './referentiel';

/**
 * Contrats d'API du référentiel de compétences (`HRP-105`).
 *
 * Les schémas sont `.strict()` : un champ inconnu est **refusé et non
 * ignoré**, le client qui l'envoie croyant qu'il sert (`HRP-072`, `HRP-081`).
 */

const libelle = z
  .string()
  .trim()
  .min(2, 'Un libellé d’au moins deux caractères.')
  .max(120, 'Cent vingt caractères au plus.');

export const creerCompetenceSchema = z
  .object({
    libelle,
    categorie: z.enum(CATEGORIES_COMPETENCE),
    description: z.string().trim().max(500).optional(),
  })
  .strict();
export type CreerCompetenceInput = z.infer<typeof creerCompetenceSchema>;

export const modifierCompetenceSchema = creerCompetenceSchema.partial().strict();
export type ModifierCompetenceInput = z.infer<typeof modifierCompetenceSchema>;

/**
 * Fusion de deux compétences en doublon (`CA-6`).
 *
 * La **conservée** est celle qui porte l'URL ; l'absorbée voyage dans le
 * corps. L'inverse aurait fait de l'identifiant de l'URL celui de la ligne
 * qu'on s'apprête à retirer, ce qui se relit mal dans un journal.
 */
export const fusionnerCompetenceSchema = z
  .object({
    absorbeeId: z.string().uuid(),
  })
  .strict();
export type FusionnerCompetenceInput = z.infer<typeof fusionnerCompetenceSchema>;

export const listerCompetencesSchema = z
  .object({
    categorie: z.enum(CATEGORIES_COMPETENCE).optional(),
    recherche: z.string().trim().max(120).optional(),
    /** Par défaut, les archivées ne sortent pas : elles ne se saisissent plus. */
    inclureArchivees: z.coerce.boolean().optional(),
  })
  .strict();
export type ListerCompetencesQuery = z.infer<typeof listerCompetencesSchema>;

/**
 * Association d'une compétence à un dossier (`CA-2`).
 *
 * La **source n'est pas reçue du client** : elle se déduit de la relation
 * entre l'appelant et le dossier, au serveur. Un client qui pourrait
 * s'annoncer « MANAGER » transformerait une auto-déclaration en validation,
 * c'est-à-dire exactement ce que `CA-3` existe pour distinguer.
 */
export const enregistrerCompetenceEmployeSchema = z
  .object({
    competenceId: z.string().uuid(),
    niveau: z.number().int().min(NIVEAU_COMPETENCE_MIN),
    /** Date d'évaluation ; à défaut, le jour du geste. */
    evalueeLe: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Une date au format AAAA-MM-JJ.')
      .optional(),
  })
  .strict();
export type EnregistrerCompetenceEmployeInput = z.infer<typeof enregistrerCompetenceEmployeSchema>;

// ---------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------

export interface CompetenceFiche {
  id: string;
  libelle: string;
  categorie: CategorieCompetence;
  description: string | null;
  archivee: boolean;
  /** Vers quoi elle a été fusionnée, le cas échéant (`CA-6`). */
  fusionneeDansId: string | null;
  /** Combien de dossiers la citent — ce qui rend `CA-5` lisible avant d'agir. */
  employesCount: number;
}

/**
 * Une compétence détenue, **avec sa source et sa confirmation** (`CA-3`).
 *
 * `confirmeePar` est un nom et non un identifiant : l'écran affiche « confirmé
 * par Sami Trabelsi », et faire résoudre le nom par le client aurait demandé
 * un second appel pour une information que la requête a déjà sous la main.
 */
export interface CompetenceDetenue {
  id: string;
  competenceId: string;
  libelle: string;
  categorie: CategorieCompetence;
  niveau: number;
  source: SourceCompetence;
  evalueeLe: string;
  confirmeeParNom: string | null;
  confirmeeLe: string | null;
  /**
   * `HRP-130`, `CA-3` — la ligne vient d'une proposition d'extraction
   * assistée, **validée par** `confirmeeParNom`. Retombe à faux dès qu'une
   * personne réécrit la ligne à la main : ce n'est plus ce qui a été extrait.
   */
  extractionAssistee: boolean;
  /** L'appelant peut-il écrire cette ligne ? Décidé au serveur (`HRP-069`). */
  modifiable: boolean;
  /** Pourquoi pas, quand ce n'est pas le cas — un bouton muet se lit comme une panne. */
  motifLectureSeule: MotifLectureSeuleCompetence | null;
}

/**
 * Deux motifs et non un (`HRP-070`, `HRP-090`, même arbitrage) : « votre
 * manager l'a validée » appelle une conversation, « vous n'avez pas ce
 * droit » n'appelle rien. Les confondre ferait écrire aux RH pour demander
 * ce qui ne se demande pas.
 */
export const MOTIFS_LECTURE_SEULE_COMPETENCE = ['CONFIRMEE_PAR_MANAGER', 'DROIT_MANQUANT'] as const;
export type MotifLectureSeuleCompetence = (typeof MOTIFS_LECTURE_SEULE_COMPETENCE)[number];

export interface CompetencesDuDossier {
  employeId: string;
  /** Le palier le plus haut de l'échelle de l'entreprise (`CA-2`). */
  niveauMax: number;
  competences: CompetenceDetenue[];
}
