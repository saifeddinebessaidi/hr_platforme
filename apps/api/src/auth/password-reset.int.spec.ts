import { ERROR_CODES, RESET_TOKEN_TTL_MINUTES } from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { AccountLockoutService } from './account-lockout.service';
import { AuthService } from './auth.service';
import {
  PasswordResetService,
  RESET_REQUESTS_PER_WINDOW,
  RESET_TOKEN_TTL_MS,
  prenomProvisoire,
} from './password-reset.service';
import { PasswordService } from './password.service';
import { SessionService, hashToken } from './session.service';
import type { TenantCible } from './tenant-resolver.service';

/**
 * Récupération de mot de passe (HRP-014).
 *
 * Le fil conducteur est la **non-énumération** : rien, dans la réponse ni dans
 * le courriel envoyé, ne doit permettre de savoir si un compte existe.
 */
describe('Réinitialisation de mot de passe — intégration', () => {
  const prisma = new PrismaService();
  const passwords = new PasswordService();
  const sessions = new SessionService(prisma);
  const mail = new MailService(prisma);
  const lockout = new AccountLockoutService(prisma, mail);
  const auth = new AuthService(prisma, passwords, sessions, lockout);
  const service = new PasswordResetService(prisma, passwords, sessions, mail);

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const NOUVEAU = 'un-tout-autre-mot-de-passe';

  const cibleA: TenantCible = { kind: 'entreprise', tenantId: TENANT_A, slug: 'entreprise-a' };
  const cibleInconnue: TenantCible = { kind: 'inconnue', slug: 'nexiste-pas' };

  let compteA: string;

  /** Jetons mis en file, lus depuis les courriels réellement produits. */
  const liensEnvoyes = async (): Promise<string[]> => {
    const messages = await runWithoutTenant('contrôle', () =>
      prisma.db.emailMessage.findMany({
        where: { template: 'reinitialisation-mot-de-passe' },
        select: { bodyText: true },
        orderBy: { createdAt: 'asc' },
      }),
    );
    return messages.flatMap((message) => {
      const trouve = /jeton=([A-Za-z0-9_-]+)/.exec(message.bodyText);
      return trouve?.[1] ? [trouve[1]] : [];
    });
  };

  const compterCourriels = (template?: string) =>
    runWithoutTenant('contrôle', () =>
      prisma.db.emailMessage.count(template ? { where: { template } } : {}),
    );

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

    const desactive = await auth.createUser({
      tenantId: TENANT_A,
      email: 'desactive@exemple.tn',
      password: MOT_DE_PASSE,
    });
    await runWithoutTenant('préparation', () =>
      prisma.db.user.update({ where: { id: desactive.id }, data: { status: 'DISABLED' } }),
    );
  });

  beforeEach(async () => {
    service.clearRateLimit();
    await runWithoutTenant('nettoyage', async () => {
      await prisma.db.emailMessage.deleteMany({});
      await prisma.db.passwordResetToken.deleteMany({});
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy();
  });

  // ---------------------------------------------------------------------------
  // CA-1 — aucune énumération
  // ---------------------------------------------------------------------------
  describe('CA-1 — demande', () => {
    it('envoie un lien pour un compte actif', async () => {
      await service.requestReset({ cible: cibleA, email: 'alice@exemple.tn' });

      expect(await compterCourriels('reinitialisation-mot-de-passe')).toBe(1);
      expect(await liensEnvoyes()).toHaveLength(1);
    });

    it.each([
      ['adresse inconnue', cibleA, 'personne@exemple.tn'],
      ['compte désactivé', cibleA, 'desactive@exemple.tn'],
      ['entreprise inexistante', cibleInconnue, 'alice@exemple.tn'],
    ])('n’envoie aucun courriel — %s', async (_cas, cible, email) => {
      await expect(service.requestReset({ cible, email })).resolves.toBeUndefined();
      expect(await compterCourriels()).toBe(0);
    });

    it('ne lève jamais : l’appelant répond la même chose dans tous les cas', async () => {
      for (const email of ['alice@exemple.tn', 'personne@exemple.tn']) {
        service.clearRateLimit();
        await expect(service.requestReset({ cible: cibleA, email })).resolves.toBeUndefined();
      }
    });

    it('accepte une adresse saisie dans une autre casse', async () => {
      await service.requestReset({ cible: cibleA, email: '  Alice@Exemple.TN ' });
      expect(await compterCourriels('reinitialisation-mot-de-passe')).toBe(1);
    });

    it('vise le compte de la bonne entreprise', async () => {
      await service.requestReset({ cible: cibleA, email: 'alice@exemple.tn' });

      const jetons = await runWithoutTenant('contrôle', () =>
        prisma.db.passwordResetToken.findMany({ select: { userId: true } }),
      );
      expect(jetons).toEqual([{ userId: compteA }]);
    });

    it('ne stocke que l’empreinte du jeton', async () => {
      await service.requestReset({ cible: cibleA, email: 'alice@exemple.tn' });
      const [jeton] = await liensEnvoyes();

      const enregistrement = await runWithoutTenant('contrôle', () =>
        prisma.db.passwordResetToken.findFirst({ select: { tokenHash: true } }),
      );
      expect(enregistrement?.tokenHash).toBe(hashToken(jeton as string));
      expect(enregistrement?.tokenHash).not.toBe(jeton);
    });

    /** Le courriel ne doit porter que le lien — aucune donnée RH (HRP-029, CA-3). */
    it('n’envoie qu’un lien, sans donnée sur le compte', async () => {
      await service.requestReset({ cible: cibleA, email: 'alice@exemple.tn' });
      const message = await runWithoutTenant('contrôle', () =>
        prisma.db.emailMessage.findFirst({ select: { bodyText: true } }),
      );
      expect(message?.bodyText).toContain(`${RESET_TOKEN_TTL_MINUTES} minutes`);
      expect(message?.bodyText).toContain('aucune information confidentielle');
    });
  });

  // ---------------------------------------------------------------------------
  // CA-5 — plus de 3 demandes en 15 minutes
  // ---------------------------------------------------------------------------
  describe('CA-5 — quota de demandes', () => {
    it('ignore silencieusement au-delà de trois demandes', async () => {
      for (let n = 0; n <= RESET_REQUESTS_PER_WINDOW; n += 1) {
        await service.requestReset({ cible: cibleA, email: 'alice@exemple.tn' });
      }

      // La quatrième n'a produit ni courriel ni erreur : un 429 aurait dit à
      // un attaquant qu'il a trouvé un compte digne d'être protégé.
      expect(await compterCourriels('reinitialisation-mot-de-passe')).toBe(
        RESET_REQUESTS_PER_WINDOW,
      );
    });

    it('rouvre le quota après la fenêtre', async () => {
      const debut = new Date();
      for (let n = 0; n < RESET_REQUESTS_PER_WINDOW; n += 1) {
        await service.requestReset({ cible: cibleA, email: 'alice@exemple.tn' }, debut);
      }

      const plusTard = new Date(debut.getTime() + 16 * 60_000);
      await service.requestReset({ cible: cibleA, email: 'alice@exemple.tn' }, plusTard);

      expect(await compterCourriels('reinitialisation-mot-de-passe')).toBe(
        RESET_REQUESTS_PER_WINDOW + 1,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Réinitialisation
  // ---------------------------------------------------------------------------
  describe('réinitialisation', () => {
    /** Demande un lien et rend le **dernier** jeton envoyé, pas le premier. */
    const demander = async (): Promise<string> => {
      await service.requestReset({ cible: cibleA, email: 'alice@exemple.tn' });
      const jetons = await liensEnvoyes();
      const jeton = jetons[jetons.length - 1];
      if (!jeton) throw new Error('aucun lien envoyé');
      return jeton;
    };

    const capturer = async (f: () => Promise<unknown>): Promise<ApiException> => {
      try {
        await f();
        throw new Error('l’appel aurait dû échouer');
      } catch (erreur) {
        return erreur as ApiException;
      }
    };

    afterEach(async () => {
      // Le mot de passe est remis en état : les cas suivants repartent du même point.
      await runWithoutTenant('restauration', async () => {
        const hash = await passwords.hash(MOT_DE_PASSE);
        await prisma.db.user.update({
          where: { id: compteA },
          data: { passwordHash: hash },
        });
      });
    });

    it('change le mot de passe et permet de se connecter avec le nouveau', async () => {
      const jeton = await demander();
      await service.resetPassword(jeton, NOUVEAU);

      await expect(
        auth.authenticate({ tenantId: TENANT_A, email: 'alice@exemple.tn', password: NOUVEAU }),
      ).resolves.toBeDefined();
      await expect(
        auth.authenticate({
          tenantId: TENANT_A,
          email: 'alice@exemple.tn',
          password: MOT_DE_PASSE,
        }),
      ).rejects.toMatchObject({ code: ERROR_CODES.UNAUTHENTICATED });
    });

    // CA-2
    it('refuse un jeton déjà servi', async () => {
      const jeton = await demander();
      await service.resetPassword(jeton, NOUVEAU);

      const erreur = await capturer(() => service.resetPassword(jeton, 'encore-un-autre-mdp'));
      expect(erreur.code).toBe(ERROR_CODES.CONFLICT);
    });

    // CA-3
    it('refuse un jeton de plus de soixante minutes', async () => {
      const jeton = await demander();
      const tropTard = new Date(Date.now() + RESET_TOKEN_TTL_MS + 1000);

      const erreur = await capturer(() => service.resetPassword(jeton, NOUVEAU, tropTard));
      expect(erreur.code).toBe(ERROR_CODES.CONFLICT);
    });

    /**
     * Jeton inconnu, expiré ou déjà servi : le même refus. Distinguer les trois
     * dirait à qui essaie des jetons au hasard lequel a existé.
     */
    it('refuse un jeton inconnu avec exactement le même message', async () => {
      const jeton = await demander();
      await service.resetPassword(jeton, NOUVEAU);

      const servi = await capturer(() => service.resetPassword(jeton, NOUVEAU));
      const inconnu = await capturer(() => service.resetPassword('jeton-inexistant', NOUVEAU));
      const expire = await capturer(() =>
        service.resetPassword(jeton, NOUVEAU, new Date(Date.now() + RESET_TOKEN_TTL_MS + 1000)),
      );

      expect(inconnu.code).toBe(servi.code);
      expect(inconnu.message).toBe(servi.message);
      expect(expire.message).toBe(servi.message);
    });

    it('invalide le jeton précédent quand une nouvelle demande est faite', async () => {
      const premier = await demander();
      const second = await demander();
      expect(second).not.toBe(premier);

      const erreur = await capturer(() => service.resetPassword(premier, NOUVEAU));
      expect(erreur.code).toBe(ERROR_CODES.CONFLICT);
      await expect(service.resetPassword(second, NOUVEAU)).resolves.toBeUndefined();
    });

    // CA-4
    it('révoque toutes les sessions et envoie une notification', async () => {
      const jeton = await demander();
      const a = await sessions.issue(compteA);
      const b = await sessions.issue(compteA);

      await service.resetPassword(jeton, NOUVEAU);

      await expect(sessions.validate(a.token)).resolves.toBeNull();
      await expect(sessions.validate(b.token)).resolves.toBeNull();
      expect(await compterCourriels('mot-de-passe-modifie')).toBe(1);
    });

    /** Un mot de passe refusé ne doit pas consommer le lien de l'utilisateur. */
    it('refuse un mot de passe trop court sans consommer le jeton', async () => {
      const jeton = await demander();

      const erreur = await capturer(() => service.resetPassword(jeton, 'court'));
      expect(erreur.code).toBe(ERROR_CODES.VALIDATION_FAILED);

      await expect(service.resetPassword(jeton, NOUVEAU)).resolves.toBeUndefined();
    });

    it('ne divulgue ni le mot de passe ni l’adresse dans le message d’erreur', async () => {
      const erreur = await capturer(() => service.resetPassword('inexistant', NOUVEAU));
      expect(erreur.message).not.toContain(NOUVEAU);
      expect(erreur.message).not.toContain('alice@exemple.tn');
    });
  });
});

describe('prenomProvisoire', () => {
  it('tire un prénom lisible de la partie locale de l’adresse', () => {
    expect(prenomProvisoire('alice@exemple.tn')).toBe('Alice');
    expect(prenomProvisoire('jean.dupont@exemple.tn')).toBe('Jean');
    expect(prenomProvisoire('marie-claire@exemple.tn')).toBe('Marie');
  });

  it('retombe sur une formule neutre quand il n’y a rien à tirer', () => {
    expect(prenomProvisoire('@exemple.tn')).toBe('bonjour');
  });
});
