import { Test } from '@nestjs/testing';
import {
  ERROR_CODES,
  LOCKOUT_THRESHOLD,
  LOCKOUT_WINDOW_MINUTES,
  MFA_BACKUP_CODE_COUNT,
  MFA_CHALLENGE_MAX_ATTEMPTS,
  MFA_SETUP_PATH,
  ROLES,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { API_PREFIX } from '../common/api.constants';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';
import { AuthService } from './auth.service';
import { LoginRateLimitService } from './login-rate-limit.service';
import { MfaService } from './mfa.service';
import { codeTotp, pasCourant } from './totp';

/**
 * Verrouillage après échecs répétés et double authentification (HRP-015),
 * de bout en bout.
 *
 * L'application est montée telle qu'elle tourne : ce qui est vérifié ici est
 * bien ce que reçoit un navigateur.
 */
describe('Verrouillage et double authentification — API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let mfa: MfaService;
  let rateLimit: LoginRateLimitService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const SLUG_A = 'entreprise-a';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    mfa = module.get(MfaService);
    rateLimit = module.get(LoginRateLimitService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // La limitation de débit de `HRP-013` compte les mêmes tentatives : sans
  // cette remise à zéro, c'est elle qui refuserait, et le verrouillage de
  // compte ne serait jamais mis à l'épreuve.
  beforeEach(() => rateLimit.clearAll());

  let compteur = 0;
  /** Crée un compte neuf, pour que les tests ne se marchent pas dessus. */
  const compteNeuf = async (): Promise<{ id: string; email: string }> => {
    compteur += 1;
    const email = `mfa-${compteur}@exemple.tn`;
    const { id } = await auth.createUser({
      tenantId: TENANT_A,
      email,
      password: MOT_DE_PASSE,
    });
    return { id, email };
  };

  const seConnecter = (email: string, password = MOT_DE_PASSE) =>
    request(app.getHttpServer())
      .post(url('/auth/login'))
      .send({ entreprise: SLUG_A, email, password });

  /** Valeur d'un cookie dans un en-tête `Set-Cookie`, ou `undefined`. */
  const cookie = (reponse: request.Response, nom: string): string | undefined => {
    const entetes = reponse.headers['set-cookie'] as unknown as string[] | undefined;
    const pose = (entetes ?? []).find((entete) => entete.startsWith(`${nom}=`));
    // Un `clearCookie` pose une valeur vide : ce n'est pas un cookie utile.
    if (!pose || pose.startsWith(`${nom}=;`)) return undefined;
    return pose.split(';')[0];
  };

  const lireCompte = (id: string) =>
    runWithoutTenant('contrôle', () =>
      prisma.db.user.findUniqueOrThrow({
        where: { id },
        select: {
          failedLoginCount: true,
          lockedUntil: true,
          mfaEnabledAt: true,
          mfaSecret: true,
        },
      }),
    );

  /**
   * Active la MFA sur un compte et rend son secret en clair.
   *
   * L'activation emploie le code de l'intervalle **précédent** — valide, la
   * tolérance de dérive est de ±1. C'est volontaire : l'activation mémorise le
   * pas consommé, et un test qui activerait avec le code de l'intervalle
   * courant se verrait ensuite refuser ce même code à la connexion, par la
   * protection contre le rejeu.
   */
  const activerMfa = async (userId: string): Promise<{ secret: string; codes: string[] }> => {
    const { secret } = await mfa.demarrerConfiguration(userId);
    const codes = await mfa.activer(userId, codeTotp(secret, pasCourant() - 1));
    return { secret, codes: [...codes] };
  };

  // -------------------------------------------------------------------------
  // CA-1 et CA-2 — verrouillage après échecs répétés
  // -------------------------------------------------------------------------
  describe('CA-1 — verrouillage après échecs répétés', () => {
    it('refuse la 6ᵉ tentative même avec le bon mot de passe', async () => {
      const { id, email } = await compteNeuf();

      for (let essai = 0; essai < LOCKOUT_THRESHOLD; essai += 1) {
        rateLimit.clearAll();
        const refus = await seConnecter(email, 'mauvais-mot-de-passe');
        expect(refus.status).toBe(401);
      }

      expect((await lireCompte(id)).failedLoginCount).toBe(LOCKOUT_THRESHOLD);

      // La limitation de débit est vidée : le refus qui suit ne peut venir que
      // du verrou posé en base.
      rateLimit.clearAll();
      const reponse = await seConnecter(email, MOT_DE_PASSE);

      expect(reponse.status).toBe(429);
      expect((reponse.body as { code: string }).code).toBe(ERROR_CODES.RATE_LIMITED);
      expect(cookie(reponse, 'hrp_session')).toBeUndefined();
    });

    it('avertit le titulaire par courriel, sans rien dire de ce qui a été tenté', async () => {
      const { email } = await compteNeuf();

      for (let essai = 0; essai < LOCKOUT_THRESHOLD; essai += 1) {
        rateLimit.clearAll();
        await seConnecter(email, 'mauvais-mot-de-passe');
      }

      const courriels = await runWithoutTenant('contrôle', () =>
        prisma.db.emailMessage.findMany({
          where: { recipient: email, template: 'compte-verrouille' },
          select: { bodyText: true },
        }),
      );

      expect(courriels).toHaveLength(1);
      expect(courriels[0]?.bodyText).toContain(`${LOCKOUT_WINDOW_MINUTES} minutes`);
      // Ni le mot de passe essayé, ni l'adresse d'où venaient les tentatives.
      expect(courriels[0]?.bodyText).not.toContain('mauvais-mot-de-passe');
    });

    it('ne verrouille pas sur une adresse inconnue — il n’y a rien à verrouiller', async () => {
      for (let essai = 0; essai < LOCKOUT_THRESHOLD + 1; essai += 1) {
        rateLimit.clearAll();
        const refus = await seConnecter('personne@exemple.tn', 'peu-importe');
        // Toujours 401, jamais 429 : un 429 dirait que ce compte existe.
        expect(refus.status).toBe(401);
      }
    });
  });

  describe('CA-2 — le verrou se lève seul', () => {
    it('laisse repasser au terme de la fenêtre, sans intervention', async () => {
      const { id, email } = await compteNeuf();

      for (let essai = 0; essai < LOCKOUT_THRESHOLD; essai += 1) {
        rateLimit.clearAll();
        await seConnecter(email, 'mauvais-mot-de-passe');
      }
      expect((await lireCompte(id)).lockedUntil).not.toBeNull();

      // Aucune écriture en base, aucun déblocage : seule l'horloge avance.
      const apres = new Date(Date.now() + (LOCKOUT_WINDOW_MINUTES + 1) * 60 * 1000);
      const compte = await auth.verifyCredentials(
        { tenantId: TENANT_A, email, password: MOT_DE_PASSE },
        apres,
      );

      expect(compte.id).toBe(id);
    });

    it('remet le compteur à zéro dès qu’une session est délivrée', async () => {
      const { id, email } = await compteNeuf();

      for (let essai = 0; essai < LOCKOUT_THRESHOLD - 1; essai += 1) {
        rateLimit.clearAll();
        await seConnecter(email, 'mauvais-mot-de-passe');
      }
      expect((await lireCompte(id)).failedLoginCount).toBe(LOCKOUT_THRESHOLD - 1);

      rateLimit.clearAll();
      expect((await seConnecter(email)).status).toBe(200);

      const apres = await lireCompte(id);
      expect(apres.failedLoginCount).toBe(0);
      expect(apres.lockedUntil).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — second facteur exigé avant toute session
  // -------------------------------------------------------------------------
  describe('CA-3 — code exigé avant la délivrance d’une session', () => {
    it('ne délivre aucune session au mot de passe seul', async () => {
      const { id, email } = await compteNeuf();
      await activerMfa(id);

      const reponse = await seConnecter(email);

      expect(reponse.status).toBe(200);
      expect(reponse.body).toEqual({ statut: 'mfa-requise' });
      expect(cookie(reponse, 'hrp_session')).toBeUndefined();
      expect(cookie(reponse, 'hrp_mfa')).toBeDefined();
    });

    it('le cookie d’épreuve n’ouvre aucun accès', async () => {
      const { id, email } = await compteNeuf();
      await activerMfa(id);

      const connexion = await seConnecter(email);
      const epreuve = cookie(connexion, 'hrp_mfa') as string;

      const reponse = await request(app.getHttpServer())
        .get(url('/auth/moi'))
        .set('Cookie', epreuve);

      expect(reponse.status).toBe(401);
    });

    it('ouvre la session sur présentation du code', async () => {
      const { id, email } = await compteNeuf();
      const { secret } = await activerMfa(id);

      const connexion = await seConnecter(email);
      const reponse = await request(app.getHttpServer())
        .post(url('/auth/mfa/challenge'))
        .set('Cookie', cookie(connexion, 'hrp_mfa') as string)
        .send({ code: codeTotp(secret, pasCourant()) });

      expect(reponse.status).toBe(200);
      expect(reponse.body).toEqual({ destination: '/moi' });
      expect(cookie(reponse, 'hrp_session')).toBeDefined();
    });

    it('refuse un code faux, et ferme l’épreuve après le dernier essai', async () => {
      const { id, email } = await compteNeuf();
      const { secret } = await activerMfa(id);

      const connexion = await seConnecter(email);
      const epreuve = cookie(connexion, 'hrp_mfa') as string;

      for (let essai = 0; essai < MFA_CHALLENGE_MAX_ATTEMPTS; essai += 1) {
        const refus = await request(app.getHttpServer())
          .post(url('/auth/mfa/challenge'))
          .set('Cookie', epreuve)
          .send({ code: '000000' });
        expect(refus.status).toBe(401);
      }

      // L'épreuve est morte : même le bon code n'y change plus rien.
      const apres = await request(app.getHttpServer())
        .post(url('/auth/mfa/challenge'))
        .set('Cookie', epreuve)
        .send({ code: codeTotp(secret, pasCourant()) });

      expect(apres.status).toBe(401);
      // Les codes faux comptent dans la série qui verrouille le compte (CA-1).
      expect((await lireCompte(id)).lockedUntil).not.toBeNull();
    });

    it('refuse de rejouer un code déjà accepté', async () => {
      const { id, email } = await compteNeuf();
      const { secret } = await activerMfa(id);
      const code = codeTotp(secret, pasCourant());

      const premiere = await seConnecter(email);
      expect(
        (
          await request(app.getHttpServer())
            .post(url('/auth/mfa/challenge'))
            .set('Cookie', cookie(premiere, 'hrp_mfa') as string)
            .send({ code })
        ).status,
      ).toBe(200);

      rateLimit.clearAll();
      const seconde = await seConnecter(email);
      const rejeu = await request(app.getHttpServer())
        .post(url('/auth/mfa/challenge'))
        .set('Cookie', cookie(seconde, 'hrp_mfa') as string)
        .send({ code });

      expect(rejeu.status).toBe(401);
    });

    it('ne stocke jamais le secret TOTP en clair', async () => {
      const { id } = await compteNeuf();
      const { secret } = await activerMfa(id);

      const enBase = (await lireCompte(id)).mfaSecret;
      expect(enBase).not.toBeNull();
      expect(enBase).not.toContain(secret);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — codes de secours
  // -------------------------------------------------------------------------
  describe('CA-4 — codes de secours à usage unique', () => {
    it('délivre huit codes à l’activation, et ne les redonne jamais', async () => {
      const { id } = await compteNeuf();
      const { codes } = await activerMfa(id);

      expect(codes).toHaveLength(MFA_BACKUP_CODE_COUNT);
      expect(new Set(codes).size).toBe(MFA_BACKUP_CODE_COUNT);

      const stockes = await runWithoutTenant('contrôle', () =>
        prisma.db.mfaBackupCode.findMany({ where: { userId: id }, select: { codeHash: true } }),
      );
      // Seules les empreintes sont conservées.
      for (const { codeHash } of stockes) {
        expect(codes).not.toContain(codeHash);
        expect(codeHash).toMatch(/^[0-9a-f]{64}$/);
      }
    });

    it('accepte un code de secours à la place du code TOTP', async () => {
      const { id, email } = await compteNeuf();
      const { codes } = await activerMfa(id);

      const connexion = await seConnecter(email);
      const reponse = await request(app.getHttpServer())
        .post(url('/auth/mfa/challenge'))
        .set('Cookie', cookie(connexion, 'hrp_mfa') as string)
        .send({ code: codes[0] as string });

      expect(reponse.status).toBe(200);
      expect(cookie(reponse, 'hrp_session')).toBeDefined();
    });

    it('refuse un code de secours déjà servi', async () => {
      const { id, email } = await compteNeuf();
      const { codes } = await activerMfa(id);
      const code = codes[0] as string;

      const premiere = await seConnecter(email);
      await request(app.getHttpServer())
        .post(url('/auth/mfa/challenge'))
        .set('Cookie', cookie(premiere, 'hrp_mfa') as string)
        .send({ code });

      rateLimit.clearAll();
      const seconde = await seConnecter(email);
      const rejeu = await request(app.getHttpServer())
        .post(url('/auth/mfa/challenge'))
        .set('Cookie', cookie(seconde, 'hrp_mfa') as string)
        .send({ code });

      expect(rejeu.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — MFA imposée par la politique d'entreprise
  // -------------------------------------------------------------------------
  describe('CA-5 — configuration imposée par l’entreprise', () => {
    const imposerLaMfa = (roles: string[]) =>
      runWithoutTenant('politique MFA', () =>
        prisma.db.tenant.update({
          where: { id: TENANT_A },
          data: { mfaRequiredRoles: roles },
        }),
      );

    afterEach(() => imposerLaMfa([]));

    it('envoie le compte sur la configuration, et nulle part ailleurs', async () => {
      const { email } = await compteNeuf();
      await imposerLaMfa([ROLES.EMPLOYEE]);

      const reponse = await seConnecter(email);

      expect(reponse.status).toBe(200);
      expect(reponse.body).toEqual({ statut: 'session', destination: MFA_SETUP_PATH });

      const session = cookie(reponse, 'hrp_session') as string;
      const moi = await request(app.getHttpServer()).get(url('/auth/moi')).set('Cookie', session);
      expect(moi.status).toBe(200);
      expect((moi.body as { mfaSetupRequired: boolean }).mfaSetupRequired).toBe(true);
      expect((moi.body as { destination: string }).destination).toBe(MFA_SETUP_PATH);
    });

    it('refuse tout endpoint qui ne sert pas à lever la contrainte', async () => {
      const { email } = await compteNeuf();
      await imposerLaMfa([ROLES.EMPLOYEE]);

      const session = cookie(await seConnecter(email), 'hrp_session') as string;

      // La désactivation n'est pas ouverte en configuration imposée : ce
      // serait l'issue de secours qui viderait l'exigence de son sens.
      const refus = await request(app.getHttpServer())
        .post(url('/auth/mfa/desactivation'))
        .set('Cookie', session)
        .send({ password: MOT_DE_PASSE });

      expect(refus.status).toBe(403);
      expect((refus.body as { code: string }).code).toBe(ERROR_CODES.FORBIDDEN);
    });

    it('libère la session dès l’activation, sans reconnexion', async () => {
      const { email } = await compteNeuf();
      await imposerLaMfa([ROLES.EMPLOYEE]);

      const session = cookie(await seConnecter(email), 'hrp_session') as string;

      const configuration = await request(app.getHttpServer())
        .post(url('/auth/mfa/configuration'))
        .set('Cookie', session)
        .send({});
      expect(configuration.status).toBe(200);

      const secret = (configuration.body as { secret: string }).secret;
      const activation = await request(app.getHttpServer())
        .post(url('/auth/mfa/activation'))
        .set('Cookie', session)
        .send({ code: codeTotp(secret, pasCourant()) });

      expect(activation.status).toBe(200);
      expect((activation.body as { codesDeSecours: string[] }).codesDeSecours).toHaveLength(
        MFA_BACKUP_CODE_COUNT,
      );

      // La même session, qui refusait tout à l'instant, passe maintenant.
      const moi = await request(app.getHttpServer()).get(url('/auth/moi')).set('Cookie', session);
      expect((moi.body as { mfaSetupRequired: boolean }).mfaSetupRequired).toBe(false);
      expect((moi.body as { destination: string }).destination).toBe('/moi');
    });

    it('refuse la désactivation tant que la politique l’impose', async () => {
      const { id, email } = await compteNeuf();
      const { secret } = await activerMfa(id);
      await imposerLaMfa([ROLES.EMPLOYEE]);

      const connexion = await seConnecter(email);
      const epreuve = await request(app.getHttpServer())
        .post(url('/auth/mfa/challenge'))
        .set('Cookie', cookie(connexion, 'hrp_mfa') as string)
        .send({ code: codeTotp(secret, pasCourant()) });

      const session = cookie(epreuve, 'hrp_session');
      expect(session).toBeDefined();

      // Une exigence que son destinataire peut lever n'est pas une exigence.
      const refus = await request(app.getHttpServer())
        .post(url('/auth/mfa/desactivation'))
        .set('Cookie', session as string)
        .send({ password: MOT_DE_PASSE });

      expect(refus.status).toBe(403);
    });

    it('laisse désactiver lorsque la politique ne l’impose pas', async () => {
      const { id, email } = await compteNeuf();
      const { secret } = await activerMfa(id);

      const connexion = await seConnecter(email);
      const epreuve = await request(app.getHttpServer())
        .post(url('/auth/mfa/challenge'))
        .set('Cookie', cookie(connexion, 'hrp_mfa') as string)
        .send({ code: codeTotp(secret, pasCourant()) });

      const session = cookie(epreuve, 'hrp_session') as string;

      // Mot de passe faux : la désactivation est refusée.
      const refus = await request(app.getHttpServer())
        .post(url('/auth/mfa/desactivation'))
        .set('Cookie', session)
        .send({ password: 'pas-le-bon-mot-de-passe' });
      expect(refus.status).toBe(401);

      const succes = await request(app.getHttpServer())
        .post(url('/auth/mfa/desactivation'))
        .set('Cookie', session)
        .send({ password: MOT_DE_PASSE });

      expect(succes.status).toBe(204);

      const apres = await lireCompte(id);
      expect(apres.mfaEnabledAt).toBeNull();
      expect(apres.mfaSecret).toBeNull();
    });
  });
});
