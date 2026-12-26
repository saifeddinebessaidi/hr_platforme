/**
 * Structure organisationnelle : sites, départements, grades (HRP-033).
 *
 * Source unique : ce qui valide côté API type les formulaires de l'écran
 * `CFG-SET-001` (`HRP-034`). Les trois entités partagent un code stable, un
 * libellé et un cycle de vie à deux états — elles ne se suppriment pas dès
 * qu'elles sont citées quelque part, elles s'archivent.
 */

import { z } from 'zod';
import { estFuseauConnu, paysSchema } from '../console/creation.schema';

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/** États d'une entité de référence. Miroir de l'énumération PostgreSQL. */
export const STRUCTURE_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;

export type StructureStatut = (typeof STRUCTURE_STATUSES)[number];

export const structureStatutSchema = z.enum(STRUCTURE_STATUSES);

export const CODE_STRUCTURE_MAX = 32;
export const NOM_STRUCTURE_MAX = 120;

/**
 * Code stable dans l'entreprise.
 *
 * Normalisé en majuscules : `tunis` et `TUNIS` désignent le même site, et
 * laisser les deux entrer en base donnerait deux lignes là où l'unicité
 * `(tenant_id, code)` croit n'en garder qu'une. C'est aussi par lui que
 * l'import CSV (`HRP-047`) désignera site, département et grade.
 */
export const codeStructureSchema = z
  .string()
  .trim()
  .min(1)
  .max(CODE_STRUCTURE_MAX)
  .transform((valeur) => valeur.toUpperCase())
  .refine((valeur) => /^[A-Z0-9][A-Z0-9_-]*$/.test(valeur), {
    message: 'lettres, chiffres, tiret et souligné ; commence par une lettre ou un chiffre',
  });

/**
 * Code à la création : **facultatif, et attribué par le serveur** quand il est
 * absent — c'est ce que fait l'interface, où il se lit sans se saisir. Il reste
 * accepté pour les chemins qui apportent leur propre référence (import CSV,
 * reprise de données).
 */
export const codeFacultatifSchema = codeStructureSchema.optional();

/** Préfixe des codes attribués, par nature. Le rang suit, sur trois chiffres. */
export const PREFIXES_CODE = {
  SITE: 'SITE',
  DEPARTEMENT: 'DEP',
  EQUIPE: 'EQU',
  ROLE_RH: 'ROLE',
  GRADE: 'GRA',
  TYPE_CONGE: 'CNG',
  CALENDRIER: 'CAL',
  EMPLOYE: 'EMP',
} as const;

export type NatureCode = keyof typeof PREFIXES_CODE;

/** Ce que rend `…/prochain-code` : une annonce, pas une réservation. */
export interface ProchainCode {
  code: string;
}

/**
 * Le prochain code libre d'une série : le plus grand rang attribué, plus un.
 *
 * Le plus grand et non le premier trou : reprendre le code d'une ligne
 * supprimée ferait désigner deux choses par la même référence.
 */
export function prochainCode(prefixe: string, existants: readonly string[]): string {
  const forme = new RegExp(`^${prefixe}-(\\d{1,9})$`);
  let rang = 0;
  for (const code of existants) {
    const trouve = forme.exec(code);
    if (trouve) rang = Math.max(rang, Number(trouve[1]));
  }
  return `${prefixe}-${String(rang + 1).padStart(3, '0')}`;
}

/**
 * Deux libellés désignent-ils la même chose ? Accents, casse et espaces
 * indifférents : « tech » et « Tech » sont un doublon, pas deux départements.
 */
export function cleLibelle(libelle: string): string {
  return libelle.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export const nomStructureSchema = z.string().trim().min(1).max(NOM_STRUCTURE_MAX);

const identifiantSchema = z.uuid();

/**
 * Fuseau IANA, **obligatoire** sur un site (`CA-4`).
 *
 * Vérifié par le moteur plutôt que par une liste recopiée : une liste figée se
 * périme, `Intl` suit les mises à jour.
 */
export const fuseauSiteSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(estFuseauConnu, { message: 'fuseau IANA inconnu' });

/**
 * Montant décimal, transporté en **chaîne**.
 *
 * Jamais un nombre JavaScript : `0.1 + 0.2` ne fait pas `0.3`, et une
 * fourchette salariale qui dérive au centième au fil des allers-retours n'est
 * plus une fourchette. La base stocke du `numeric(14,2)` ; le contrat
 * transporte ce que la base accepte.
 */
export const montantSchema = z
  .string()
  .trim()
  .refine((valeur) => /^\d{1,12}(\.\d{1,2})?$/.test(valeur), {
    message: 'montant décimal positif, deux décimales au plus',
  });

// ---------------------------------------------------------------------------
// Sites
// ---------------------------------------------------------------------------

export const creerSiteSchema = z.object({
  code: codeFacultatifSchema,
  nom: nomStructureSchema,
  pays: paysSchema,
  ville: z.string().trim().min(1).max(NOM_STRUCTURE_MAX),
  fuseau: fuseauSiteSchema,
  /**
   * **Code** du calendrier de jours fériés applicable (`HRP-056`, CA-3).
   *
   * Un code et non un identifiant : c'est la référence stable d'une entité de
   * référence, celle que l'import CSV (`HRP-047`) et les fichiers de reprise
   * citent déjà pour le site, le département et le grade. Le service le
   * résout en calendrier et refuse un code inconnu — l'écran de `HRP-057`
   * donnera la liste.
   */
  calendrierJoursFeries: codeStructureSchema.nullish(),
});

export type CreerSiteInput = z.infer<typeof creerSiteSchema>;

/**
 * Modification partielle.
 *
 * Le **code n'y figure pas** : il est la référence stable que portent les
 * dossiers employés et les fichiers d'import. Le renommer après coup
 * délierait silencieusement ce qui le cite ; le libellé, lui, se corrige.
 */
export const modifierSiteSchema = creerSiteSchema.omit({ code: true }).partial();

export type ModifierSiteInput = z.infer<typeof modifierSiteSchema>;

export interface SiteFiche {
  id: string;
  code: string;
  nom: string;
  pays: string;
  ville: string;
  fuseau: string;
  /** Code du calendrier de jours fériés rattaché, s'il y en a un. */
  calendrierJoursFeries: string | null;
  statut: StructureStatut;
}

// ---------------------------------------------------------------------------
// Départements
// ---------------------------------------------------------------------------

export const creerDepartementSchema = z.object({
  code: codeFacultatifSchema,
  nom: nomStructureSchema,
  /** Département parent. Absent : le département est une racine. */
  parentId: identifiantSchema.nullish(),
});

export type CreerDepartementInput = z.infer<typeof creerDepartementSchema>;

/**
 * `parentId` reste modifiable — réorganiser est l'usage même de l'écran — et
 * c'est le seul champ dont le changement peut refermer la hiérarchie sur
 * elle-même (`CA-1`).
 */
export const modifierDepartementSchema = creerDepartementSchema.omit({ code: true }).partial();

export type ModifierDepartementInput = z.infer<typeof modifierDepartementSchema>;

export interface DepartementFiche {
  id: string;
  code: string;
  nom: string;
  parentId: string | null;
  /** Employé responsable. Toujours `null` tant que `HRP-036` n'existe pas. */
  responsableEmployeId: string | null;
  statut: StructureStatut;
}

// ---------------------------------------------------------------------------
// Équipes et rôles RH — département → équipe → rôle
// ---------------------------------------------------------------------------

export const creerEquipeSchema = z.object({
  code: codeFacultatifSchema,
  nom: nomStructureSchema,
  departementId: identifiantSchema,
});

export type CreerEquipeInput = z.infer<typeof creerEquipeSchema>;

export const creerRoleRhSchema = z.object({
  code: codeFacultatifSchema,
  nom: nomStructureSchema,
  equipeId: identifiantSchema,
});

export type CreerRoleRhInput = z.infer<typeof creerRoleRhSchema>;

/**
 * Seul le nom se corrige : déplacer une équipe d'un département à l'autre
 * déplacerait d'un coup tous ses membres, sans passer par leurs dossiers.
 */
export const renommerStructureSchema = z.object({ nom: nomStructureSchema }).strict();

export type RenommerStructureInput = z.infer<typeof renommerStructureSchema>;

export interface EquipeFiche {
  id: string;
  code: string;
  nom: string;
  departementId: string;
  statut: StructureStatut;
}

export interface RoleRhFiche {
  id: string;
  code: string;
  nom: string;
  equipeId: string;
  statut: StructureStatut;
}

// ---------------------------------------------------------------------------
// Grades
// ---------------------------------------------------------------------------

/**
 * Rang du grade, unique dans l'entreprise. Borné : il range des grades, il ne
 * compte rien.
 */
export const NIVEAU_GRADE_MIN = 1;
export const NIVEAU_GRADE_MAX = 999;

export const creerGradeSchema = z
  .object({
    code: codeFacultatifSchema,
    nom: nomStructureSchema,
    /** Rang du grade. Absent : à la suite des grades existants. */
    niveau: z.int().min(NIVEAU_GRADE_MIN).max(NIVEAU_GRADE_MAX).optional(),
    salaireMin: montantSchema.optional(),
    salaireMax: montantSchema.optional(),
  })
  .refine(
    ({ salaireMin, salaireMax }) =>
      salaireMin === undefined ||
      salaireMax === undefined ||
      Number(salaireMin) <= Number(salaireMax),
    { path: ['salaireMax'], message: 'le haut de la fourchette ne peut pas être sous le bas' },
  );

export type CreerGradeInput = z.infer<typeof creerGradeSchema>;

export const modifierGradeSchema = z
  .object({
    nom: nomStructureSchema.optional(),
    niveau: z.int().min(NIVEAU_GRADE_MIN).max(NIVEAU_GRADE_MAX).optional(),
    salaireMin: montantSchema.nullish(),
    salaireMax: montantSchema.nullish(),
  })
  .refine(
    ({ salaireMin, salaireMax }) =>
      salaireMin == null || salaireMax == null || Number(salaireMin) <= Number(salaireMax),
    { path: ['salaireMax'], message: 'le haut de la fourchette ne peut pas être sous le bas' },
  );

export type ModifierGradeInput = z.infer<typeof modifierGradeSchema>;

export interface GradeFiche {
  id: string;
  code: string;
  nom: string;
  niveau: number;
  /** Fourchette facultative, et de lecture restreinte (`employes.salaire.consulter`). */
  salaireMin: string | null;
  salaireMax: string | null;
  statut: StructureStatut;
}

// ---------------------------------------------------------------------------
// Lecture — HRP-034
// ---------------------------------------------------------------------------

/** Identifiant d'une ligne de structure, en paramètre de route. */
export const idStructureSchema = z.uuid();

/**
 * Filtre de liste.
 *
 * Les archivés sont **masqués par défaut** et retrouvés sur demande (`CA-2`) :
 * une liste de saisie qui propose des lignes hors d'usage fait saisir des
 * rattachements qu'il faudra corriger.
 */
export const structureQuerySchema = z.object({
  inclureArchives: z
    .union([z.boolean(), z.literal('true'), z.literal('false')])
    .transform((valeur) => valeur === true || valeur === 'true')
    .optional(),
});

export type StructureQuery = z.infer<typeof structureQuerySchema>;

/** Corps d'un changement de statut : archiver, ou remettre en service. */
export const changerStatutStructureSchema = z.object({ statut: structureStatutSchema });

export type ChangerStatutStructureInput = z.infer<typeof changerStatutStructureSchema>;

/** Ce que porte un département au moment de l'archiver (`CA-3`). */
export interface EffectifDepartement {
  /** Employés rattachés. Vaut 0 tant que `HRP-036` n'existe pas. */
  employes: number;
  /** Équipes rattachées, archivées comprises. */
  equipes: number;
  /** Sous-départements, archivés compris. */
  sousDepartements: number;
}

/**
 * Masque la fourchette salariale d'un grade pour qui n'a pas le droit de la
 * lire.
 *
 * Fonction **pure**, appliquée à la lecture et jamais à l'écriture — même
 * règle que le journal d'audit (`HRP-026`, CA-3) : le grade garde sa
 * fourchette en base, seule la réponse la perd. Rendre `null` plutôt qu'un
 * marqueur : ici le contrat dit « pas de fourchette connue », et un écran qui
 * recevrait `•••` dans un champ numérique ne saurait qu'en faire.
 */
export function masquerFourchette(grade: GradeFiche, peutLire: boolean): GradeFiche {
  if (peutLire) return grade;
  return { ...grade, salaireMin: null, salaireMax: null };
}

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

/**
 * Codes portés par `details[].rule` des refus 409, pour que l'écran de
 * `HRP-034` dise *pourquoi* sans analyser une phrase.
 */
export const REFUS_STRUCTURE = {
  /** Le parent demandé refermerait la hiérarchie sur elle-même (`CA-1`). */
  BOUCLE_DEPARTEMENT: 'departement-boucle',
  /** L'entité est citée ailleurs : elle s'archive, elle ne se supprime pas (`CA-2`). */
  ENTITE_REFERENCEE: 'structure-referencee',
  /** Le code est déjà porté dans cette entreprise. */
  CODE_EN_DOUBLE: 'structure-code-en-double',
  /** Le rang est déjà occupé par un autre grade. */
  NIVEAU_EN_DOUBLE: 'grade-niveau-en-double',
  /** Une ligne de même nom existe déjà au même endroit, archivées comprises. */
  NOM_EN_DOUBLE: 'structure-nom-en-double',
  /** L'équipe ou le rôle s'ajouterait sous une ligne archivée. */
  PARENT_ARCHIVE: 'structure-parent-archive',
} as const;
