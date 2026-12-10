import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ModuleOptionnel, TenantStatus } from '@hrp/shared';
import { createLogger } from '../common/logger/logger';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('session');

/**
 * Sessions authentifiées (HRP-012).
 *
 * Deux limites, cumulatives :
 *  • **inactivité** — 8 h sans requête ferme la session ;
 *  • **durée absolue** — 12 h après ouverture, quoi qu'il arrive.
 *
 * La seconde est celle qui compte en cas de vol de jeton : sans elle, une
 * session volée reste utilisable indéfiniment tant que l'attaquant l'entretient.
 */
export const SESSION_IDLE_MS = 8 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;

/** Attributs du cookie de session, appliqués par l'endpoint de connexion (HRP-013). */
export const SESSION_COOKIE = {
  name: 'hrp_session',
  httpOnly: true,
  sameSite: 'lax',
  path: '/',
} as const;

export interface IssuedSession {
  /** Jeton opaque, **renvoyé une seule fois**. Seule son empreinte est stockée. */
  token: string;
  sessionId: string;
  absoluteExpiresAt: Date;
}

export interface SessionActor {
  sessionId: string;
  userId: string;
  tenantId: string | null;
  /**
   * État d'exploitation de l'entreprise de l'acteur (`HRP-021`). `null` pour
   * un opérateur plateforme, qui n'en a pas.
   *
   * Lu **ici** et non par un intercepteur dédié : la validation de session
   * charge déjà le compte et son entreprise, et la garde a besoin de l'état à
   * chaque requête. Un intercepteur séparé ajouterait une requête par appel
   * pour une information qui était déjà sur la table.
   */
  tenantStatus: TenantStatus | null;
  /** Modules souscrits par l'entreprise (`HRP-021`). Vide hors entreprise. */
  modulesActifs: readonly ModuleOptionnel[];
  /**
   * La session est ouverte, mais l'entreprise impose à ce compte un second
   * facteur qu'il n'a pas encore configuré (`HRP-015`, CA-5). Seuls les
   * endpoints de configuration lui sont ouverts ; la garde refuse le reste.
   */
  mfaSetupRequired: boolean;
}

/** Empreinte du jeton. Une fuite de la base ne permet pas de rejouer une session. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class SessionService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Ouvre une session pour un utilisateur.
   *
   * L'exemption de portée tenant est explicite : `Session` est résolue avant
   * que le tenant soit connu, c'est elle qui le détermine (HRP-011, CA-4).
   */
  async issue(
    userId: string,
    now: Date = new Date(),
    options: { mfaSetupRequired?: boolean } = {},
  ): Promise<IssuedSession> {
    // 32 octets d'entropie : hors de portée d'une recherche exhaustive.
    const token = randomBytes(32).toString('base64url');
    const absoluteExpiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MS);

    const session = await runWithoutTenant('ouverture de session', () =>
      this.prisma.db.session.create({
        data: {
          userId,
          tokenHash: hashToken(token),
          lastSeenAt: now,
          absoluteExpiresAt,
          mfaSetupRequired: options.mfaSetupRequired ?? false,
        },
        select: { id: true },
      }),
    );

    logger.info('Session ouverte', { userId, sessionId: session.id });
    return { token, sessionId: session.id, absoluteExpiresAt };
  }

  /**
   * Valide un jeton et prolonge la fenêtre d'inactivité.
   *
   * @returns l'acteur, ou `null` si la session est inconnue, révoquée ou
   * expirée — dans tous les cas l'appelant répond 401 (CA-2, CA-4).
   */
  async validate(token: string, now: Date = new Date()): Promise<SessionActor | null> {
    if (!token) return null;

    return runWithoutTenant('validation de session', async () => {
      const session = await this.prisma.db.session.findUnique({
        where: { tokenHash: hashToken(token) },
        select: {
          id: true,
          userId: true,
          revokedAt: true,
          lastSeenAt: true,
          absoluteExpiresAt: true,
          mfaSetupRequired: true,
          user: {
            select: {
              tenantId: true,
              status: true,
              tenant: { select: { status: true, activeModules: true } },
            },
          },
        },
      });

      if (!session) return null;

      // Jeton révoqué par une déconnexion (CA-4).
      if (session.revokedAt) return null;

      // Compte désactivé entre-temps (HRP-025) : la session ne survit pas.
      if (session.user.status !== 'ACTIVE') {
        await this.revokeById(session.id, now);
        return null;
      }

      const expiree =
        session.absoluteExpiresAt <= now ||
        now.getTime() - session.lastSeenAt.getTime() > SESSION_IDLE_MS;

      if (expiree) {
        // CA-2 : la session expirée est fermée, pas seulement refusée.
        await this.revokeById(session.id, now);
        logger.info('Session expirée fermée', { sessionId: session.id, userId: session.userId });
        return null;
      }

      await this.prisma.db.session.update({
        where: { id: session.id },
        data: { lastSeenAt: now },
      });

      return {
        sessionId: session.id,
        userId: session.userId,
        tenantId: session.user.tenantId,
        tenantStatus: session.user.tenant?.status ?? null,
        modulesActifs: (session.user.tenant?.activeModules ?? []) as ModuleOptionnel[],
        mfaSetupRequired: session.mfaSetupRequired,
      };
    });
  }

  /** Déconnexion : le jeton devient inutilisable immédiatement (CA-4). */
  async revoke(token: string, now: Date = new Date()): Promise<void> {
    await runWithoutTenant('déconnexion', () =>
      this.prisma.db.session.updateMany({
        where: { tokenHash: hashToken(token), revokedAt: null },
        data: { revokedAt: now },
      }),
    );
  }

  /** Ferme toutes les sessions d'un utilisateur (changement de mot de passe, désactivation). */
  async revokeAllForUser(userId: string, now: Date = new Date()): Promise<number> {
    const { count } = await runWithoutTenant('révocation des sessions d’un compte', () =>
      this.prisma.db.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      }),
    );
    if (count > 0) logger.info('Sessions révoquées', { userId, count });
    return count;
  }

  /**
   * Ferme toutes les sessions ouvertes d'une entreprise (`HRP-021`, CA-3).
   *
   * Une suspension qui laisserait vivre les sessions en cours ne suspendrait
   * rien pendant huit heures. La garde refuserait déjà chaque requête — mais
   * s'appuyer sur elle seule ferait dépendre la fermeture d'un contrôle
   * d'autorisation, alors que ce qui est demandé ici est que le jeton cesse
   * d'exister.
   */
  async revokeAllForTenant(tenantId: string, now: Date = new Date()): Promise<number> {
    const { count } = await runWithoutTenant(
      'suspension d’une entreprise : fermeture de ses sessions (HRP-021)',
      () =>
        this.prisma.db.session.updateMany({
          where: { revokedAt: null, user: { tenantId } },
          data: { revokedAt: now },
        }),
    );
    if (count > 0) logger.info('Sessions d’entreprise révoquées', { tenantId, count });
    return count;
  }

  private async revokeById(sessionId: string, now: Date): Promise<void> {
    await this.prisma.db.session.update({
      where: { id: sessionId },
      data: { revokedAt: now },
    });
  }
}
