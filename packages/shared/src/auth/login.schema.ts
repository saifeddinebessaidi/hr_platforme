import { z } from 'zod';

/**
 * Schémas de la connexion (HRP-013).
 *
 * Source unique : ce schéma valide le corps côté API (`ZodValidationPipe`) et
 * type le formulaire côté web. Une divergence entre les deux est donc
 * impossible par construction (ADR 0002).
 */

/** Longueur maximale d'une adresse électronique, RFC 5321. */
export const EMAIL_MAX_LENGTH = 320;

/**
 * Borne haute du mot de passe accepté à la connexion.
 *
 * Elle doit rester identique à `PASSWORD_MAX_LENGTH` côté API : Argon2 hache
 * l'entrée entière, une chaîne de plusieurs mégaoctets serait un déni de
 * service bon marché.
 */
export const LOGIN_PASSWORD_MAX_LENGTH = 256;

/** Un slug d'entreprise : minuscules, chiffres, tirets simples, sans bord. */
export const TENANT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const TENANT_SLUG_MAX_LENGTH = 63;

export const tenantSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(TENANT_SLUG_MAX_LENGTH)
  .regex(TENANT_SLUG_PATTERN);

/**
 * Corps de `POST /api/v1/auth/login`.
 *
 * `entreprise` est facultatif : en production le slug vient du sous-domaine,
 * en développement local — où tout tient sur `localhost` — il est fourni
 * explicitement. Son absence désigne un compte opérateur plateforme, qui
 * n'appartient à aucune entreprise (`HRP-022`).
 *
 * Le mot de passe n'est **pas** confronté ici à la politique de composition :
 * la refuser au formulaire de connexion renseignerait un attaquant sur les
 * règles en vigueur, et empêcherait un compte créé avant un durcissement de
 * se connecter pour le corriger.
 */
export const loginSchema = z.object({
  entreprise: tenantSlugSchema.optional(),
  email: z.email().max(EMAIL_MAX_LENGTH),
  password: z.string().min(1).max(LOGIN_PASSWORD_MAX_LENGTH),
});

export type LoginInput = z.infer<typeof loginSchema>;

/**
 * Issue d'une tentative de connexion.
 *
 * `session` : la session est ouverte, le cookie est posé.
 * `mfa-requise` : le mot de passe est reconnu mais aucune session n'est
 * ouverte — il manque le second facteur (`HRP-015`, CA-3).
 */
export const LOGIN_STATUS = {
  SESSION: 'session',
  MFA_REQUISE: 'mfa-requise',
} as const;

export type LoginStatus = (typeof LOGIN_STATUS)[keyof typeof LOGIN_STATUS];

/**
 * Réponse de connexion. Elle ne porte **aucune** donnée nominative : le jeton
 * part dans un cookie `httpOnly`, et la destination est un chemin, pas un rôle
 * — le navigateur n'a pas à connaître la matrice d'autorisation.
 *
 * L'union est volontaire : le web ne peut pas lire `destination` sans avoir
 * d'abord constaté que la session existe. Une connexion en attente de second
 * facteur qui redirigerait quand même vers le tableau de bord serait une
 * MFA décorative.
 */
export type LoginResponse =
  | { statut: typeof LOGIN_STATUS.SESSION; destination: string }
  | { statut: typeof LOGIN_STATUS.MFA_REQUISE };

/** Réponse de l'épreuve de second facteur : une session, donc une destination. */
export interface SessionResponse {
  destination: string;
}
