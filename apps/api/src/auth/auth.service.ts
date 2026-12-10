import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ERROR_CODES } from '@hrp/shared';
import { createLogger } from '../common/logger/logger';
import { ApiException } from '../common/errors/api-exception';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { AccountLockoutService } from './account-lockout.service';
import { PasswordService } from './password.service';
import { SessionService, type IssuedSession } from './session.service';

const logger = createLogger('auth');

/**
 * Mot de passe aléatoire dont on hache l'empreinte au premier usage, pour
 * l'opposer aux adresses inconnues.
 *
 * Il doit s'agir d'une **vraie** empreinte Argon2 : une chaîne factice échoue
 * à l'analyse syntaxique et renvoie `false` immédiatement, ce qui rendrait une
 * adresse inconnue plus rapide qu'un mot de passe faux — exactement la
 * différence de latence que `CA-5` interdit.
 */
const MOT_DE_PASSE_LEURRE = randomBytes(32).toString('base64url');

export interface Credentials {
  /** Entreprise visée. `null` pour un compte opérateur plateforme (HRP-022). */
  tenantId: string | null;
  email: string;
  password: string;
}

/**
 * Compte dont les identifiants viennent d'être reconnus.
 *
 * Reconnu **n'est pas** connecté : si la MFA est active, aucune session n'est
 * ouverte à ce stade (`HRP-015`, CA-3).
 */
export interface CompteAuthentifie {
  id: string;
  tenantId: string | null;
  email: string;
  mfaEnabledAt: Date | null;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly lockout: AccountLockoutService,
  ) {}

  /** Empreinte leurre, calculée une fois puis conservée. */
  private empreinteLeurre: Promise<string> | undefined;

  private decoyHash(): Promise<string> {
    this.empreinteLeurre ??= this.passwords.hash(MOT_DE_PASSE_LEURRE);
    return this.empreinteLeurre;
  }

  /**
   * Vérifie des identifiants. **N'ouvre aucune session.**
   *
   * Échec : toujours le même code et le même message, qu'il s'agisse d'une
   * adresse inconnue, d'un mot de passe faux ou d'un compte désactivé (CA-5).
   * Le détail part dans les journaux, pas dans la réponse.
   *
   * Un compte verrouillé est refusé **avant** la vérification du mot de passe
   * (`HRP-015`, CA-1), avec le code de la limitation de débit — voir
   * `AccountLockoutService` pour le pourquoi de ce choix de code.
   */
  async verifyCredentials(
    { tenantId, email, password }: Credentials,
    now: Date = new Date(),
  ): Promise<CompteAuthentifie> {
    // La recherche précède l'établissement de la session : le tenant n'est pas
    // encore connu du contexte, l'exemption est donc déclarée (HRP-011, CA-4).
    // `findUnique` sur la clé composée ne sait pas viser un tenant nul : en
    // SQL, `tenant_id = NULL` ne vaut jamais vrai. Le compte opérateur se
    // cherche donc par `findFirst`, appuyé sur l'index partiel de la migration.
    const user = await runWithoutTenant('authentification', () =>
      this.prisma.db.user.findFirst({
        where: { tenantId, email: normalise(email) },
        select: {
          id: true,
          passwordHash: true,
          status: true,
          tenantId: true,
          email: true,
          mfaEnabledAt: true,
          failedLoginCount: true,
          lastFailedLoginAt: true,
          lockedUntil: true,
        },
      }),
    );

    if (user) this.lockout.refuserSiVerrouille(user, now);

    const correspond = await this.passwords.verify(
      user?.passwordHash ?? (await this.decoyHash()),
      password,
    );

    if (!user || !correspond || user.status !== 'ACTIVE') {
      logger.warn('Échec d’authentification', {
        tenantId,
        reason: !user ? 'compte-inconnu' : !correspond ? 'mot-de-passe' : 'compte-inactif',
      });

      // Un compte inconnu n'a rien à verrouiller, et un compte désactivé ne se
      // connecte de toute façon pas : la série d'échecs ne se compte que là où
      // elle protège quelque chose.
      if (user && user.status === 'ACTIVE') await this.lockout.enregistrerEchec(user, now);

      throw ApiException.unauthenticated('Invalid credentials');
    }

    return {
      id: user.id,
      tenantId: user.tenantId,
      email: user.email,
      mfaEnabledAt: user.mfaEnabledAt,
    };
  }

  /**
   * Ouvre une session pour un compte déjà authentifié, et solde la série
   * d'échecs (`HRP-015`, CA-2).
   *
   * La remise à zéro n'intervient qu'ici, lorsqu'une session est réellement
   * délivrée — pas au mot de passe reconnu. Sinon, qui détient le mot de passe
   * mais pas le second facteur réarmerait le compteur à chaque tentative et ne
   * verrouillerait jamais le compte.
   */
  async ouvrirSession(
    userId: string,
    options: { mfaSetupRequired?: boolean } = {},
    now: Date = new Date(),
  ): Promise<IssuedSession> {
    const session = await this.sessions.issue(userId, now, options);
    await this.lockout.enregistrerSucces(userId, now);
    return session;
  }

  /**
   * Vérifie des identifiants et ouvre une session dans la foulée.
   *
   * **Refuse les comptes à double authentification** : la connexion complète
   * passe alors par l'épreuve de `MfaService`, que le contrôleur orchestre.
   * Ce refus n'est pas une précaution de style — sans lui, cette méthode
   * resterait un contournement commode du second facteur.
   */
  async authenticate(credentials: Credentials, now: Date = new Date()): Promise<IssuedSession> {
    const compte = await this.verifyCredentials(credentials, now);

    if (compte.mfaEnabledAt !== null) {
      throw new ApiException(ERROR_CODES.CONFLICT, 'Multi-factor authentication is required');
    }

    const session = await this.ouvrirSession(compte.id, {}, now);
    logger.info('Connexion réussie', { tenantId: compte.tenantId, userId: compte.id });
    return session;
  }

  /** Crée un compte. Le mot de passe est validé puis haché, jamais conservé. */
  async createUser(input: {
    tenantId: string | null;
    email: string;
    password: string;
  }): Promise<{ id: string }> {
    const passwordHash = await this.passwords.hash(input.password);

    return runWithoutTenant('création de compte', () =>
      this.prisma.db.user.create({
        data: {
          tenantId: input.tenantId,
          email: normalise(input.email),
          passwordHash,
          status: 'ACTIVE',
        },
        select: { id: true },
      }),
    );
  }
}

/**
 * Normalise l'adresse : une casse différente ne doit pas créer un second
 * compte, ni empêcher une connexion.
 */
export function normalise(email: string): string {
  return email.trim().toLowerCase();
}
