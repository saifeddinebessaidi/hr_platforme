/**
 * Intégration paie et SIRH (`HRP-134`).
 *
 * La paie reste **hors périmètre** : la plateforme ne calcule rien, elle
 * **donne à lire** ce qu'elle détient — les congés pris et les primes
 * autorisées — à un système tiers, par un fichier ou par une API de lecture.
 *
 * Deux décisions tiennent tout le module :
 *
 * - **La période est celle de l'enregistrement, pas celle de l'absence.** Un
 *   élément appartient à l'export du jour où la plateforme l'a acté — la
 *   validation d'un congé, l'autorisation d'une prime. Un export d'une
 *   période close est donc **reproductible** à l'identique, et une
 *   annulation survenue après lui tombe **par construction** dans l'export
 *   suivant, comme une correction (`CA-7`) : il n'y a rien à mémoriser de ce
 *   qui a été transmis, parce que le registre des mouvements de solde
 *   (`HRP-058`) est déjà en ajout seul et daté.
 * - **Un jeton de service n'est pas une session.** Il appartient à une
 *   entreprise et non à une personne, ne porte que des périmètres déclarés
 *   ici, expire toujours, et ne se montre qu'une fois.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Jetons de service
// ---------------------------------------------------------------------------

/**
 * Périmètres qu'un jeton peut porter — **une liste fermée**, et elle n'a
 * qu'une entrée. « Lecture seule, périmètre limité à la paie, pas d'accès aux
 * évaluations ni aux documents » : un périmètre qu'on n'écrit pas ne
 * s'accorde pas par erreur.
 */
export const PERIMETRES_JETON_SERVICE = ['paie.lecture'] as const;

export type PerimetreJetonService = (typeof PERIMETRES_JETON_SERVICE)[number];

export const PERIMETRE_PAIE_LECTURE: PerimetreJetonService = 'paie.lecture';

/**
 * Préfixe de la valeur d'un jeton. Il sert à **reconnaître** un jeton de
 * service dans un en-tête — et dans un dépôt de code où il n'aurait rien à
 * faire, les outils de détection de secrets cherchant précisément ce genre de
 * marque.
 */
export const PREFIXE_JETON_SERVICE = 'hrp_svc_';

/** Nombre de caractères gardés en clair pour reconnaître un jeton à l'écran. */
export const LONGUEUR_INDICE_JETON = 6;

/** Jetons actifs par entreprise. Une surface d'attaque se compte. */
export const JETONS_SERVICE_ACTIFS_MAX = 10;

/** Un jeton expire toujours, et pas au-delà d'un an. */
export const DUREE_JETON_MAX_JOURS = 366;

/** Appels admis par jeton et par fenêtre (`CA-9`). */
export const QUOTA_APPELS_SERVICE = 60;
export const FENETRE_APPELS_SERVICE_MS = 15 * 60 * 1000;

export const etatsJetonService = ['ACTIF', 'EXPIRE', 'REVOQUE'] as const;
export type EtatJetonService = (typeof etatsJetonService)[number];

/**
 * L'état d'un jeton, **dérivé et jamais stocké** (`HRP-038`, `HRP-127`) :
 * l'expiration est une date, pas une tâche qui passerait un drapeau à faux.
 * La révocation l'emporte — elle est un geste, l'expiration un terme.
 */
export function etatJetonService(
  jeton: { expireLe: Date | string; revoqueLe: Date | string | null },
  maintenant: Date,
): EtatJetonService {
  if (jeton.revoqueLe !== null) return 'REVOQUE';
  return new Date(jeton.expireLe).getTime() <= maintenant.getTime() ? 'EXPIRE' : 'ACTIF';
}

const dateCivile = z.iso.date();

export const creerJetonServiceSchema = z
  .object({
    nom: z.string().trim().min(1).max(100),
    perimetres: z
      .array(z.enum(PERIMETRES_JETON_SERVICE))
      .min(1)
      .refine((liste) => new Set(liste).size === liste.length, {
        params: { rule: 'perimetres-en-double' },
      }),
    /** Dernier jour de validité, inclus : le jeton tombe le lendemain à minuit UTC. */
    expireLe: dateCivile,
  })
  .strict();

export type CreerJetonServiceInput = z.infer<typeof creerJetonServiceSchema>;

export interface JetonServiceVue {
  id: string;
  nom: string;
  /** Les premiers caractères après le préfixe — jamais la valeur. */
  indice: string;
  perimetres: PerimetreJetonService[];
  etat: EtatJetonService;
  creeLe: string;
  creePar: string | null;
  expireLe: string;
  derniereUtilisation: string | null;
  revoqueLe: string | null;
  revoquePar: string | null;
}

/**
 * `CA-2` — la seule réponse qui porte la valeur. Elle n'est stockée nulle
 * part en clair : la perdre, c'est en créer un autre.
 */
export interface JetonServiceCree {
  jeton: JetonServiceVue;
  valeur: string;
}

// ---------------------------------------------------------------------------
// Éléments de paie
// ---------------------------------------------------------------------------

/**
 * Une période d'export : bornes incluses, en dates civiles UTC. Un trimestre
 * au plus — la paie est mensuelle, et une année entière d'éléments en un
 * appel serait une extraction, pas une intégration.
 */
export const PERIODE_PAIE_MAX_JOURS = 92;

export const FORMATS_EXPORT_PAIE = ['csv', 'json'] as const;
export type FormatExportPaie = (typeof FORMATS_EXPORT_PAIE)[number];

export const REFUS_PAIE = {
  PERIODE_INVERSEE: 'periode-paie-inversee',
  PERIODE_TROP_LONGUE: 'periode-paie-trop-longue',
  CURSEUR_INVALIDE: 'curseur-paie-invalide',
  EXPIRATION_HORS_BORNES: 'jeton-expiration-hors-bornes',
  TROP_DE_JETONS: 'jetons-service-trop-nombreux',
  DEJA_REVOQUE: 'jeton-deja-revoque',
} as const;

function joursEntre(du: string, au: string): number {
  return Math.round((Date.parse(au) - Date.parse(du)) / 86_400_000) + 1;
}

const periodeBrute = z.object({ du: dateCivile, au: dateCivile });

function bornerPeriode<T extends { du: string; au: string }>(
  periode: T,
  ctx: z.RefinementCtx,
): void {
  if (periode.au < periode.du) {
    ctx.addIssue({
      code: 'custom',
      path: ['au'],
      message: 'Période inversée',
      params: { rule: REFUS_PAIE.PERIODE_INVERSEE },
    });
    return;
  }
  if (joursEntre(periode.du, periode.au) > PERIODE_PAIE_MAX_JOURS) {
    ctx.addIssue({
      code: 'custom',
      path: ['au'],
      message: 'Période trop longue',
      params: { rule: REFUS_PAIE.PERIODE_TROP_LONGUE, max: PERIODE_PAIE_MAX_JOURS },
    });
  }
}

export const periodePaieSchema = periodeBrute.strict().superRefine(bornerPeriode);

export type PeriodePaieInput = z.infer<typeof periodePaieSchema>;

export const exportPaieSchema = periodeBrute
  .extend({ format: z.enum(FORMATS_EXPORT_PAIE).default('csv') })
  .strict()
  .superRefine(bornerPeriode);

export type ExportPaieInput = z.infer<typeof exportPaieSchema>;

/** Taille de page du flux d'événements. */
export const FLUX_PAIE_LIMITE_MAX = 500;

/**
 * Le flux ne livre que ce qui est plus vieux que ce délai : un mouvement
 * horodaté à l'insertion peut être validé **après** un mouvement plus récent,
 * et un curseur passé entre les deux l'aurait sauté pour toujours.
 */
export const FLUX_PAIE_DELAI_STABILISATION_MS = 60_000;

export const fluxPaieSchema = z
  .object({
    apres: z.string().min(1).max(200).optional(),
    limite: z.coerce.number().int().min(1).max(FLUX_PAIE_LIMITE_MAX).default(200),
  })
  .strict();

export type FluxPaieInput = z.infer<typeof fluxPaieSchema>;

export const NATURES_ELEMENT_PAIE = ['CONGE', 'PRIME'] as const;
export type NatureElementPaie = (typeof NATURES_ELEMENT_PAIE)[number];

/**
 * `INITIAL` : l'élément entre dans la paie. `CORRECTION` : il en ressort, en
 * tout ou partie — **jamais en silence** (`CA-7`), avec la référence de
 * l'élément corrigé et une quantité signée.
 */
export const SENS_ELEMENT_PAIE = ['INITIAL', 'CORRECTION'] as const;
export type SensElementPaie = (typeof SENS_ELEMENT_PAIE)[number];

/**
 * Une ligne de paie. **Le matricule est la clé, et la seule donnée
 * personnelle** : ni nom, ni adresse, ni coordonnées — le système de paie
 * les détient déjà, et « pas de données personnelles non nécessaires » est
 * une forme (`HRP-072`, `HRP-099`), pas une consigne.
 */
export interface ElementPaie {
  /** Identifiant de la ligne dans le flux : stable, citable par le tiers. */
  id: string;
  nature: NatureElementPaie;
  sens: SensElementPaie;
  /** Demande de congé ou prime d'origine — ce qu'une correction corrige. */
  reference: string;
  matricule: string;
  /** Code du type de congé ; `null` pour une prime. */
  code: string | null;
  /** Type de congé ou campagne d'évaluation de la prime. */
  libelle: string;
  /** Dates de l'absence ; `null` pour une prime. */
  debut: string | null;
  fin: string | null;
  /** Demi-journées, signées : négatives pour une correction. */
  demiJournees: number | null;
  /** Centimes, dans la devise de l'entreprise. */
  montantCentimes: number | null;
  devise: string | null;
  /** Le jour où la plateforme a acté l'élément — celui qui le range dans une période. */
  enregistreLe: string;
}

export interface ExportPaie {
  periode: { du: string; au: string; bornes: 'INCLUSES' };
  genereLe: string;
  /**
   * Les domaines dont l'offre de l'entreprise prive l'export : un module
   * fermé (`HRP-021`) ne sort pas par la paie, et le dire évite de lire un
   * fichier sans primes comme un mois sans primes.
   */
  domainesFermes: NatureElementPaie[];
  elements: ElementPaie[];
}

export interface ApercuExportPaie {
  periode: { du: string; au: string };
  domainesFermes: NatureElementPaie[];
  conges: number;
  primes: number;
  corrections: number;
  matricules: number;
}

export interface FluxPaie {
  elements: ElementPaie[];
  /** À renvoyer en `apres` ; `null` quand rien n'a été lu. */
  curseur: string | null;
  /** Faux quand une page pleine a été rendue : il reste à lire. */
  complet: boolean;
  domainesFermes: NatureElementPaie[];
}

/** Colonnes du fichier CSV, dans l'ordre. */
export const COLONNES_EXPORT_PAIE = [
  'matricule',
  'nature',
  'sens',
  'code',
  'libelle',
  'debut',
  'fin',
  'demi_journees',
  'montant_centimes',
  'devise',
  'reference',
  'enregistre_le',
  'id',
] as const;
