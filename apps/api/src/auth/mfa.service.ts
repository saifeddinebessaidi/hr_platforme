import { createHash, randomBytes, randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  BACKUP_CODE_ALPHABET,
  BACKUP_CODE_GROUP_LENGTH,
  ERROR_CODES,
  MFA_BACKUP_CODE_COUNT,
  MFA_CHALLENGE_MAX_ATTEMPTS,
  MFA_CHALLENGE_TTL_MINUTES,
  MFA_SETUP_PATH,
  TOTP_ISSUER,
  type MfaSetupResponse,
  type MfaStatusResponse,
} from '@hrp/shared';
import { AUDIT_EVENTS, auditEvent } from '../common/audit/audit-log';
import { chiffrer, dechiffrer } from '../common/crypto/secret-box';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { getEnv } from '../config/env';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { AccountLockoutService } from './account-lockout.service';
import { prenomProvisoire } from './prenom-provisoire';
import { PasswordService } from './password.service';
import { hashToken } from './session.service';
import { genererSecret, uriOtpauth, verifierTotp } from './totp';

const logger = createLogger('auth');

export const MFA_CHALLENGE_TTL_MS = MFA_CHALLENGE_TTL_MINUTES * 60 * 1000;

/** Épreuve ouverte : le jeton n'est rendu qu'une fois, seule son empreinte est stockée. */
export interface EpreuveOuverte {
  token: string;
  expiresAt: Date;
}

/** Compte tel que la MFA a besoin de le lire. */
interface CompteMfa {
  id: string;
  tenantId: string | null;
  email: string;
  mfaSecret: string | null;
  mfaEnabledAt: Date | null;
  mfaLastStep: number | null;
}

/**
 * Double authentification (HRP-015, CA-3 à CA-5).
 *
 * Le fil conducteur : **le mot de passe seul n'ouvre rien** dès que la MFA est
 * active. Entre le mot de passe reconnu et la session délivrée, il n'y a pas
 * de session « à moitié ouverte » — il y a une épreuve, qui ne donne accès à
 * rien d'autre qu'à sa propre vérification.
 */
@Injectable()
export class MfaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly lockout: AccountLockoutService,
    private readonly mail: MailService,
  ) {}

  // -------------------------------------------------------------------------
  // Politique d'entreprise (CA-5)
  // -------------------------------------------------------------------------

  /**
   * La MFA est-elle imposée à cet utilisateur par son entreprise ?
   *
   * Un compte opérateur plateforme n'a pas d'entreprise, donc pas de politique
   * d'entreprise : son second facteur relève de son propre choix.
   */
  async politiqueExige(tenantId: string | null, roles: readonly string[]): Promise<boolean> {
    if (tenantId === null) return false;

    const entreprise = await runWithoutTenant('lecture de la politique MFA', () =>
      this.prisma.db.tenant.findUnique({
        where: { id: tenantId },
        select: { mfaRequiredRoles: true },
      }),
    );

    return (entreprise?.mfaRequiredRoles ?? []).some((role) => roles.includes(role));
  }

  /** Destination imposée à un compte qui doit configurer son second facteur. */
  static get cheminDeConfiguration(): string {
    return MFA_SETUP_PATH;
  }

  // -------------------------------------------------------------------------
  // Épreuve de connexion (CA-3)
  // -------------------------------------------------------------------------

  /** La MFA est-elle active sur ce compte ? */
  estActive(compte: Pick<CompteMfa, 'mfaEnabledAt'>): boolean {
    return compte.mfaEnabledAt !== null;
  }

  /**
   * Ouvre une épreuve de second facteur.
   *
   * Les épreuves antérieures encore ouvertes sont closes : deux connexions
   * entamées en parallèle laisseraient deux fenêtres de devinette au lieu
   * d'une.
   */
  async ouvrirEpreuve(userId: string, now: Date = new Date()): Promise<EpreuveOuverte> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + MFA_CHALLENGE_TTL_MS);

    await runWithoutTenant('ouverture d’une épreuve de second facteur', async () => {
      await this.prisma.db.mfaChallenge.updateMany({
        where: { userId, consumedAt: null },
        data: { consumedAt: now },
      });
      await this.prisma.db.mfaChallenge.create({
        data: { userId, tokenHash: hashToken(token), expiresAt },
      });
    });

    logger.info('Épreuve de second facteur ouverte', { userId });
    return { token, expiresAt };
  }

  /**
   * Vérifie le code d'une épreuve et rend le compte authentifié.
   *
   * Épreuve inconnue, expirée, déjà consommée ou code faux : **même refus**,
   * même code, même message. Distinguer ces cas dirait à qui essaie des jetons
   * lequel a existé.
   *
   * @throws ApiException 401 dans tous les cas d'échec.
   */
  async verifierEpreuve(
    token: string | undefined,
    code: string,
    now: Date = new Date(),
  ): Promise<{ userId: string; tenantId: string | null }> {
    const epreuve = token
      ? await runWithoutTenant('lecture d’une épreuve de second facteur', () =>
          this.prisma.db.mfaChallenge.findUnique({
            where: { tokenHash: hashToken(token) },
            select: {
              id: true,
              attempts: true,
              consumedAt: true,
              expiresAt: true,
              user: {
                select: {
                  id: true,
                  tenantId: true,
                  email: true,
                  status: true,
                  mfaSecret: true,
                  mfaEnabledAt: true,
                  mfaLastStep: true,
                  failedLoginCount: true,
                  lastFailedLoginAt: true,
                  lockedUntil: true,
                },
              },
            },
          }),
        )
      : null;

    const utilisable =
      epreuve !== null &&
      epreuve.consumedAt === null &&
      epreuve.expiresAt > now &&
      epreuve.attempts < MFA_CHALLENGE_MAX_ATTEMPTS &&
      epreuve.user.status === 'ACTIVE';

    if (!utilisable) {
      auditEvent(AUDIT_EVENTS.MFA_CHALLENGE_FAILED, {
        tenantId: epreuve?.user.tenantId ?? null,
        outcome: 'failure',
        reason: !epreuve ? 'epreuve-inconnue' : 'epreuve-inutilisable',
      });
      throw ApiException.unauthenticated('Invalid credentials');
    }

    const { user } = epreuve;

    // Un compte verrouillé entre-temps ne franchit pas l'épreuve : le verrou
    // porte sur le compte, pas sur l'étape de connexion où l'on se trouve.
    this.lockout.refuserSiVerrouille(user, now);

    const accepte = await this.consommerCode(user, code, now);

    if (!accepte) {
      const essais = epreuve.attempts + 1;
      await runWithoutTenant('échec d’une épreuve de second facteur', () =>
        this.prisma.db.mfaChallenge.update({
          where: { id: epreuve.id },
          data: {
            attempts: essais,
            // L'épreuve meurt avec son dernier essai : la rouvrir exige de
            // représenter le mot de passe, donc de repasser par le compteur
            // de verrouillage.
            ...(essais >= MFA_CHALLENGE_MAX_ATTEMPTS ? { consumedAt: now } : {}),
          },
        }),
      );

      // Un code faux est un échec d'authentification : il compte dans la série
      // qui verrouille le compte (CA-1). Sans cela, qui détient le mot de
      // passe disposerait d'un nombre illimité d'essais à six chiffres, en
      // rouvrant une épreuve après chaque série.
      await this.lockout.enregistrerEchec(user, now);

      auditEvent(AUDIT_EVENTS.MFA_CHALLENGE_FAILED, {
        tenantId: user.tenantId,
        userId: user.id,
        outcome: 'failure',
        reason: `code refusé — essai ${essais}/${MFA_CHALLENGE_MAX_ATTEMPTS}`,
      });
      throw ApiException.unauthenticated('Invalid credentials');
    }

    await runWithoutTenant('consommation d’une épreuve de second facteur', () =>
      this.prisma.db.mfaChallenge.update({
        where: { id: epreuve.id, consumedAt: null },
        data: { consumedAt: now },
      }),
    );

    return { userId: user.id, tenantId: user.tenantId };
  }

  // -------------------------------------------------------------------------
  // Configuration (CA-3, CA-4)
  // -------------------------------------------------------------------------

  /**
   * Amorce la configuration : un secret est tiré, chiffré et rangé, puis rendu
   * **une seule fois**.
   *
   * Refusée si la MFA est déjà active : la remplacer suppose de la désactiver
   * d'abord, mot de passe à l'appui. Sans ce refus, une session volée
   * réenrôlerait le compte sur un téléphone choisi par l'attaquant.
   */
  async demarrerConfiguration(userId: string): Promise<MfaSetupResponse> {
    const compte = await this.lireCompte(userId);
    if (this.estActive(compte)) {
      throw new ApiException(ERROR_CODES.CONFLICT, 'MFA is already enabled');
    }

    const secret = genererSecret();

    await runWithoutTenant('amorce de configuration MFA', () =>
      this.prisma.db.user.update({
        where: { id: userId },
        // `mfaEnabledAt` reste nul : tant que l'utilisateur n'a pas prouvé que
        // son application lit bien ce secret, exiger un code l'enfermerait
        // dehors.
        data: { mfaSecret: chiffrer(secret), mfaEnabledAt: null, mfaLastStep: null },
      }),
    );

    auditEvent(AUDIT_EVENTS.MFA_SETUP_STARTED, {
      tenantId: compte.tenantId,
      userId,
      target: { type: 'user', id: userId },
      outcome: 'success',
    });

    return {
      secret,
      otpauth: uriOtpauth({ secret, compte: compte.email, emetteur: TOTP_ISSUER }),
    };
  }

  /**
   * Confirme la configuration et délivre les codes de secours (CA-4).
   *
   * @returns les 8 codes en clair, **la seule fois où ils existeront**.
   */
  async activer(userId: string, code: string, now: Date = new Date()): Promise<readonly string[]> {
    const compte = await this.lireCompte(userId);

    if (this.estActive(compte)) {
      throw new ApiException(ERROR_CODES.CONFLICT, 'MFA is already enabled');
    }
    if (!compte.mfaSecret) {
      throw new ApiException(ERROR_CODES.CONFLICT, 'MFA setup has not been started');
    }

    const pas = verifierTotp(this.secretEnClair(compte), code, now);
    if (pas === null) {
      auditEvent(AUDIT_EVENTS.MFA_CHALLENGE_FAILED, {
        tenantId: compte.tenantId,
        userId,
        outcome: 'failure',
        reason: 'code refusé à l’activation',
      });
      throw ApiException.unauthenticated('Invalid verification code');
    }

    const codes = genererCodesDeSecours();

    await runWithoutTenant('activation de la double authentification', async () => {
      await this.prisma.db.$transaction([
        this.prisma.db.user.update({
          where: { id: userId },
          data: { mfaEnabledAt: now, mfaLastStep: pas },
        }),
        // Les codes d'une configuration précédente ne survivent pas : ils
        // ouvriraient le compte avec un facteur que l'utilisateur croit
        // remplacé.
        this.prisma.db.mfaBackupCode.deleteMany({ where: { userId } }),
        this.prisma.db.mfaBackupCode.createMany({
          data: codes.map((valeur) => ({ userId, codeHash: empreinteCode(valeur) })),
        }),
        // CA-5 : la session en cours est libérée de la contrainte, sans
        // reconnexion.
        this.prisma.db.session.updateMany({
          where: { userId, mfaSetupRequired: true },
          data: { mfaSetupRequired: false },
        }),
      ]);
    });

    await this.prevenirDuChangement(compte);

    auditEvent(AUDIT_EVENTS.MFA_ENABLED, {
      tenantId: compte.tenantId,
      userId,
      target: { type: 'user', id: userId },
      outcome: 'success',
    });

    return codes;
  }

  /**
   * Désactive la MFA après vérification du mot de passe.
   *
   * Refusée si la politique d'entreprise l'impose à l'un des rôles de
   * l'utilisateur : une exigence que son destinataire peut lever n'est pas une
   * exigence (CA-5).
   */
  async desactiver(
    userId: string,
    tenantId: string | null,
    roles: readonly string[],
    password: string,
  ): Promise<void> {
    if (await this.politiqueExige(tenantId, roles)) {
      throw new ApiException(ERROR_CODES.FORBIDDEN, 'MFA is required by company policy');
    }

    const compte = await runWithoutTenant('lecture du compte pour désactivation MFA', () =>
      this.prisma.db.user.findUnique({
        where: { id: userId },
        select: { id: true, tenantId: true, email: true, passwordHash: true, mfaEnabledAt: true },
      }),
    );

    if (!compte) throw ApiException.unauthenticated();

    if (!(await this.passwords.verify(compte.passwordHash, password))) {
      auditEvent(AUDIT_EVENTS.MFA_DISABLED, {
        tenantId: compte.tenantId,
        userId,
        outcome: 'failure',
        reason: 'mot de passe refusé',
      });
      throw ApiException.unauthenticated('Invalid credentials');
    }

    await runWithoutTenant('désactivation de la double authentification', async () => {
      await this.prisma.db.$transaction([
        this.prisma.db.user.update({
          where: { id: userId },
          data: { mfaSecret: null, mfaEnabledAt: null, mfaLastStep: null },
        }),
        this.prisma.db.mfaBackupCode.deleteMany({ where: { userId } }),
      ]);
    });

    await this.prevenirDuChangement(compte);

    auditEvent(AUDIT_EVENTS.MFA_DISABLED, {
      tenantId: compte.tenantId,
      userId,
      target: { type: 'user', id: userId },
      outcome: 'success',
    });
  }

  /** État du second facteur, tel que l'écran de sécurité l'affiche. */
  async statut(
    userId: string,
    tenantId: string | null,
    roles: readonly string[],
  ): Promise<MfaStatusResponse> {
    const [compte, obligatoire, codesDeSecoursRestants] = await Promise.all([
      this.lireCompte(userId),
      this.politiqueExige(tenantId, roles),
      runWithoutTenant('décompte des codes de secours', () =>
        this.prisma.db.mfaBackupCode.count({ where: { userId, usedAt: null } }),
      ),
    ]);

    return { active: this.estActive(compte), obligatoire, codesDeSecoursRestants };
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Accepte un code TOTP ou un code de secours.
   *
   * Les deux formes sont essayées dans cet ordre, et l'échec des deux est
   * indiscernable de l'extérieur.
   */
  private async consommerCode(compte: CompteMfa, code: string, now: Date): Promise<boolean> {
    if (!compte.mfaSecret) return false;

    const pas = verifierTotp(this.secretEnClair(compte), code, now);
    if (pas !== null) {
      // Rejeu : un code reste valide une minute entière. Sans ce garde-fou,
      // un code intercepté — par-dessus l'épaule, dans un journal mal filtré —
      // reste utilisable une deuxième fois.
      if (compte.mfaLastStep !== null && pas <= compte.mfaLastStep) {
        logger.warn('Code TOTP rejoué', { tenantId: compte.tenantId, userId: compte.id });
        return false;
      }

      await runWithoutTenant('mémorisation du pas TOTP', () =>
        this.prisma.db.user.update({ where: { id: compte.id }, data: { mfaLastStep: pas } }),
      );
      return true;
    }

    return this.consommerCodeDeSecours(compte, code, now);
  }

  /** Consomme un code de secours. Un code servi ne ressert jamais (CA-4). */
  private async consommerCodeDeSecours(
    compte: CompteMfa,
    code: string,
    now: Date,
  ): Promise<boolean> {
    const normalise = normaliserCodeDeSecours(code);
    if (!normalise) return false;

    const { count } = await runWithoutTenant('consommation d’un code de secours', () =>
      // `updateMany` filtré sur `usedAt: null` : la condition et l'écriture
      // sont la même instruction SQL. Lire puis écrire laisserait deux
      // requêtes concurrentes consommer le même code.
      this.prisma.db.mfaBackupCode.updateMany({
        where: { userId: compte.id, codeHash: empreinteCode(normalise), usedAt: null },
        data: { usedAt: now },
      }),
    );

    if (count === 0) return false;

    const restants = await runWithoutTenant('décompte des codes de secours', () =>
      this.prisma.db.mfaBackupCode.count({ where: { userId: compte.id, usedAt: null } }),
    );

    auditEvent(AUDIT_EVENTS.MFA_BACKUP_CODE_USED, {
      tenantId: compte.tenantId,
      userId: compte.id,
      target: { type: 'user', id: compte.id },
      outcome: 'success',
      reason: `${restants} code(s) de secours restant(s)`,
    });

    return true;
  }

  private async lireCompte(userId: string): Promise<CompteMfa> {
    const compte = await runWithoutTenant('lecture du compte MFA', () =>
      this.prisma.db.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          tenantId: true,
          email: true,
          mfaSecret: true,
          mfaEnabledAt: true,
          mfaLastStep: true,
        },
      }),
    );

    if (!compte) throw ApiException.unauthenticated();
    return compte;
  }

  /**
   * Déchiffre le secret TOTP.
   *
   * Un secret illisible — clé changée, ligne altérée — fait **refuser** le
   * code plutôt que l'accepter : la panne se range du côté sûr.
   */
  private secretEnClair(compte: CompteMfa): string {
    if (!compte.mfaSecret) throw new ApiException(ERROR_CODES.CONFLICT, 'MFA is not configured');
    try {
      return dechiffrer(compte.mfaSecret);
    } catch {
      logger.error('Secret TOTP illisible', { tenantId: compte.tenantId, userId: compte.id });
      throw ApiException.unauthenticated('Invalid verification code');
    }
  }

  private async prevenirDuChangement(compte: { tenantId: string | null; email: string }) {
    await this.mail.enqueue({
      tenantId: compte.tenantId,
      recipient: compte.email,
      template: 'double-authentification-modifiee',
      vars: {
        prenom: prenomProvisoire(compte.email),
        lien: new URL(MFA_SETUP_PATH, getEnv().APP_URL).toString(),
      },
    });
  }
}

/** Empreinte d'un code de secours. Voir le modèle Prisma pour le choix de SHA-256. */
export function empreinteCode(code: string): string {
  return createHash('sha256')
    .update(normaliserCodeDeSecours(code) ?? code)
    .digest('hex');
}

/**
 * Ramène un code de secours à sa forme canonique `XXXXX-XXXXX`.
 *
 * Tolère les minuscules, les espaces et l'absence de tiret : le code est
 * recopié à la main depuis un papier, et refuser une saisie correcte pour une
 * question de présentation ferait perdre un code à chaque tentative.
 *
 * @returns `null` si la forme ne peut pas être un code de secours.
 */
export function normaliserCodeDeSecours(code: string): string | null {
  const brut = code.toUpperCase().replace(/[\s-]/g, '');
  const taille = BACKUP_CODE_GROUP_LENGTH * 2;
  if (brut.length !== taille) return null;
  if (![...brut].every((caractere) => BACKUP_CODE_ALPHABET.includes(caractere))) return null;

  return `${brut.slice(0, BACKUP_CODE_GROUP_LENGTH)}-${brut.slice(BACKUP_CODE_GROUP_LENGTH)}`;
}

/** Tire les codes de secours. `randomInt` et non `Math.random` : ce sont des secrets. */
export function genererCodesDeSecours(nombre: number = MFA_BACKUP_CODE_COUNT): string[] {
  return Array.from({ length: nombre }, () => {
    const caracteres = Array.from(
      { length: BACKUP_CODE_GROUP_LENGTH * 2 },
      () => BACKUP_CODE_ALPHABET[randomInt(BACKUP_CODE_ALPHABET.length)] as string,
    ).join('');

    return `${caracteres.slice(0, BACKUP_CODE_GROUP_LENGTH)}-${caracteres.slice(BACKUP_CODE_GROUP_LENGTH)}`;
  });
}
