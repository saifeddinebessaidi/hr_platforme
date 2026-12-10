import { z } from 'zod';

/**
 * Objectifs et plans de développement avec jalons (HRP-126, `EXI-PER-10`).
 *
 * « Cela relie les évaluations de performance à de réelles améliorations
 * plutôt qu'à un score seul » : un objectif est un **engagement suivi**, et
 * trois choses le séparent d'une liste morte — un critère de réussite
 * obligatoire, un avancement partagé, et des jalons qui découpent l'échéance.
 *
 * **Hors périmètre, et c'est une absence de chemin** : l'objectif n'entre pas
 * dans le calcul du score (`HRP-083`). Rien ici ne lit ni n'écrit une note.
 */

// ---------------------------------------------------------------------------
// Statuts
// ---------------------------------------------------------------------------

export const STATUTS_OBJECTIF = ['EN_COURS', 'ATTEINT', 'NON_ATTEINT', 'ABANDONNE'] as const;
export type StatutObjectif = (typeof STATUTS_OBJECTIF)[number];

/**
 * Les issues d'une clôture : tout statut sauf `EN_COURS`. Une **liste
 * déclarée** (`HRP-080`, `HRP-088`) et non une négation — un statut ajouté
 * demain ne deviendrait pas une issue sans que personne l'ait décidé.
 */
export const ISSUES_OBJECTIF = ['ATTEINT', 'NON_ATTEINT', 'ABANDONNE'] as const;
export type IssueObjectif = (typeof ISSUES_OBJECTIF)[number];

export const STATUTS_JALON = ['A_FAIRE', 'ATTEINT', 'NON_ATTEINT'] as const;
export type StatutJalon = (typeof STATUTS_JALON)[number];

/**
 * `CA-5` — la proposition d'une compétence acquise.
 *
 * **Proposée, jamais appliquée** (`HRP-115`, même arbitrage) : atteindre un
 * objectif de développement dit qu'on a travaillé une compétence, pas à quel
 * niveau on la détient — c'est au manager de le confirmer, et c'est sa
 * confirmation qui écrit la ligne du référentiel (`HRP-105`).
 */
export const STATUTS_PROPOSITION_COMPETENCE = ['PROPOSEE', 'CONFIRMEE', 'ECARTEE'] as const;
export type StatutPropositionCompetence = (typeof STATUTS_PROPOSITION_COMPETENCE)[number];

/** `CA-8` — un objectif clos ne se réécrit plus. */
export function objectifClos(statut: StatutObjectif): boolean {
  return statut !== 'EN_COURS';
}

// ---------------------------------------------------------------------------
// Bornes
// ---------------------------------------------------------------------------

/**
 * `CA-1` — un critère de réussite trop court pour être mesurable.
 *
 * Aucune règle ne sait dire si « réduire le taux de retour sous 2 % » est
 * mesurable ; une longueur minimale refuse au moins « OK » et « mieux ». Le
 * vrai contrôle est humain, et l'écran le rappelle par un exemple.
 */
export const CRITERE_REUSSITE_MIN = 10;
export const CRITERE_REUSSITE_MAX = 1000;
export const INTITULE_OBJECTIF_MAX = 200;
export const DESCRIPTION_OBJECTIF_MAX = 4000;
export const COMMENTAIRE_OBJECTIF_MAX = 2000;
export const LIBELLE_JALON_MAX = 200;

export const REFUS_OBJECTIF = {
  /** `CA-8` — on ne réécrit pas la cible après coup. */
  CLOS: 'objectif-clos',
  /** Un jalon ne s'ajoute ni ne se coche sur un objectif clos. */
  JALON_SUR_CLOS: 'objectif-jalon-sur-clos',
  /** L'entretien cité n'est pas celui de cet employé. */
  ENTRETIEN_ETRANGER: 'objectif-entretien-etranger',
  /** La compétence visée est archivée. */
  COMPETENCE_ARCHIVEE: 'objectif-competence-archivee',
  /** `CA-5` — rien à confirmer ni à écarter. */
  AUCUNE_PROPOSITION: 'objectif-aucune-proposition',
  /** Une mise à jour qui ne dit rien. */
  MISE_A_JOUR_VIDE: 'objectif-mise-a-jour-vide',
  /**
   * On ne fixe, ne réécrit ni ne clôt **sa propre** cible — pas même un
   * responsable RH dont la portée couvre l'entreprise, lui compris.
   */
  PROPRE: 'objectif-propre-cible',
} as const;

const dateCivile = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

// ---------------------------------------------------------------------------
// Schémas d'entrée
// ---------------------------------------------------------------------------

const jalonSchema = z
  .object({
    libelle: z.string().trim().min(1).max(LIBELLE_JALON_MAX),
    echeance: dateCivile,
  })
  .strict();

/**
 * `CA-1` — critère de réussite **et** échéance obligatoires. La compétence
 * visée voyage avec son niveau, ou pas du tout : un objectif de
 * développement sans niveau ne dirait pas ce qu'on proposera de confirmer.
 */
export const creerObjectifSchema = z
  .object({
    intitule: z.string().trim().min(1).max(INTITULE_OBJECTIF_MAX),
    description: z.string().trim().max(DESCRIPTION_OBJECTIF_MAX).nullish(),
    critereReussite: z.string().trim().min(CRITERE_REUSSITE_MIN).max(CRITERE_REUSSITE_MAX),
    echeance: dateCivile,
    /** Centièmes de pour cent, facultatif (`HRP-075`, même unité). */
    ponderation: z.number().int().min(1).max(10_000).nullish(),
    entretienId: z.string().uuid().nullish(),
    competenceVisee: z
      .object({ competenceId: z.string().uuid(), niveau: z.number().int().min(1).max(10) })
      .strict()
      .nullish(),
    jalons: z.array(jalonSchema).max(50).default([]),
  })
  .strict();

export type CreerObjectifInput = z.infer<typeof creerObjectifSchema>;

/**
 * Modifier un objectif **en cours** : une clé absente ne change rien, `null`
 * efface ce qui est facultatif (`HRP-039`, `HRP-082`).
 */
export const modifierObjectifSchema = z
  .object({
    intitule: z.string().trim().min(1).max(INTITULE_OBJECTIF_MAX).optional(),
    description: z.string().trim().max(DESCRIPTION_OBJECTIF_MAX).nullable().optional(),
    critereReussite: z
      .string()
      .trim()
      .min(CRITERE_REUSSITE_MIN)
      .max(CRITERE_REUSSITE_MAX)
      .optional(),
    echeance: dateCivile.optional(),
    ponderation: z.number().int().min(1).max(10_000).nullable().optional(),
    competenceVisee: z
      .object({ competenceId: z.string().uuid(), niveau: z.number().int().min(1).max(10) })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();

export type ModifierObjectifInput = z.infer<typeof modifierObjectifSchema>;

export const ajouterJalonSchema = jalonSchema;
export type AjouterJalonInput = z.infer<typeof ajouterJalonSchema>;

export const modifierJalonSchema = z
  .object({
    libelle: z.string().trim().min(1).max(LIBELLE_JALON_MAX).optional(),
    echeance: dateCivile.optional(),
  })
  .strict();

export type ModifierJalonInput = z.infer<typeof modifierJalonSchema>;

/** Le statut d'un jalon : un geste de suivi, partagé (`CA-3`). */
export const statutJalonSchema = z.object({ statut: z.enum(STATUTS_JALON) }).strict();
export type StatutJalonInput = z.infer<typeof statutJalonSchema>;

/**
 * `CA-3` — une mise à jour : un avancement, un commentaire, ou les deux.
 * L'avancement est un **pourcentage entier** : « 35 % » se dit, « 35,4 % »
 * prétend à une précision qu'aucun suivi d'objectif n'a.
 */
export const mettreAJourObjectifSchema = z
  .object({
    avancement: z.number().int().min(0).max(100).nullish(),
    commentaire: z.string().trim().max(COMMENTAIRE_OBJECTIF_MAX).nullish(),
  })
  .strict();

export type MettreAJourObjectifInput = z.infer<typeof mettreAJourObjectifSchema>;

export const cloturerObjectifSchema = z
  .object({
    issue: z.enum(ISSUES_OBJECTIF),
    commentaire: z.string().trim().max(COMMENTAIRE_OBJECTIF_MAX).nullish(),
  })
  .strict();

export type CloturerObjectifInput = z.infer<typeof cloturerObjectifSchema>;

// ---------------------------------------------------------------------------
// Fonctions pures
// ---------------------------------------------------------------------------

/**
 * `CA-4` — un jalon **échu** : son échéance est passée (la veille au plus
 * tard) et il n'est pas atteint. Le jour même, il ne l'est pas encore.
 * Calculé au serveur sur une date civile (`HRP-046`) : l'horloge d'un poste
 * mal réglé ne décide de rien.
 */
export function jalonEchu(
  jalon: { statut: StatutJalon; echeance: string },
  aujourdhui: string,
): boolean {
  return jalon.statut === 'A_FAIRE' && jalon.echeance < aujourdhui;
}

/**
 * `CA-5` — la clôture propose-t-elle une compétence ? Seulement si
 * l'objectif en visait une **et** qu'il est atteint : un objectif abandonné
 * n'a rien fait acquérir.
 */
export function propositionALaCloture(
  issue: IssueObjectif,
  competenceVisee: boolean,
): StatutPropositionCompetence | null {
  return issue === 'ATTEINT' && competenceVisee ? 'PROPOSEE' : null;
}

/**
 * `CA-6` — l'objectif concerne-t-il la période évaluée ? Il la recoupe dès
 * qu'il a été fixé avant sa fin et qu'il arrivait à échéance après son
 * début : un objectif fixé en mars pour décembre parle de l'année entière.
 */
export function objectifDeLaPeriode(
  objectif: { fixeLe: string; echeance: string },
  periode: { debut: string; fin: string },
): boolean {
  return objectif.fixeLe <= periode.fin && objectif.echeance >= periode.debut;
}

// ---------------------------------------------------------------------------
// Contrats de réponse
// ---------------------------------------------------------------------------

export interface JalonObjectif {
  id: string;
  libelle: string;
  /** `AAAA-MM-JJ`. */
  echeance: string;
  statut: StatutJalon;
  realiseLe: string | null;
  /** Dérivé au serveur, jamais stocké (`HRP-038`, `HRP-055`). */
  echu: boolean;
}

export interface MiseAJourObjectif {
  id: string;
  auteurNom: string;
  avancement: number | null;
  commentaire: string | null;
  /** ISO : la date **et** l'heure, puisque c'est un geste (`CA-3`). */
  le: string;
}

export interface Objectif {
  id: string;
  employeId: string;
  intitule: string;
  description: string | null;
  critereReussite: string;
  echeance: string;
  ponderation: number | null;
  statut: StatutObjectif;
  /** Le dernier avancement déclaré — dérivé des mises à jour, jamais stocké. */
  avancement: number | null;
  fixeLe: string;
  fixeParNom: string;
  entretienId: string | null;
  competenceVisee: {
    competenceId: string;
    libelle: string;
    niveau: number;
    proposition: StatutPropositionCompetence | null;
  } | null;
  closLe: string | null;
  jalons: readonly JalonObjectif[];
  misesAJour: readonly MiseAJourObjectif[];
  /** Ce que l'appelant peut faire, avec la raison quand il ne le peut pas (`HRP-069`). */
  actions: {
    modifier: boolean;
    mettreAJour: boolean;
    cloturer: boolean;
    confirmerCompetence: boolean;
  };
}
