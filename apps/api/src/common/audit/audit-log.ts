import { createLogger } from '../logger/logger';

/**
 * Événements d'audit métier (HRP-026).
 *
 * Chaque événement part **à deux endroits** : le journal technique dédié —
 * contexte `audit`, nom stable — et, depuis `HRP-026`, la table `journal_audit`
 * dès qu'un collecteur est enregistré. Les appelants n'ont pas bougé : le
 * raccordement se fait ici, par `registerAuditSink`, et non dans les vingt
 * points d'appel d'`auth`.
 *
 * L'écriture en base est **délibérément détachée** de la requête : ces
 * événements-là ne sont pas des opérations métier transactionnelles, et une
 * base lente ne doit pas ralentir une connexion. Ce qui doit vivre et mourir
 * avec une transaction passe par `AuditService.consigner` (CA-4), pas par ici.
 *
 * **Jamais de donnée nominative ici** : des identifiants, un type d'objet, une
 * issue. Ni adresse électronique, ni nom, ni valeur de champ RH (HRP-008).
 */

const logger = createLogger('audit');

/** Noms d'événements. Stables : ils serviront de clés dans la table de `HRP-026`. */
export const AUDIT_EVENTS = {
  LOGIN_SUCCEEDED: 'auth.login.succeeded',
  LOGIN_FAILED: 'auth.login.failed',
  LOGOUT: 'auth.logout',
  PASSWORD_RESET_REQUESTED: 'auth.password_reset.requested',
  PASSWORD_RESET_COMPLETED: 'auth.password_reset.completed',
  PASSWORD_RESET_FAILED: 'auth.password_reset.failed',
  SESSIONS_REVOKED: 'auth.sessions.revoked',
  /** Verrouillage après échecs répétés (HRP-015, CA-1). */
  ACCOUNT_LOCKED: 'auth.account.locked',
  /** Configuration de MFA entamée : un secret a été remis, pas encore confirmé. */
  MFA_SETUP_STARTED: 'auth.mfa.setup_started',
  MFA_ENABLED: 'auth.mfa.enabled',
  MFA_DISABLED: 'auth.mfa.disabled',
  /** Code de secours consommé — à surveiller : il en reste un de moins (CA-4). */
  MFA_BACKUP_CODE_USED: 'auth.mfa.backup_code_used',
  MFA_CHALLENGE_FAILED: 'auth.mfa.challenge_failed',
  /** Attribution de rôle créée (HRP-016). */
  /** Invitations (HRP-023). */
  INVITATION_SENT: 'users.invitation.sent',
  INVITATION_RESENT: 'users.invitation.resent',
  INVITATION_ACCEPTED: 'users.invitation.accepted',
  /** Lien ouvert alors qu'il était expiré, déjà servi ou inconnu. */
  INVITATION_REFUSED: 'users.invitation.refused',
  ROLE_ASSIGNMENT_CREATED: 'authz.role_assignment.created',
  /** Attribution modifiée : portée élargie ou restreinte (HRP-098). */
  ROLE_ASSIGNMENT_UPDATED: 'authz.role_assignment.updated',
  ROLE_ASSIGNMENT_REVOKED: 'authz.role_assignment.revoked',
  /** Attribution refusée : portée incompatible avec le rôle (HRP-016, CA-3). */
  ROLE_ASSIGNMENT_REFUSED: 'authz.role_assignment.refused',
} as const;

export type AuditEvent = (typeof AUDIT_EVENTS)[keyof typeof AUDIT_EVENTS];

export interface AuditDetails {
  /** Entreprise concernée. `null` pour un acte d'opérateur plateforme. */
  tenantId?: string | null;
  /** Acteur, lorsqu'il est connu. Un échec de connexion n'en a pas. */
  userId?: string | undefined;
  /** Objet visé : `{ type: 'session', id }`. */
  target?: { type: string; id?: string } | undefined;
  /** Issue, pour les événements qui peuvent échouer. */
  outcome?: 'success' | 'failure' | undefined;
  /** Motif technique, en clair et en français, jamais affiché à l'utilisateur. */
  reason?: string | undefined;
}

/** Collecteur d'événements : `AuditService` s'y branche à l'amorçage. */
export type AuditSink = (event: AuditEvent, details: AuditDetails) => Promise<void>;

let sink: AuditSink | undefined;

/** Écritures en vol, pour que les tests puissent les attendre. */
const enVol = new Set<Promise<void>>();

/**
 * Branche — ou débranche, avec `undefined` — le collecteur.
 *
 * Un seul à la fois : deux collecteurs écriraient deux fois la même entrée.
 */
export function registerAuditSink(nouveau: AuditSink | undefined): void {
  sink = nouveau;
}

/**
 * Attend les écritures en vol.
 *
 * Indispensable aux tests — sans elle, une assertion sur la table courrait
 * contre une écriture non terminée — et à l'arrêt propre du processus.
 */
export async function flushAuditEvents(): Promise<void> {
  while (enVol.size > 0) {
    await Promise.allSettled([...enVol]);
  }
}

export function auditEvent(event: AuditEvent, details: AuditDetails = {}): void {
  logger.info(event, { event, ...details });

  if (!sink) return;

  // Détachée : la valeur de retour n'est pas attendue par l'appelant, et le
  // collecteur a charge de ne jamais rejeter.
  suivreEcritureAudit(sink(event, details), event);
}

/**
 * Suit une écriture d'audit **détachée** faite ailleurs qu'ici.
 *
 * Il existe des points d'appel — la garde d'autorisation (`HRP-022`) — qui
 * doivent consigner un fait sans pouvoir attendre : leur signature est
 * synchrone, et l'opération qu'ils refusent n'a pas de transaction à laquelle
 * rattacher la trace. Sans ce suivi, l'écriture resterait invisible de
 * `flushAuditEvents`, et toute assertion de test sur le journal courrait
 * contre elle.
 */
export function suivreEcritureAudit(promesse: Promise<void>, etiquette: string): void {
  const suivie = promesse
    .catch((error: unknown) => {
      logger.error("Collecteur d'audit en échec", {
        event: etiquette,
        error: (error as Error).message,
      });
    })
    .finally(() => {
      enVol.delete(suivie);
    });

  enVol.add(suivie);
}
