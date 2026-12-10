import { z } from 'zod';
import { LOGIN_PASSWORD_MAX_LENGTH } from './login.schema';

/**
 * Verrouillage après échecs répétés et double authentification (HRP-015).
 *
 * Source unique, comme pour la connexion : ce qui valide côté API est ce qui
 * type les formulaires (ADR 0002). Les seuils sont déclarés ici parce que le
 * web les énonce à l'utilisateur — « patientez 15 minutes », « 8 codes » — et
 * qu'une phrase qui contredit le serveur est pire que pas de phrase du tout.
 */

// ---------------------------------------------------------------------------
// Verrouillage (CA-1, CA-2)
// ---------------------------------------------------------------------------

/** Échecs consécutifs tolérés avant verrouillage. Le 6ᵉ essai est refusé. */
export const LOCKOUT_THRESHOLD = 5;

/**
 * Durée du verrou, et fenêtre au-delà de laquelle les échecs antérieurs sont
 * oubliés. Une seule valeur pour les deux : un compte verrouillé redevient
 * utilisable sans intervention au terme de la même fenêtre (CA-2).
 */
export const LOCKOUT_WINDOW_MINUTES = 15;

// ---------------------------------------------------------------------------
// TOTP — RFC 6238 (CA-3)
// ---------------------------------------------------------------------------

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;

/**
 * Tolérance de dérive d'horloge, en intervalles de part et d'autre.
 *
 * ±1 intervalle, soit une minute de latitude. Élargir la fenêtre multiplie
 * d'autant le nombre de codes valides à un instant donné : la commodité se
 * paie en entropie.
 */
export const TOTP_DRIFT_STEPS = 1;

/** Longueur du secret TOTP. 20 octets = 160 bits, taille native de HMAC-SHA-1. */
export const TOTP_SECRET_BYTES = 20;

/** Nom affiché par l'application d'authentification au-dessus du compte. */
export const TOTP_ISSUER = 'Plateforme RH';

// ---------------------------------------------------------------------------
// Codes de secours (CA-4)
// ---------------------------------------------------------------------------

export const MFA_BACKUP_CODE_COUNT = 8;

/**
 * Alphabet des codes de secours : 30 caractères, sans `I`, `L`, `O`, `U`, ni
 * `0` et `1`. Ces codes sont recopiés à la main depuis un papier ; un `0` lu
 * `O` transforme un secours en impasse le jour où il sert.
 */
export const BACKUP_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Deux groupes de cinq caractères, soit ~49 bits d'entropie par code. */
export const BACKUP_CODE_GROUP_LENGTH = 5;

// ---------------------------------------------------------------------------
// Épreuve de connexion
// ---------------------------------------------------------------------------

/**
 * Validité de l'épreuve ouverte entre le mot de passe accepté et le code
 * fourni. Courte à dessein : pendant ce laps, le mot de passe est déjà
 * reconnu et il ne manque qu'un facteur.
 */
export const MFA_CHALLENGE_TTL_MINUTES = 5;

/** Codes erronés tolérés sur une épreuve avant de la clore. */
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;

/** Écran de configuration, destination imposée par `CA-5`. */
export const MFA_SETUP_PATH = '/securite/double-authentification';

// ---------------------------------------------------------------------------
// Schémas
// ---------------------------------------------------------------------------

/** Code TOTP à six chiffres. */
export const totpCodeSchema = z
  .string()
  .trim()
  .regex(new RegExp(`^\\d{${TOTP_DIGITS}}$`));

/**
 * Code fourni à l'épreuve de connexion : TOTP **ou** code de secours.
 *
 * Les deux formes passent par le même champ et le même schéma permissif. Les
 * distinguer ici ferait répondre 422 à un code de secours mal recopié et 401 à
 * un TOTP faux — l'écart renseignerait sur ce que le compte possède.
 */
export const mfaCodeSchema = z.string().trim().min(TOTP_DIGITS).max(32);

export const mfaChallengeSchema = z.object({ code: mfaCodeSchema });
export type MfaChallengeInput = z.infer<typeof mfaChallengeSchema>;

/**
 * Activation : un code TOTP, jamais un code de secours — il n'en existe aucun
 * avant l'activation, et c'est précisément la preuve que l'application
 * d'authentification a bien enregistré le secret.
 */
export const mfaActivateSchema = z.object({ code: totpCodeSchema });
export type MfaActivateInput = z.infer<typeof mfaActivateSchema>;

/**
 * Désactivation : le mot de passe est redemandé.
 *
 * Retirer un facteur est l'opération que vise quiconque a pris la main sur une
 * session ouverte. La redemander coûte peu au propriétaire du compte et ferme
 * ce chemin.
 */
export const mfaDisableSchema = z.object({
  password: z.string().min(1).max(LOGIN_PASSWORD_MAX_LENGTH),
});
export type MfaDisableInput = z.infer<typeof mfaDisableSchema>;

// ---------------------------------------------------------------------------
// Réponses
// ---------------------------------------------------------------------------

/**
 * Amorce de configuration. Le secret n'est renvoyé **qu'ici**, et uniquement
 * tant que la MFA n'est pas confirmée : une fois activée, aucun endpoint ne le
 * ressort.
 */
export interface MfaSetupResponse {
  /** Secret en base32, pour saisie manuelle. */
  secret: string;
  /** URI `otpauth://`, pour le code à photographier. */
  otpauth: string;
}

/** Codes de secours, **affichés une seule fois** (CA-4). */
export interface MfaActivationResponse {
  codesDeSecours: readonly string[];
}

export interface MfaStatusResponse {
  active: boolean;
  /** La politique d'entreprise l'impose pour l'un des rôles de l'utilisateur (CA-5). */
  obligatoire: boolean;
  /** Codes de secours encore utilisables. */
  codesDeSecoursRestants: number;
}
