import { z } from 'zod';
import { EMAIL_MAX_LENGTH, tenantSlugSchema } from './login.schema';

/**
 * Schémas de la récupération de mot de passe (HRP-014).
 *
 * Source unique, comme pour la connexion : ce qui valide côté API est ce qui
 * type le formulaire côté web (ADR 0002).
 */

/** Validité d'un lien de réinitialisation. */
export const RESET_TOKEN_TTL_MINUTES = 60;

/** Longueur du jeton en base64url — 32 octets d'entropie. */
export const RESET_TOKEN_LENGTH = 43;

/**
 * Corps de `POST /api/v1/auth/password/forgot`.
 *
 * `entreprise` suit la même règle qu'à la connexion : sous-domaine en
 * production, champ explicite en local, absence = compte opérateur.
 */
export const forgotPasswordSchema = z.object({
  entreprise: tenantSlugSchema.optional(),
  email: z.email().max(EMAIL_MAX_LENGTH),
});

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

/**
 * Longueur minimale d'un mot de passe, reprise de la politique serveur.
 *
 * Elle est déclarée ici **aussi** pour que le formulaire puisse la dire avant
 * l'aller-retour. Contrairement à l'écran de connexion, la rappeler ne
 * renseigne personne : il faut déjà détenir un lien valide pour arriver là.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

/** Corps de `POST /api/v1/auth/password/reset`. */
export const resetPasswordSchema = z.object({
  token: z.string().min(1).max(128),
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
});

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
