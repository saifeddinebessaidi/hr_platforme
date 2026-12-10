import { Test } from '@nestjs/testing';
import { ERROR_CODES } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { API_PREFIX } from '../common/api.constants';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { AuthService } from './auth.service';
import { LoginRateLimitService, RATE_LIMIT_PER_ACCOUNT } from './login-rate-limit.service';
import { SessionService, hashToken } from './session.service';

/**
 * Connexion et déconnexion, de bout en bout (HRP-013).
 *
 * L'application est montée telle qu'elle tourne — chaîne de middlewares
 * complète, filtre d'erreurs global, préfixe d'URL — pour que ce qui est
 * vérifié ici soit bien ce que reçoit un navigateur.
 */
describe('Connexion et déconnexion — API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let sessions: SessionService;
  let rateLimit: LoginRateLimitService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  /** Slugs posés par `seedTenants`. */
  const SLUG_A = 'entreprise-a';
  const SLUG_B = 'entreprise-b';

  let compteA: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    sessions = module.get(SessionService);
    rateLimit = module.get(LoginRateLimitService);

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
    await auth.createUser({
      tenantId: null,
      email: 'operateur@hrp.tn',
      password: MOT_DE_PASSE,
    });

    const desactive = await auth.createUser({
      tenantId: TENANT_A,
      email: 'desactive@exemple.tn',
      password: MOT_DE_PASSE,
    });
    await runWithoutTenant('préparation du test', () =>
      prisma.db.user.update({ where: { id: desactive.id }, data: { status: 'DISABLED' } }),
    );
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // Les tests appellent la connexion bien plus souvent qu'un humain depuis une
  // même adresse : sans cela, la limitation de débit ferait échouer la suite.
  beforeEach(() => rateLimit.clearAll());

  const seConnecter = (corps: Record<string, unknown>) =>
    request(app.getHttpServer()).post(url('/auth/login')).send(corps);

  /** Valeur du cookie de session dans un en-tête `Set-Cookie`. */
  const cookieDeSession = (reponse: request.Response): string => {
    const entetes = reponse.headers['set-cookie'] as unknown as string[] | undefined;
    const pose = (entetes ?? []).find((entete) => entete.startsWith('hrp_session='));
    if (!pose) throw new Error('aucun cookie de session posé');
    return pose.split(';')[0] ?? '';
  };

  // -------------------------------------------------------------------------
  // CA-1 — identifiants valides, destination selon le rôle
  // -------------------------------------------------------------------------
  describe('CA-1 — connexion réussie', () => {
    it('ouvre une session et renvoie la destination de l’employé', async () => {
      const reponse = await seConnecter({
        entreprise: SLUG_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });

      expect(reponse.status).toBe(200);
      expect(reponse.body).toEqual({ statut: 'session', destination: '/moi' });
    });

    it('envoie l’opérateur plateforme sur la console, hors entreprise', async () => {
      const reponse = await seConnecter({ email: 'operateur@hrp.tn', password: MOT_DE_PASSE });

      expect(reponse.status).toBe(200);
      expect(reponse.body).toEqual({ statut: 'session', destination: '/console/entreprises' });
    });

    it('pose un cookie httpOnly et ne renvoie jamais le jeton dans le corps', async () => {
      const reponse = await seConnecter({
        entreprise: SLUG_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });

      const entetes = reponse.headers['set-cookie'] as unknown as string[];
      const pose = entetes.find((entete) => entete.startsWith('hrp_session='));
      expect(pose).toMatch(/HttpOnly/i);
      expect(pose).toMatch(/SameSite=Lax/i);
      expect(pose).toMatch(/Path=\//i);

      // Le corps ne porte que la destination : aucun jeton exploitable par un script.
      expect(Object.keys(reponse.body as object).sort()).toEqual(['destination', 'statut']);
    });

    it('accepte l’entreprise par sous-domaine, sans champ dans le corps', async () => {
      const reponse = await request(app.getHttpServer())
        .post(url('/auth/login'))
        .set('Host', `${SLUG_A}.rh.exemple.tn`)
        .send({ email: 'alice@exemple.tn', password: MOT_DE_PASSE });

      expect(reponse.status).toBe(200);
    });

    it('ouvre la session de la bonne entreprise lorsque l’adresse existe dans les deux', async () => {
      const connexionA = await seConnecter({
        entreprise: SLUG_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });
      const connexionB = await seConnecter({
        entreprise: SLUG_B,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });

      const moiA = await request(app.getHttpServer())
        .get(url('/auth/moi'))
        .set('Cookie', cookieDeSession(connexionA));
      const moiB = await request(app.getHttpServer())
        .get(url('/auth/moi'))
        .set('Cookie', cookieDeSession(connexionB));

      expect(moiA.body.tenantId).toBe(TENANT_A);
      expect(moiB.body.tenantId).toBe(TENANT_B);
      expect(moiA.body.userId).not.toBe(moiB.body.userId);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 et CA-3 — message neutre, aucune énumération
  // -------------------------------------------------------------------------
  describe('CA-2 et CA-3 — échecs indiscernables', () => {
    const cas = {
      'adresse inconnue': { entreprise: SLUG_A, email: 'personne@exemple.tn' },
      'mot de passe faux': { entreprise: SLUG_A, email: 'alice@exemple.tn' },
      'compte désactivé': { entreprise: SLUG_A, email: 'desactive@exemple.tn' },
      'entreprise inconnue': { entreprise: 'entreprise-inexistante', email: 'alice@exemple.tn' },
    };

    it('renvoie 401 et exactement le même corps dans tous les cas', async () => {
      const corpsRecus: unknown[] = [];

      for (const [, identifiants] of Object.entries(cas)) {
        rateLimit.clearAll();
        const reponse = await seConnecter({
          ...identifiants,
          // Le mot de passe correct ne doit rien changer pour un compte
          // désactivé (CA-3) ; il est faux pour « mot de passe faux ».
          password:
            identifiants.email === 'alice@exemple.tn' && identifiants.entreprise === SLUG_A
              ? 'mot-de-passe-totalement-faux'
              : MOT_DE_PASSE,
        });

        expect(reponse.status).toBe(401);
        expect(reponse.headers['set-cookie']).toBeUndefined();

        const { traceId: _traceId, ...corps } = reponse.body as Record<string, unknown>;
        corpsRecus.push(corps);
      }

      // `traceId` mis à part — il change à chaque requête — les corps sont
      // identiques : rien ne distingue un compte existant d'un compte absent.
      const [premier] = corpsRecus;
      for (const corps of corpsRecus) expect(corps).toEqual(premier);
      expect(premier).toEqual({
        code: ERROR_CODES.UNAUTHENTICATED,
        message: 'Invalid credentials',
      });
    });

    it('ne divulgue ni l’adresse ni le mot de passe dans la réponse', async () => {
      const reponse = await seConnecter({
        entreprise: SLUG_A,
        email: 'alice@exemple.tn',
        password: 'mot-de-passe-totalement-faux',
      });

      const corps = JSON.stringify(reponse.body);
      expect(corps).not.toContain('alice@exemple.tn');
      expect(corps).not.toContain('mot-de-passe-totalement-faux');
    });

    it('refuse un corps invalide en 422, sans toucher aux comptes', async () => {
      const reponse = await seConnecter({ entreprise: SLUG_A, email: 'pas-une-adresse' });

      expect(reponse.status).toBe(422);
      expect(reponse.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      // Le détail ne contient jamais la valeur reçue (ADR 0002).
      expect(JSON.stringify(reponse.body)).not.toContain('pas-une-adresse');
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — déconnexion, révocation serveur, rien en cache
  // -------------------------------------------------------------------------
  describe('CA-4 — déconnexion', () => {
    it('révoque la session côté serveur et refuse l’appel suivant', async () => {
      const connexion = await seConnecter({
        entreprise: SLUG_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });
      const cookie = cookieDeSession(connexion);

      const avant = await request(app.getHttpServer()).get(url('/auth/moi')).set('Cookie', cookie);
      expect(avant.status).toBe(200);

      const deconnexion = await request(app.getHttpServer())
        .post(url('/auth/logout'))
        .set('Cookie', cookie);
      expect(deconnexion.status).toBe(204);

      // Le jeton est révoqué en base, pas seulement oublié du navigateur :
      // un jeton copié avant la déconnexion ne vaut plus rien.
      const jeton = cookie.slice('hrp_session='.length);
      const session = await runWithoutTenant('contrôle', () =>
        prisma.db.session.findUnique({
          where: { tokenHash: hashToken(decodeURIComponent(jeton)) },
          select: { revokedAt: true },
        }),
      );
      expect(session?.revokedAt).toBeInstanceOf(Date);

      const apres = await request(app.getHttpServer()).get(url('/auth/moi')).set('Cookie', cookie);
      expect(apres.status).toBe(401);
      expect(apres.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it('efface le cookie du navigateur', async () => {
      const connexion = await seConnecter({
        entreprise: SLUG_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });

      const deconnexion = await request(app.getHttpServer())
        .post(url('/auth/logout'))
        .set('Cookie', cookieDeSession(connexion));

      const entetes = deconnexion.headers['set-cookie'] as unknown as string[];
      expect(entetes.some((entete) => /^hrp_session=;/.test(entete))).toBe(true);
    });

    /** Sans `no-store`, le retour arrière peut réafficher une réponse authentifiée. */
    it('interdit la mise en cache des réponses authentifiées', async () => {
      const connexion = await seConnecter({
        entreprise: SLUG_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });
      expect(connexion.headers['cache-control']).toContain('no-store');

      const moi = await request(app.getHttpServer())
        .get(url('/auth/moi'))
        .set('Cookie', cookieDeSession(connexion));
      expect(moi.headers['cache-control']).toContain('no-store');
    });

    it('reste silencieuse et idempotente sans session', async () => {
      const sansCookie = await request(app.getHttpServer()).post(url('/auth/logout'));
      expect(sansCookie.status).toBe(204);

      const jetonInvente = await request(app.getHttpServer())
        .post(url('/auth/logout'))
        .set('Cookie', 'hrp_session=jeton-invente');
      expect(jetonInvente.status).toBe(204);
    });
  });

  // -------------------------------------------------------------------------
  // Endpoint protégé et limitation de débit
  // -------------------------------------------------------------------------
  describe('endpoint protégé', () => {
    it('refuse sans cookie', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/auth/moi'));
      expect(reponse.status).toBe(401);
    });

    it('refuse un jeton inconnu', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/auth/moi'))
        .set('Cookie', 'hrp_session=jeton-inconnu');
      expect(reponse.status).toBe(401);
    });

    it('refuse une session révoquée entre-temps', async () => {
      const connexion = await seConnecter({
        entreprise: SLUG_A,
        email: 'alice@exemple.tn',
        password: MOT_DE_PASSE,
      });
      const cookie = cookieDeSession(connexion);

      // Changement de mot de passe, désactivation : toutes les sessions tombent.
      await sessions.revokeAllForUser(compteA);

      const reponse = await request(app.getHttpServer())
        .get(url('/auth/moi'))
        .set('Cookie', cookie);
      expect(reponse.status).toBe(401);
    });
  });

  describe('limitation de débit', () => {
    it('renvoie 429 après trop de tentatives sur le même compte', async () => {
      rateLimit.clearAll();

      for (let n = 0; n < RATE_LIMIT_PER_ACCOUNT; n += 1) {
        await seConnecter({
          entreprise: SLUG_A,
          email: 'cible@exemple.tn',
          password: `faux-${n}`,
        });
      }

      const refus = await seConnecter({
        entreprise: SLUG_A,
        email: 'cible@exemple.tn',
        password: 'faux-encore',
      });

      expect(refus.status).toBe(429);
      expect(refus.body.code).toBe(ERROR_CODES.RATE_LIMITED);
    });
  });
});
