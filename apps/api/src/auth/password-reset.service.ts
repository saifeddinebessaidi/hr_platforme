import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ERROR_CODES, RESET_TOKEN_TTL_MINUTES } from '@hrp/shared';
import { AUDIT_EVENTS, auditEvent } from '../common/audit/audit-log';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { maskEmail } from '../common/logger/redact';
import { FixedWindowCounter } from '../common/rate-limit/fixed-window';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { getEnv } from '../config/env';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { normalise } from './auth.service';
import { prenomProvisoire } from './prenom-provisoire';
import { PasswordService } from './password.service';
import { SessionService, hashToken } from './session.service';
import { TenantResolverService, type TenantCible } from './tenant-resolver.service';

const logger = createLogger('auth');

export { prenomProvisoire };

/**
 * Récupération de mot de passe (HRP-014).
 *
 * Le fil conducteur est le même qu'à la connexion : **la réponse ne dit jamais
 * si un compte existe**. Sans cela, le formulaire de mot de passe oublié
 * devient l'outil d'énumération des salariés d'une entreprise — plus commode
 * encore que la connexion, puisqu'il ne demande aucun mot de passe.
 */

/** Demandes tolérées par compte visé sur la fenêtre (CA-5). */
export const RESET_REQUESTS_PER_WINDOW = 3;
export const RESET_WINDOW_MS = 15 * 60 * 1000;

export const RESET_TOKEN_TTL_MS = RESET_TOKEN_TTL_MINUTES * 60 * 1000;

export interface ForgotInput {
  cible: TenantCible;
  email: string;
}

@Injectable()
export class PasswordResetService {
  private readonly demandes = new FixedWindowCounter(RESET_WINDOW_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly mail: MailService,
  ) {}

  /** Vide le compteur de demandes. Réservé aux tests et au déblocage administratif. */
  clearRateLimit(): void {
    this.demandes.clearAll();
  }

  /**
   * Demande de réinitialisation.
   *
   * Ne rend **jamais** d'information sur l'existence du compte, et ne lève
   * jamais : l'appelant répond la même chose dans tous les cas (CA-1).
   */
  async requestReset({ cible, email }: ForgotInput, now: Date = new Date()): Promise<void> {
    const adresse = normalise(email);
    const tenantId = TenantResolverService.tenantIdPour(cible);
    const slug = TenantResolverService.slugPour(cible);

    // CA-5 : au-delà du quota, la demande est ignorée **silencieusement**.
    // Un 429 dirait à un attaquant qu'il a trouvé un compte digne d'être
    // protégé ; ici, rien ne distingue le refus du cas nominal.
    const demandes = this.demandes.hit(`reset:${slug ?? '-'}:${adresse}`, now.getTime());
    if (demandes > RESET_REQUESTS_PER_WINDOW) {
      logger.warn('Demande de réinitialisation ignorée — quota atteint', { tenantId });
      return;
    }

    const user = await runWithoutTenant('recherche du compte à réinitialiser', () =>
      this.prisma.db.user.findFirst({
        where: { tenantId, email: adresse },
        select: { id: true, email: true, status: true, tenantId: true },
      }),
    );

    // Compte inconnu, ou désactivé : aucun courriel n'est envoyé, et la
    // réponse de l'appelant est la même que pour un compte actif (CA-1).
    if (!user || user.status === 'DISABLED') {
      logger.info('Demande de réinitialisation sans effet', {
        tenantId,
        raison: !user ? 'compte-inconnu' : 'compte-desactive',
      });
      return;
    }

    const token = await this.emettreJeton(user.id, now);

    await this.mail.enqueue({
      tenantId: user.tenantId,
      recipient: user.email,
      template: 'reinitialisation-mot-de-passe',
      vars: {
        prenom: prenomProvisoire(user.email),
        lien: lienDeReinitialisation(token),
        minutes: RESET_TOKEN_TTL_MINUTES,
      },
    });

    auditEvent(AUDIT_EVENTS.PASSWORD_RESET_REQUESTED, {
      tenantId: user.tenantId,
      userId: user.id,
      target: { type: 'password_reset_token' },
      outcome: 'success',
    });

    logger.info('Lien de réinitialisation envoyé', {
      tenantId: user.tenantId,
      userId: user.id,
      destinataireMasque: maskEmail(user.email),
    });
  }

  /**
   * Réinitialisation **déclenchée par un administrateur** (HRP-024, CA-5).
   *
   * Trois différences avec la demande de l'utilisateur lui-même, et chacune a
   * sa raison :
   *
   *  • aucun quota — le quota de `requestReset` protège un formulaire public
   *    contre l'énumération de comptes ; ici l'appelant est authentifié,
   *    autorisé et tracé, et le brider ferait échouer une journée d'arrivées ;
   *  • aucun silence — l'administrateur doit savoir que le courriel est parti,
   *    alors que l'anonymat de `CA-1` protège quelqu'un qui n'est pas connecté ;
   *  • **aucun mot de passe rendu** : l'administrateur ouvre la porte, il
   *    n'entre pas. Un mot de passe provisoire affiché à l'écran est un accès
   *    de l'administrateur au compte de son collègue, et il finit toujours
   *    dans un message instantané.
   *
   * Les sessions ouvertes ne sont pas fermées ici : une réinitialisation
   * n'est pas une révocation, et confondre les deux priverait d'un geste —
   * la désactivation (`HRP-025`) — qui doit rester distinct et explicite.
   */
  async forcerPour(
    userId: string,
    email: string,
    tenantId: string,
    now: Date = new Date(),
  ): Promise<void> {
    const token = await this.emettreJeton(userId, now);

    await this.mail.enqueue({
      tenantId,
      recipient: email,
      template: 'reinitialisation-mot-de-passe',
      vars: {
        prenom: prenomProvisoire(email),
        lien: lienDeReinitialisation(token),
        minutes: RESET_TOKEN_TTL_MINUTES,
      },
    });

    auditEvent(AUDIT_EVENTS.PASSWORD_RESET_REQUESTED, {
      tenantId,
      userId,
      target: { type: 'password_reset_token' },
      outcome: 'success',
      reason: 'déclenchée par un administrateur',
    });

    logger.info('Réinitialisation forcée envoyée', {
      tenantId,
      userId,
      destinataireMasque: maskEmail(email),
    });
  }

  /**
   * Émet un jeton et consomme les précédents.
   *
   * Une demande **remplace** la précédente, elle ne s'y ajoute pas : sinon
   * trois demandes laisseraient trois liens ouverts pendant une heure.
   */
  private async emettreJeton(userId: string, now: Date): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_MS);

    await runWithoutTenant('création d’un jeton de réinitialisation', async () => {
      await this.prisma.db.passwordResetToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: now },
      });
      await this.prisma.db.passwordResetToken.create({
        data: { userId, tokenHash: hashToken(token), expiresAt },
      });
    });

    return token;
  }

  /**
   * Définit un nouveau mot de passe à partir d'un jeton.
   *
   * Jeton inconnu, expiré ou déjà servi : **même refus**, même code, même
   * message (CA-2, CA-3). Distinguer les trois dirait à qui essaie des jetons
   * au hasard lequel a existé.
   */
  async resetPassword(token: string, password: string, now: Date = new Date()): Promise<void> {
    // La politique de mot de passe est vérifiée avant le jeton : un mot de
    // passe refusé ne doit pas consommer le lien de l'utilisateur.
    const manquements = this.passwords.checkPolicy(password);
    if (manquements.length > 0) throw ApiException.validation(manquements);

    const enregistrement = await runWithoutTenant('validation d’un jeton de réinitialisation', () =>
      this.prisma.db.passwordResetToken.findUnique({
        where: { tokenHash: hashToken(token) },
        select: {
          id: true,
          usedAt: true,
          expiresAt: true,
          user: { select: { id: true, email: true, status: true, tenantId: true } },
        },
      }),
    );

    const valide =
      enregistrement !== null &&
      enregistrement.usedAt === null &&
      enregistrement.expiresAt > now &&
      enregistrement.user.status !== 'DISABLED';

    if (!valide) {
      auditEvent(AUDIT_EVENTS.PASSWORD_RESET_FAILED, {
        tenantId: enregistrement?.user.tenantId ?? null,
        outcome: 'failure',
        reason: !enregistrement
          ? 'jeton-inconnu'
          : enregistrement.usedAt
            ? 'jeton-deja-servi'
            : enregistrement.expiresAt <= now
              ? 'jeton-expire'
              : 'compte-inactif',
      });
      throw new ApiException(ERROR_CODES.CONFLICT, 'Reset link is no longer usable');
    }

    const { user } = enregistrement;
    const passwordHash = await this.passwords.hash(password);

    await runWithoutTenant('réinitialisation du mot de passe', async () => {
      // Marquage et changement dans la même transaction : un jeton consommé
      // sans mot de passe changé, ou l'inverse, laisserait l'utilisateur
      // dehors sans recours.
      await this.prisma.db.$transaction([
        this.prisma.db.passwordResetToken.update({
          where: { id: enregistrement.id, usedAt: null },
          data: { usedAt: now },
        }),
        this.prisma.db.user.update({
          where: { id: user.id },
          data: { passwordHash, status: 'ACTIVE' },
        }),
      ]);
    });

    // CA-4 : toutes les sessions tombent. Si le compte avait été repris, le
    // changement de mot de passe doit sortir l'intrus, pas le laisser en place.
    const fermees = await this.sessions.revokeAllForUser(user.id, now);

    await this.mail.enqueue({
      tenantId: user.tenantId,
      recipient: user.email,
      template: 'mot-de-passe-modifie',
      vars: { prenom: prenomProvisoire(user.email), lien: lienDeConnexion() },
    });

    auditEvent(AUDIT_EVENTS.PASSWORD_RESET_COMPLETED, {
      tenantId: user.tenantId,
      userId: user.id,
      target: { type: 'user', id: user.id },
      outcome: 'success',
    });
    auditEvent(AUDIT_EVENTS.SESSIONS_REVOKED, {
      tenantId: user.tenantId,
      userId: user.id,
      target: { type: 'session' },
      outcome: 'success',
      reason: `réinitialisation du mot de passe — ${fermees} session(s)`,
    });
  }
}

function lienDeReinitialisation(token: string): string {
  const url = new URL('/mot-de-passe-oublie/nouveau', getEnv().APP_URL);
  url.searchParams.set('jeton', token);
  return url.toString();
}

function lienDeConnexion(): string {
  return new URL('/connexion', getEnv().APP_URL).toString();
}
