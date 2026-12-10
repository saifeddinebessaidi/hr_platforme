import { ERROR_CODES, MODULES_OPTIONNELS } from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { AccountLockoutService } from './account-lockout.service';
import { AuthService } from './auth.service';
import { PasswordService } from './password.service';
import { SESSION_ABSOLUTE_MS, SESSION_IDLE_MS, SessionService, hashToken } from './session.service';

/**
 * Comptes, mots de passe et sessions, éprouvés sur la base (HRP-012).
 */
describe('Authentification — intégration', () => {
  const prisma = new PrismaService();
  const passwords = new PasswordService();
  const sessions = new SessionService(prisma);
  const lockout = new AccountLockoutService(prisma, new MailService(prisma));
  const auth = new AuthService(prisma, passwords, sessions, lockout);

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  let compteA: string;

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);

    compteA = (
      await auth.createUser({
        tenantId: TENANT_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      })
    ).id;
    await auth.createUser({
      tenantId: TENANT_B,
      email: 'alice@exemple.tn',
      password: MOT_DE_PASSE,
    });
    await auth.createUser({ tenantId: null, email: 'operateur@hrp.tn', password: MOT_DE_PASSE });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy();
  });

  // CA-1 : seule une empreinte Argon2id est stockée.
  describe('stockage du mot de passe', () => {
    it('ne conserve qu’une empreinte Argon2id', async () => {
      const compte = await runWithoutTenant('contrôle', () =>
        prisma.db.user.findUnique({ where: { id: compteA }, select: { passwordHash: true } }),
      );
      expect(compte?.passwordHash).toMatch(/^\$argon2id\$/);
      expect(compte?.passwordHash).not.toContain(MOT_DE_PASSE);
    });

    it('refuse un mot de passe trop court à la création', async () => {
      await expect(
        auth.createUser({ tenantId: TENANT_A, email: 'court@exemple.tn', password: 'court' }),
      ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED });
    });
  });

  describe('connexion', () => {
    it('ouvre une session avec les bons identifiants', async () => {
      const session = await auth.authenticate({
        tenantId: TENANT_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });
      expect(session.token).toHaveLength(43); // 32 octets en base64url
      expect(session.absoluteExpiresAt.getTime()).toBeGreaterThan(Date.now());
    });

    it('accepte une adresse saisie dans une autre casse', async () => {
      await expect(
        auth.authenticate({
          tenantId: TENANT_A,
          email: '  Alice@Exemple.TN ',
          password: MOT_DE_PASSE,
        }),
      ).resolves.toBeDefined();
    });

    it('horodate la dernière connexion', async () => {
      const compte = await runWithoutTenant('contrôle', () =>
        prisma.db.user.findUnique({ where: { id: compteA }, select: { lastLoginAt: true } }),
      );
      expect(compte?.lastLoginAt).toBeInstanceOf(Date);
    });

    it('n’ouvre pas la session d’une autre entreprise avec la même adresse', async () => {
      const session = await auth.authenticate({
        tenantId: TENANT_B,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });
      const actor = await sessions.validate(session.token);
      expect(actor?.tenantId).toBe(TENANT_B);
    });

    it('connecte un compte opérateur, sans entreprise', async () => {
      const session = await auth.authenticate({
        tenantId: null,
        email: 'operateur@hrp.tn',
        password: MOT_DE_PASSE,
      });
      const actor = await sessions.validate(session.token);
      expect(actor?.tenantId).toBeNull();
    });
  });

  // CA-5 : pas d'énumération de comptes.
  describe('échecs de connexion', () => {
    const inconnue = () =>
      auth.authenticate({
        tenantId: TENANT_A,
        email: 'personne@exemple.tn',
        password: MOT_DE_PASSE,
      });
    const mauvaisMotDePasse = () =>
      auth.authenticate({
        tenantId: TENANT_A,
        email: 'alice@exemple.tn',
        password: 'mot-de-passe-totalement-faux',
      });

    const capturer = async (f: () => Promise<unknown>): Promise<ApiException> => {
      try {
        await f();
        throw new Error('la connexion aurait dû échouer');
      } catch (erreur) {
        return erreur as ApiException;
      }
    };

    it('renvoie le même code et le même message dans les deux cas', async () => {
      const sansCompte = await capturer(inconnue);
      const avecCompte = await capturer(mauvaisMotDePasse);

      expect(sansCompte.code).toBe(ERROR_CODES.UNAUTHENTICATED);
      expect(sansCompte.code).toBe(avecCompte.code);
      expect(sansCompte.message).toBe(avecCompte.message);
    });

    it('ne révèle pas l’adresse ni le mot de passe dans le message', async () => {
      const erreur = await capturer(mauvaisMotDePasse);
      expect(erreur.message).not.toContain('alice@exemple.tn');
      expect(erreur.message).not.toContain('mot-de-passe-totalement-faux');
    });

    it('prend un temps comparable, une empreinte étant vérifiée dans les deux cas', async () => {
      const mesurer = async (f: () => Promise<unknown>) => {
        const debut = process.hrtime.bigint();
        await f().catch(() => undefined);
        return Number(process.hrtime.bigint() - debut) / 1e6;
      };

      // Préchauffage : la première exécution calcule l'empreinte leurre.
      await mesurer(inconnue);

      const [sansCompte, avecCompte] = await Promise.all([
        mesurer(inconnue),
        mesurer(mauvaisMotDePasse),
      ]);

      const ratio = Math.max(sansCompte, avecCompte) / Math.min(sansCompte, avecCompte);
      expect(ratio).toBeLessThan(3);
    });
  });

  describe('validation de session', () => {
    it('accepte un jeton valide et renvoie l’acteur', async () => {
      const { token, sessionId } = await auth.authenticate({
        tenantId: TENANT_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });
      await expect(sessions.validate(token)).resolves.toEqual({
        sessionId,
        userId: compteA,
        tenantId: TENANT_A,
        // Aucune configuration de MFA imposée : la session est complète
        // (HRP-015, CA-5).
        mfaSetupRequired: false,
        // État d'exploitation et offre de l'entreprise, portés par la session
        // pour que la garde les lise sans requête supplémentaire (`HRP-021`).
        tenantStatus: 'ACTIVE',
        modulesActifs: [...MODULES_OPTIONNELS],
      });
    });

    it('refuse un jeton inconnu', async () => {
      await expect(sessions.validate('jeton-inexistant')).resolves.toBeNull();
    });

    it('refuse un jeton vide', async () => {
      await expect(sessions.validate('')).resolves.toBeNull();
    });

    it('ne stocke que l’empreinte du jeton', async () => {
      const { token, sessionId } = await sessions.issue(compteA);
      const enregistrement = await runWithoutTenant('contrôle', () =>
        prisma.db.session.findUnique({ where: { id: sessionId }, select: { tokenHash: true } }),
      );
      expect(enregistrement?.tokenHash).toBe(hashToken(token));
      expect(enregistrement?.tokenHash).not.toBe(token);
    });
  });

  // CA-2 : session expirée → refus, et la session est fermée.
  describe('expiration', () => {
    it('refuse une session au-delà de la durée absolue et la ferme', async () => {
      const { token, sessionId } = await sessions.issue(compteA);
      const apres = new Date(Date.now() + SESSION_ABSOLUTE_MS + 1000);

      await expect(sessions.validate(token, apres)).resolves.toBeNull();

      const session = await runWithoutTenant('contrôle', () =>
        prisma.db.session.findUnique({ where: { id: sessionId }, select: { revokedAt: true } }),
      );
      expect(session?.revokedAt).toBeInstanceOf(Date);
    });

    it('refuse une session inactive au-delà de la limite', async () => {
      const { token } = await sessions.issue(compteA);
      const apres = new Date(Date.now() + SESSION_IDLE_MS + 1000);
      await expect(sessions.validate(token, apres)).resolves.toBeNull();
    });

    it('prolonge la fenêtre d’inactivité à chaque requête', async () => {
      const ouverture = Date.now();
      const { token } = await sessions.issue(compteA);
      const heures = (n: number) => new Date(ouverture + n * 60 * 60 * 1000);

      // Deux requêtes espacées de 7 h : chacune repousse la limite d'inactivité.
      await expect(sessions.validate(token, heures(4))).resolves.not.toBeNull();
      await expect(sessions.validate(token, heures(11))).resolves.not.toBeNull();

      // Sans la prolongation, 11 h d'inactivité auraient dépassé la limite de 8 h.
      expect(SESSION_IDLE_MS).toBeLessThan(11 * 60 * 60 * 1000);
    });

    it('n’est pas prolongeable au-delà de la durée absolue', async () => {
      const ouverture = Date.now();
      const { token } = await sessions.issue(compteA);
      const heures = (n: number) => new Date(ouverture + n * 60 * 60 * 1000);

      // Session entretenue par une activité régulière…
      await expect(sessions.validate(token, heures(4))).resolves.not.toBeNull();
      await expect(sessions.validate(token, heures(8))).resolves.not.toBeNull();
      await expect(sessions.validate(token, heures(11))).resolves.not.toBeNull();

      // …et pourtant fermée à l'échéance absolue : c'est elle qui limite la
      // durée de vie d'un jeton volé.
      await expect(
        sessions.validate(token, new Date(ouverture + SESSION_ABSOLUTE_MS + 1000)),
      ).resolves.toBeNull();
    });
  });

  // CA-4 : un jeton révoqué ne vaut plus rien.
  describe('déconnexion', () => {
    it('rend le jeton inutilisable immédiatement', async () => {
      const { token } = await sessions.issue(compteA);
      await expect(sessions.validate(token)).resolves.not.toBeNull();

      await sessions.revoke(token);
      await expect(sessions.validate(token)).resolves.toBeNull();
    });

    it('ferme toutes les sessions d’un compte', async () => {
      const a = await sessions.issue(compteA);
      const b = await sessions.issue(compteA);

      const fermees = await sessions.revokeAllForUser(compteA);
      expect(fermees).toBeGreaterThanOrEqual(2);

      await expect(sessions.validate(a.token)).resolves.toBeNull();
      await expect(sessions.validate(b.token)).resolves.toBeNull();
    });

    it('ferme la session d’un compte désactivé entre-temps', async () => {
      const compte = await auth.createUser({
        tenantId: TENANT_A,
        email: 'desactive@exemple.tn',
        password: MOT_DE_PASSE,
      });
      const { token } = await sessions.issue(compte.id);
      await expect(sessions.validate(token)).resolves.not.toBeNull();

      await runWithoutTenant('désactivation', () =>
        prisma.db.user.update({ where: { id: compte.id }, data: { status: 'DISABLED' } }),
      );

      await expect(sessions.validate(token)).resolves.toBeNull();
    });
  });
});
