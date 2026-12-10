import { z } from 'zod';
import { EMAIL_MAX_LENGTH } from './login.schema';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './password-reset.schema';
import { scopeSchema } from './assignment.schema';

/**
 * Invitation d'un utilisateur et acceptation (HRP-023).
 *
 * Source unique : ce qui valide côté API type le formulaire d'invitation et
 * l'écran d'acceptation (ADR 0002).
 */

/** Validité d'un lien d'invitation. Sept jours, `CA-3`. */
export const INVITATION_TTL_DAYS = 7;
export const INVITATION_TTL_MS = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;

/** Longueur du jeton en base64url — 32 octets d'entropie, comme la réinitialisation. */
export const INVITATION_TOKEN_LENGTH = 43;

/** Invitations envoyées en une fois. Le lot sert l'import CSV de `HRP-047`. */
export const INVITATIONS_MAX_PAR_LOT = 200;

/** Un rôle proposé à l'invité, avec sa portée. */
export const roleProposeSchema = z.object({
  code: z.string().min(1).max(64),
  /** Omise, la portée par défaut du rôle s'applique. */
  scope: scopeSchema.optional(),
  scopeRef: z.uuid().nullish(),
});

export type RoleProposeInput = z.infer<typeof roleProposeSchema>;

export const invitationSchema = z.object({
  email: z.email().max(EMAIL_MAX_LENGTH),
  /**
   * Rôles attribués dès la création du compte (`CA-1`).
   *
   * Peut être vide : tout compte actif détient le rôle Employé implicite
   * (`HRP-016`, CA-4), et une invitation sans rôle explicite est donc une
   * invitation de salarié — le cas le plus courant, pas une erreur de saisie.
   */
  roles: z.array(roleProposeSchema).max(20).default([]),
});

export type InvitationInput = z.infer<typeof invitationSchema>;

/**
 * Corps de `POST /api/v1/utilisateurs/invitations`.
 *
 * Toujours un **lot**, même pour une seule adresse : l'import CSV de
 * `HRP-047` en enverra deux cents d'un coup, et deux endpoints — un pour
 * l'unité, un pour la masse — divergeraient à la première règle ajoutée.
 */
export const inviterSchema = z.object({
  invitations: z.array(invitationSchema).min(1).max(INVITATIONS_MAX_PAR_LOT),
});

export type InviterInput = z.infer<typeof inviterSchema>;

/** Corps de `POST /api/v1/auth/invitation/accepter`. */
export const accepterInvitationSchema = z.object({
  jeton: z.string().min(1).max(128),
  motDePasse: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
});

export type AccepterInvitationInput = z.infer<typeof accepterInvitationSchema>;

/** Pourquoi une adresse du lot n'a pas été invitée. */
export type RefusInvitation =
  /** `CA-5` : un compte actif porte déjà cette adresse dans l'entreprise. */
  | 'compte-actif-existant'
  /** Un rôle demandé n'existe pas dans l'entreprise. */
  | 'role-inconnu'
  /** La portée demandée est incompatible avec le rôle (`HRP-016`, CA-3). */
  | 'portee-refusee';

export interface InvitationEnvoyee {
  id: string;
  email: string;
  /** Expiration du lien, ISO 8601. */
  expiresAt: string;
}

export interface InvitationRefusee {
  email: string;
  raison: RefusInvitation;
}

/**
 * Réponse de l'envoi d'un lot.
 *
 * Le lot n'échoue **pas** en bloc sur une adresse refusée : deux cents lignes
 * d'un import CSV ne doivent pas être perdues parce que la troisième désigne
 * un collègue déjà inscrit. Chaque refus est nommé, l'appelant décide.
 */
export interface InvitationsResponse {
  envoyees: InvitationEnvoyee[];
  refusees: InvitationRefusee[];
}

/** Réponse de l'acceptation : la session est ouverte dans la foulée (`CA-2`). */
export interface AcceptationResponse {
  statut: 'session';
  /** Destination décidée par le serveur, jamais par le navigateur (`HRP-013`). */
  destination: string;
}
