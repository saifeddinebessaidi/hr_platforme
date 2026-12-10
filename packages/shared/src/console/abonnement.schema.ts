/**
 * Console opérateur — statut d'exploitation et offre d'abonnement (HRP-021).
 *
 * Deux leviers, et une règle commune : **rien ne s'efface**. Une suspension
 * ferme la porte, une offre réduite interdit d'en créer davantage ; ni l'une
 * ni l'autre ne supprime une ligne. C'est ce qui distingue ce ticket d'une
 * résiliation, et ce qui permet à une réactivation de rendre l'entreprise
 * exactement telle qu'elle était.
 */

import { z } from 'zod';
import { DOMAINS, permissionDomain, type Domain, type Permission } from '../auth/permissions';
import type { TenantStatus } from './entreprises.schema';
import type { HebergementEntreprise } from './hebergement';

// ---------------------------------------------------------------------------
// Modules
// ---------------------------------------------------------------------------

/**
 * Modules activables, désignés par le **domaine de permissions** qu'ils
 * ouvrent.
 *
 * Ce n'est pas une coïncidence de nommage mais la façon dont la vérification
 * tient sans liste à maintenir : une permission porte son domaine dans son
 * premier segment (`conges.demande.valider`), donc tout endpoint déclare déjà,
 * sans le savoir, le module dont il relève. Un module ajouté demain n'a rien à
 * recenser — il suffit qu'il ait son domaine.
 *
 * Le socle (`moi`, `organisation`, `employes`, `administration`, `securite`)
 * n'est **pas** activable : une entreprise sans annuaire ni administration des
 * comptes n'est pas une entreprise à offre réduite, c'est une entreprise qui
 * ne peut plus être exploitée. Le vendre séparément serait vendre le droit de
 * se connecter.
 */
export const MODULES_OPTIONNELS = [
  DOMAINS.CONGES,
  DOMAINS.PERFORMANCE,
  DOMAINS.POSTES,
  DOMAINS.PRIMES,
  DOMAINS.RAPPORTS,
] as const;

export type ModuleOptionnel = (typeof MODULES_OPTIONNELS)[number];

const MODULES_OPTIONNELS_SET: ReadonlySet<string> = new Set<string>(MODULES_OPTIONNELS);

export const moduleOptionnelSchema = z.enum(MODULES_OPTIONNELS);

/** Vrai si ce domaine est vendu séparément, et donc susceptible d'être fermé. */
export function estModuleOptionnel(domaine: Domain | string): domaine is ModuleOptionnel {
  return MODULES_OPTIONNELS_SET.has(domaine);
}

/**
 * Module dont dépend une permission, ou `null` si elle relève du socle.
 *
 * Appelé par la garde d'autorisation à chaque requête : elle sait déjà quelle
 * permission l'endpoint exige, et cette fonction suffit à savoir si l'offre de
 * l'entreprise l'ouvre.
 */
export function moduleRequisPour(permission: Permission): ModuleOptionnel | null {
  const domaine = permissionDomain(permission);
  return estModuleOptionnel(domaine) ? domaine : null;
}

/**
 * Offre par défaut d'une entreprise qui vient de naître : tout est ouvert.
 *
 * Le défaut ouvert est volontaire. Un client créé avec des modules fermés
 * découvrirait des écrans vides sans savoir pourquoi, et l'opérateur aurait à
 * se souvenir d'ouvrir ce qu'il a vendu. Fermer est un acte explicite, tracé
 * et motivé ; ouvrir ne doit pas être une condition de bon fonctionnement.
 */
export const MODULES_PAR_DEFAUT: readonly ModuleOptionnel[] = [...MODULES_OPTIONNELS];

// ---------------------------------------------------------------------------
// Limite d'effectif
// ---------------------------------------------------------------------------

/**
 * Plafond d'employés actifs. `null` = sans limite.
 *
 * `null` plutôt qu'un très grand nombre : « pas de plafond » et « un plafond
 * d'un million » ne sont pas la même promesse commerciale, et seule la
 * première se lit sans se demander d'où sort la valeur.
 */
export const MAX_EMPLOYES_PLAFOND = 100_000;

/**
 * La création d'un employé actif de plus est-elle refusée (`CA-4`) ?
 *
 * Pure, et volontairement indépendante de toute table : l'effectif est compté
 * par l'appelant, qui seul sait ce qu'« actif » veut dire chez lui. Elle est
 * exprimée comme un refus, et non comme une autorisation, pour que l'oubli
 * d'appel ne puisse pas se lire comme un feu vert.
 */
export function limiteEmployesAtteinte(
  maxEmployes: number | null,
  employesActifs: number,
): boolean {
  if (maxEmployes === null) return false;
  return employesActifs >= maxEmployes;
}

/** Code porté par `details[].rule` quand la limite refuse une création. */
export const LIMITE_EMPLOYES_ATTEINTE = 'limite-employes-atteinte';

// ---------------------------------------------------------------------------
// Corps des requêtes
// ---------------------------------------------------------------------------

/**
 * Motif obligatoire (`CA-5`).
 *
 * Une longueur minimale réelle, pas `min(1)` : un motif d'un caractère est un
 * champ rempli pour passer la validation, et c'est exactement ce que `CA-5`
 * cherche à éviter. Six mois plus tard, « x » et l'absence de motif
 * renseignent autant.
 */
export const MOTIF_MIN = 10;
export const MOTIF_MAX = 500;

export const motifSchema = z.string().trim().min(MOTIF_MIN).max(MOTIF_MAX);

/**
 * Changement de statut.
 *
 * `ARCHIVED` est absent du schéma : l'archivage définitif et la purge sont
 * hors périmètre du ticket, et un état dont rien ne sait sortir n'a pas sa
 * place derrière un bouton tant que la sortie n'existe pas.
 */
export const changerStatutSchema = z.object({
  statut: z.enum(['ACTIVE', 'SUSPENDED']),
  motif: motifSchema,
});

export type ChangerStatutInput = z.infer<typeof changerStatutSchema>;

/**
 * Changement d'offre.
 *
 * Abaisser le plafond sous l'effectif courant est **autorisé** : c'est la
 * situation normale d'un client qui passe à une offre inférieure en fin de
 * contrat. La limite interdit de créer, elle ne supprime rien — la règle de
 * tout ce ticket.
 */
export const changerOffreSchema = z.object({
  maxEmployes: z.int().min(1).max(MAX_EMPLOYES_PLAFOND).nullable(),
  modulesActifs: z.array(moduleOptionnelSchema),
  motif: motifSchema,
});

export type ChangerOffreInput = z.infer<typeof changerOffreSchema>;

// ---------------------------------------------------------------------------
// Fiche d'entreprise (écran `OPS-CMP-003`)
// ---------------------------------------------------------------------------

/** Offre souscrite, telle que la console l'affiche et la modifie. */
export interface OffreEntreprise {
  /** `null` : sans plafond. */
  maxEmployes: number | null;
  modulesActifs: readonly ModuleOptionnel[];
}

/**
 * Fiche d'exploitation d'une entreprise.
 *
 * Même règle que la liste de `HRP-019` : aucun champ ne désigne une personne.
 * Le motif y figure parce qu'il est l'acte de l'opérateur, pas une donnée du
 * client.
 */
export interface EntrepriseFiche {
  id: string;
  nom: string;
  slug: string;
  identifiantLegal: string;
  pays: string;
  devise: string;
  fuseau: string;
  statut: TenantStatus;
  /** Motif du dernier changement de statut, et sa date. Nuls tant qu'il n'y en a pas eu. */
  motifStatut: string | null;
  statutChangeLe: string | null;
  offre: OffreEntreprise;
  utilisateursActifs: number;
  creeLe: string;
  /** Base partagée ou dédiée (`HRP-136`, `CA-7`). */
  hebergement: HebergementEntreprise;
}

/** Champs exacts de la fiche, figés — voir `CHAMPS_ENTREPRISE_CONSOLE`. */
export const CHAMPS_ENTREPRISE_FICHE: readonly (keyof EntrepriseFiche)[] = [
  'id',
  'nom',
  'slug',
  'identifiantLegal',
  'pays',
  'devise',
  'fuseau',
  'statut',
  'motifStatut',
  'statutChangeLe',
  'offre',
  'utilisateursActifs',
  'creeLe',
  'hebergement',
];

/** Statuts que la console sait atteindre depuis l'écran (`OPS-CMP-003`). */
export const STATUTS_PILOTABLES: readonly TenantStatus[] = ['ACTIVE', 'SUSPENDED'];

/**
 * Identifiant d'entreprise en paramètre de route.
 *
 * Validé plutôt que passé tel quel : une chaîne qui n'est pas un UUID
 * atteindrait une colonne `uuid` et en reviendrait en erreur de base — un 500
 * là où la réponse juste est « cette entreprise n'existe pas ».
 */
export const idEntrepriseSchema = z.uuid();
