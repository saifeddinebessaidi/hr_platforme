import { z } from 'zod';
import { EMAIL_MAX_LENGTH } from '../auth/login.schema';
import { TENANT_SLUG_MAX_LENGTH, tenantSlugSchema } from '../auth/login.schema';

/**
 * Console opérateur — création d'une entreprise cliente (HRP-020).
 *
 * L'opérateur décrit l'entreprise et désigne son premier Propriétaire par son
 * adresse. **Il ne choisit aucun mot de passe** : le compte naît `invité` et
 * c'est le parcours d'invitation (`HRP-023`) qui en définit un. Ce n'est pas
 * un détail d'ergonomie — un mot de passe choisi par l'éditeur est un accès de
 * l'éditeur au compte de son client.
 */

/** Longueurs reprises du schéma : elles bornent la saisie avant l'aller-retour. */
export const NOM_ENTREPRISE_MAX = 200;
export const IDENTIFIANT_LEGAL_MAX = 64;

/**
 * Devise ISO 4217 et pays ISO 3166-1 alpha-2, en majuscules.
 *
 * Normalisés ici plutôt que côté API : `tn` et `TN` désignent le même pays,
 * et laisser les deux entrer en base rendrait toute comparaison douteuse.
 */
export const paysSchema = z
  .string()
  .trim()
  .length(2)
  .transform((valeur) => valeur.toUpperCase())
  .refine((valeur) => /^[A-Z]{2}$/.test(valeur), { message: 'pays ISO 3166-1 alpha-2 attendu' });

export const deviseSchema = z
  .string()
  .trim()
  .length(3)
  .transform((valeur) => valeur.toUpperCase())
  .refine((valeur) => /^[A-Z]{3}$/.test(valeur), { message: 'devise ISO 4217 attendue' });

/**
 * Fuseau IANA. Vérifié par le moteur lui-même plutôt que par une liste
 * recopiée : une liste figée se périme, `Intl` suit les mises à jour.
 */
const fuseauSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(estFuseauConnu, { message: 'fuseau IANA inconnu' });

export function estFuseauConnu(valeur: string): boolean {
  try {
    new Intl.DateTimeFormat('fr', { timeZone: valeur });
    return true;
  } catch {
    return false;
  }
}

/**
 * Identifiant d'URL proposé pour un nom d'entreprise : minuscules sans
 * accents, mots reliés par des tirets — « Médina Textile SARL » donne
 * `medina-textile-sarl`. `undefined` quand le nom ne contient ni lettre ni
 * chiffre latins (un nom en arabe, par exemple) : il faut alors le saisir.
 *
 * Écrit une fois pour l'écran, qui l'annonce, et pour l'API, qui l'applique.
 */
export function slugDepuisNom(nom: string): string | undefined {
  const slug = nom
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, TENANT_SLUG_MAX_LENGTH)
    .replace(/^-+|-+$/g, '');
  return slug.length >= 2 ? slug : undefined;
}

/** Corps de `POST /api/v1/console/entreprises`. */
export const creerEntrepriseSchema = z.object({
  nom: z.string().trim().min(1).max(NOM_ENTREPRISE_MAX),
  /**
   * Facultatif : absent ou vide, l'API le tire du nom (`slugDepuisNom`) et
   * ajoute `-2`, `-3`… s'il est déjà pris. Saisi, il est pris tel quel.
   */
  slug: z.preprocess(
    (valeur) => (typeof valeur === 'string' && valeur.trim() === '' ? undefined : valeur),
    tenantSlugSchema.optional(),
  ),
  identifiantLegal: z.string().trim().min(1).max(IDENTIFIANT_LEGAL_MAX),
  pays: paysSchema,
  fuseau: fuseauSchema,
  devise: deviseSchema,

  /** Adresse du premier Propriétaire. Aucun mot de passe n'est demandé. */
  emailProprietaire: z.email().max(EMAIL_MAX_LENGTH),

  /**
   * Confirmation explicite d'un identifiant légal déjà porté par une
   * entreprise active d'un **autre pays** (`CA-5`).
   *
   * Sans elle, la création est refusée avec l'avertissement. Un identifiant
   * légal peut légitimement se répéter d'un pays à l'autre, mais le cas est
   * assez rare pour mériter un deuxième regard — et assez fréquent pour qu'un
   * refus sec soit une impasse.
   */
  confirmerIdentifiantLegalExistant: z.boolean().default(false),
});

export type CreerEntrepriseInput = z.infer<typeof creerEntrepriseSchema>;

/**
 * Code d'avertissement renvoyé quand la confirmation manque.
 *
 * Porté par `details[].rule` de l'erreur 409, pour que l'écran distingue ce
 * cas — qui se résout en confirmant — du conflit sec qui, lui, est sans appel.
 */
export const AVERTISSEMENT_IDENTIFIANT_LEGAL = 'identifiant-legal-deja-utilise';

/** Réponse de la création. Aucune donnée RH : l'entreprise vient de naître. */
export interface EntrepriseCreee {
  id: string;
  nom: string;
  slug: string;
  /** Compte Propriétaire, au statut `invité` tant qu'il n'a pas accepté. */
  proprietaire: {
    id: string;
    email: string;
  };
  /** Invitation émise, avec son expiration en ISO 8601. */
  invitation: {
    id: string;
    expiresAt: string;
  };
}
