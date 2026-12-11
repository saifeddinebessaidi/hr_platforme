import { createHash } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ROLES, type ConfigurationSsoInput } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { PermissionCatalogService } from '../../authz/permission-catalog.service';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { RolesService } from '../../authz/roles.service';
import { API_PREFIX } from '../../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { flushAuditEvents } from '../../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../../common/tenant/tenant-context';
import { getEnv } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { EMPREINTE_INUTILISABLE } from '../../users/invitation.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../../test/db';
import {
  CERTIFICAT_IDP,
  cleOidc,
  idDeRequeteSaml,
  jetonIdentite,
  reponseJson,
  reponseSamlSignee,
  type CleOidc,
} from '../../../test/sso-services-fixtures';
import { AuthService } from '../auth.service';
import { LoginRateLimitService } from '../login-rate-limit.service';
import { hashToken } from '../session.service';
import { ConfigurationSsoService, parametresPlateforme } from './configuration-sso.service';
import { ConnexionSsoService } from './connexion-sso.service';
import { empreinte } from './oidc';

/**
 * Connexion par le fournisseur d'identité, de bout en bout (`HRP-133`).
 *
 * L'application est montée telle qu'elle tourne, et le navigateur est joué
 * par `supertest` : cookie de liaison, redirections, cookie de session. Le
 * fournisseur, lui, est **simulé sur le poste** — les points OIDC (jeton,
 * clés) sont servis par une doublure de `fetch`, qui refuse toute autre
 * adresse, et les réponses SAML sont signées par la clé de test du banc
 * d'essai. Rien ne sort.
 *
 *  • `CA-1` — OIDC : redirection avec PKCE, retour authentifié ;
 *  • `CA-2` / `CA-3` — identité inconnue, avec et sans approvisionnement ;
 *  • `CA-4` / `CA-5` — le mot de passe réservé aux secours, qui coupent le SSO ;
 *  • `CA-7` — deux entreprises au même fournisseur ;
 *  • `CA-8` — réponse altérée, rejetée et consignée sans l'assertion ;
 *  • `CA-9` — un compte coupé ne rentre pas, même authentifié chez le fournisseur.
 */
describe('Connexion SSO — parcours', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let configurations: ConfigurationSsoService;
  let connexion: ConnexionSsoService;
  let rateLimit: LoginRateLimitService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const SLUG_A = 'entreprise-a';
  const SLUG_B = 'entreprise-b';

  const IDP = 'https://idp.exemple.tn';
  const IDP_SAML = 'https://idp.exemple.tn/saml';
  const CLIENT = 'plateforme-rh';
  const SECRET = 'secret-du-client-tres-confidentiel';

  let ownerA = '';
  let aliceA = '';
  let bobA = '';
  let desactiveA = '';
  let inviteA = '';
  let adminB = '';
  let aliceB = '';
  let cookieOwnerA = '';

  // -------------------------------------------------------------------------
  // Le fournisseur simulé
  // -------------------------------------------------------------------------

  const cle1 = cleOidc('cle-1');
  const cle2 = cleOidc('cle-2');
  const cle3 = cleOidc('cle-3');

  /** Ce que le point de jeton rendra au prochain échange. */
  let pointJeton: () => Response | Promise<Response> = () => reponseJson({}, 500);
  /** Ce que le point de clés publie. */
  let pointCles: () => Response = () => reponseJson({ keys: [cle1.jwk] });
  const appelsJeton: { corps: URLSearchParams; autorisation: string }[] = [];
  let appelsCles = 0;
  let fetchSpy: jest.SpyInstance;

  const OIDC: ConfigurationSsoInput = {
    protocole: 'OIDC',
    emetteur: IDP,
    clientId: CLIENT,
    clientSecret: SECRET,
    pointAutorisation: `${IDP}/authorize`,
    pointJeton: `${IDP}/token`,
    pointCles: `${IDP}/jwks`,
    domaines: ['a.tn'],
    approvisionnement: false,
    comptesSecours: [],
    active: true,
  };

  const SAML = (secours: string): ConfigurationSsoInput => ({
    protocole: 'SAML',
    emetteur: IDP_SAML,
    pointConnexion: `${IDP}/saml/sso`,
    certificat: CERTIFICAT_IDP,
    attributEmail: null,
    domaines: ['a.tn'],
    approvisionnement: false,
    comptesSecours: [secours],
    active: true,
  });

  const configurer = (tenantId: string, acteur: string, entree: ConfigurationSsoInput) =>
    runWithTenant(tenantId, () => configurations.enregistrer(entree, acteur, new Map()));

  const activer = (tenantId: string, active: boolean) =>
    runWithTenant(tenantId, async () => {
      await prisma.db.ssoConfiguration.updateMany({
        data: { enabled: active, enabledAt: active ? new Date() : null },
      });
    });

  // -------------------------------------------------------------------------
  // Le navigateur
  // -------------------------------------------------------------------------

  interface Depart {
    location: URL;
    state: string;
    lien: string;
    setCookie: string;
  }

  const cookies = (reponse: request.Response): string[] =>
    (reponse.headers['set-cookie'] as unknown as string[] | undefined) ?? [];

  const demarrer = async (slug: string = SLUG_A): Promise<Depart> => {
    const reponse = await request(app.getHttpServer())
      .get(url('/auth/sso/demarrer'))
      .query({ entreprise: slug })
      .expect(303);
    const location = new URL(reponse.headers['location'] as string);
    const setCookie = cookies(reponse).find((c) => c.startsWith('hrp_sso=')) ?? '';
    const lien = setCookie.split(';')[0]?.slice('hrp_sso='.length) ?? '';
    const state =
      location.searchParams.get('state') ?? location.searchParams.get('RelayState') ?? '';
    return { location, state, lien, setCookie };
  };

  const retourOidc = (query: Record<string, string>, lien?: string) => {
    const appel = request(app.getHttpServer()).get(url('/auth/sso/oidc/retour')).query(query);
    return lien === undefined ? appel : appel.set('Cookie', `hrp_sso=${lien}`);
  };

  const acs = (corps: Record<string, string>) =>
    request(app.getHttpServer()).post(url('/auth/sso/saml/acs')).type('form').send(corps);

  const finaliser = (state: string, lien?: string) => {
    const appel = request(app.getHttpServer())
      .get(url('/auth/sso/saml/finaliser'))
      .query({ state });
    return lien === undefined ? appel : appel.set('Cookie', `hrp_sso=${lien}`);
  };

  /** Le motif porté par la redirection vers l'écran de connexion, ou `null`. */
  const motif = (reponse: request.Response): string | null => {
    const location = new URL(reponse.headers['location'] as string);
    expect(location.pathname).toBe('/connexion');
    return location.searchParams.get('sso');
  };

  /** Le compte de la session posée par la réponse, ou `null`. */
  const compteDeLaSession = async (reponse: request.Response): Promise<string | null> => {
    const pose = cookies(reponse).find((c) => c.startsWith('hrp_session='));
    if (!pose) return null;
    const jeton = pose.split(';')[0]?.slice('hrp_session='.length) ?? '';
    const session = await runWithoutTenant('lecture de session (test)', () =>
      prisma.db.session.findUnique({ where: { tokenHash: hashToken(jeton) } }),
    );
    return session?.userId ?? null;
  };

  const tentative = (state: string) =>
    runWithoutTenant('lecture de tentative (test)', () =>
      prisma.db.ssoAttempt.findUniqueOrThrow({ where: { stateHash: empreinte(state) } }),
    );

  const refus = async (tenantId: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { tenantId, action: AUDIT_ACTIONS.CONNEXION_SSO_REFUSEE },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  const dernierRefus = async (tenantId: string = TENANT_A) => {
    const lignes = await refus(tenantId);
    return lignes[lignes.length - 1];
  };

  /** Les revendications d'un jeton d'identité valide pour la tentative. */
  const revendications = (depart: Depart, autres: Record<string, unknown> = {}) => {
    const maintenant = Math.floor(Date.now() / 1000);
    return {
      iss: IDP,
      aud: CLIENT,
      iat: maintenant,
      exp: maintenant + 300,
      nonce: depart.location.searchParams.get('nonce'),
      email_verified: true,
      ...autres,
    };
  };

  /** Démarre, prépare le jeton que servira le fournisseur, et revient. */
  const parcoursOidc = async (
    autres: Record<string, unknown>,
    cle: CleOidc = cle1,
  ): Promise<{ depart: Depart; reponse: request.Response; jeton: string }> => {
    const depart = await demarrer();
    const jeton = jetonIdentite(cle, revendications(depart, autres));
    pointJeton = () => reponseJson({ id_token: jeton, token_type: 'Bearer' });
    const reponse = await retourOidc({ state: depart.state, code: 'code-1' }, depart.lien).expect(
      303,
    );
    return { depart, reponse, jeton };
  };

  // -------------------------------------------------------------------------
  // Mise en place
  // -------------------------------------------------------------------------

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    configurations = module.get(ConfigurationSsoService);
    connexion = module.get(ConnexionSsoService);
    rateLimit = module.get(LoginRateLimitService);
    const attributions = module.get(RoleAssignmentService);
    const roles = module.get(RolesService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => roles.provisionSystemRoles());
    await runWithTenant(TENANT_B, () => roles.provisionSystemRoles());

    const compte = async (tenantId: string, email: string, ...rolesDuCompte: string[]) => {
      const id = (await auth.createUser({ tenantId, email, password: MOT_DE_PASSE })).id;
      for (const role of rolesDuCompte) {
        await runWithTenant(tenantId, () => attributions.assignSystemRole(id, role));
      }
      return id;
    };

    ownerA = await compte(TENANT_A, 'owner@a.tn', ROLES.OWNER);
    aliceA = await compte(TENANT_A, 'alice@a.tn', ROLES.TENANT_ADMIN);
    bobA = await compte(TENANT_A, 'bob@a.tn');
    desactiveA = await compte(TENANT_A, 'desactive@a.tn');
    inviteA = await compte(TENANT_A, 'invite@a.tn');
    adminB = await compte(TENANT_B, 'admin@b.tn', ROLES.TENANT_ADMIN);
    aliceB = await compte(TENANT_B, 'alice@a.tn');
    cookieOwnerA = `hrp_session=${(await auth.ouvrirSession(ownerA)).token}`;

    await runWithoutTenant('préparation du test', async () => {
      await prisma.db.user.update({ where: { id: desactiveA }, data: { status: 'DISABLED' } });
      await prisma.db.user.update({ where: { id: inviteA }, data: { status: 'INVITED' } });
      await prisma.db.invitation.create({
        data: {
          tenantId: TENANT_A,
          userId: inviteA,
          tokenHash: 'f'.repeat(64),
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
    });

    await configurer(TENANT_A, ownerA, { ...OIDC, comptesSecours: [ownerA] });
    // Bob est déjà rattaché, chez ce fournisseur, à un autre sujet.
    await runWithTenant(TENANT_A, async () => {
      await prisma.db.ssoIdentity.create({
        data: { tenantId: TENANT_A, userId: bobA, issuer: IDP, subject: 'sujet-de-bob' },
      });
    });

    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (entree, init) => {
      const adresse =
        typeof entree === 'string' ? entree : entree instanceof URL ? entree.href : entree.url;
      if (adresse === `${IDP}/token`) {
        appelsJeton.push({
          corps: new URLSearchParams(String(init?.body ?? '')),
          autorisation: String((init?.headers as Record<string, string>)['authorization']),
        });
        return pointJeton();
      }
      if (adresse === `${IDP}/jwks`) {
        appelsCles += 1;
        return pointCles();
      }
      // Toute autre adresse serait un appel au réseau : il n'en part aucun.
      throw new Error(`appel réseau inattendu : ${adresse}`);
    });
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await resetDatabase(prisma);
    await app.close();
  });

  beforeEach(() => rateLimit.clearAll());

  // -------------------------------------------------------------------------
  // Départ
  // -------------------------------------------------------------------------

  describe('départ', () => {
    it('CA-1 — redirige vers le fournisseur avec PKCE, state et nonce, et lie le navigateur', async () => {
      const depart = await demarrer();
      expect(depart.location.origin + depart.location.pathname).toBe(`${IDP}/authorize`);
      const p = depart.location.searchParams;
      expect(p.get('response_type')).toBe('code');
      expect(p.get('client_id')).toBe(CLIENT);
      expect(p.get('redirect_uri')).toBe(parametresPlateforme(TENANT_A).redirectUri);
      expect(p.get('code_challenge_method')).toBe('S256');
      expect(p.get('code_challenge')).toBeTruthy();
      expect(p.get('nonce')).toBeTruthy();
      expect(depart.state).not.toBe('');

      // Le cookie de liaison : httpOnly, Lax, restreint aux routes du SSO.
      expect(depart.lien).not.toBe('');
      expect(depart.setCookie).toMatch(/HttpOnly/i);
      expect(depart.setCookie).toMatch(/SameSite=Lax/i);
      expect(depart.setCookie).toContain(`Path=/${API_PREFIX}/auth/sso`);

      const ligne = await tentative(depart.state);
      expect(ligne).toMatchObject({
        tenantId: TENANT_A,
        protocol: 'OIDC',
        status: 'EN_COURS',
        nonce: p.get('nonce'),
        bindingHash: empreinte(depart.lien),
        requestId: null,
      });
      // Le vérificateur PKCE est scellé, jamais en clair.
      expect(ligne.codeVerifierSealed).not.toBeNull();
    });

    it('efface au passage les tentatives abandonnées depuis plus d’un jour', async () => {
      const ancienne = await runWithTenant(
        TENANT_A,
        async () =>
          await prisma.db.ssoAttempt.create({
            data: {
              tenantId: TENANT_A,
              protocol: 'SAML',
              stateHash: empreinte('ancienne'),
              bindingHash: empreinte('lien'),
              requestId: '_ancienne',
              expiresAt: new Date(Date.now() - 3 * 86_400_000),
            },
            select: { id: true },
          }),
      );
      await demarrer();
      const restante = await runWithoutTenant('contrôle', () =>
        prisma.db.ssoAttempt.findUnique({ where: { id: ancienne.id } }),
      );
      expect(restante).toBeNull();
    });

    it.each([
      ['une entreprise inconnue', 'entreprise-inexistante', 'INDISPONIBLE'],
      ['une entreprise sans SSO actif', SLUG_B, 'INDISPONIBLE'],
    ])('ramène à la connexion pour %s', async (_cas, slug, attendu) => {
      const reponse = await request(app.getHttpServer())
        .get(url('/auth/sso/demarrer'))
        .query({ entreprise: slug })
        .expect(303);
      expect(motif(reponse)).toBe(attendu);
      expect(cookies(reponse).some((c) => c.startsWith('hrp_session='))).toBe(false);
    });

    it('ramène à la connexion sans entreprise désignée', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/auth/sso/demarrer')).expect(303);
      expect(motif(reponse)).toBe('INDISPONIBLE');
    });

    it('nomme la suspension d’une entreprise', async () => {
      await runWithoutTenant('préparation du test', () =>
        prisma.db.tenant.update({ where: { id: TENANT_B }, data: { status: 'SUSPENDED' } }),
      );
      try {
        const reponse = await request(app.getHttpServer())
          .get(url('/auth/sso/demarrer'))
          .query({ entreprise: SLUG_B })
          .expect(303);
        expect(motif(reponse)).toBe('ENTREPRISE_SUSPENDUE');
      } finally {
        await runWithoutTenant('préparation du test', () =>
          prisma.db.tenant.update({ where: { id: TENANT_B }, data: { status: 'ACTIVE' } }),
        );
      }
    });

    it('refuse un paramètre inattendu plutôt que de l’ignorer', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/auth/sso/demarrer'))
        .query({ entreprise: SLUG_A, compte: 'x' })
        .expect(303);
      expect(motif(reponse)).toBe('TENTATIVE_INVALIDE');
    });
  });

  // -------------------------------------------------------------------------
  // OIDC — le retour
  // -------------------------------------------------------------------------

  describe('retour OIDC', () => {
    it('CA-1 — échange le code avec le vérificateur PKCE et ouvre la session', async () => {
      appelsJeton.length = 0;
      const { depart, reponse } = await parcoursOidc({ sub: 'sujet-alice', email: 'Alice@A.tn' });

      const location = new URL(reponse.headers['location'] as string);
      expect(location.origin).toBe(new URL(getEnv().APP_URL).origin);
      expect(location.pathname).not.toBe('/connexion');
      expect(await compteDeLaSession(reponse)).toBe(aliceA);
      // Le cookie de liaison est effacé avec la tentative servie.
      expect(cookies(reponse).some((c) => /^hrp_sso=;/.test(c))).toBe(true);

      // Le jeton est obtenu au serveur, authentifié par le secret du client.
      expect(appelsJeton).toHaveLength(1);
      const appel = appelsJeton[0];
      expect(appel?.corps.get('grant_type')).toBe('authorization_code');
      expect(appel?.corps.get('code')).toBe('code-1');
      expect(appel?.corps.get('redirect_uri')).toBe(parametresPlateforme(TENANT_A).redirectUri);
      const verificateur = appel?.corps.get('code_verifier') ?? '';
      expect(createHash('sha256').update(verificateur).digest('base64url')).toBe(
        depart.location.searchParams.get('code_challenge'),
      );
      expect(appel?.autorisation).toBe(
        `Basic ${Buffer.from(`${CLIENT}:${SECRET}`).toString('base64')}`,
      );

      // L'identité est épinglée, la tentative servie, la connexion consignée.
      const identite = await runWithTenant(
        TENANT_A,
        async () =>
          await prisma.db.ssoIdentity.findFirstOrThrow({ where: { subject: 'sujet-alice' } }),
      );
      expect(identite).toMatchObject({ userId: aliceA, issuer: IDP });
      expect(identite.lastLoginAt).not.toBeNull();
      expect((await tentative(depart.state)).status).toBe('SERVIE');

      await flushAuditEvents();
      const connexions = await runWithoutTenant('lecture du journal (test)', () =>
        prisma.db.journalAudit.findMany({
          where: { tenantId: TENANT_A, action: AUDIT_ACTIONS.CONNEXION_SSO },
        }),
      );
      expect(connexions).toHaveLength(1);
      expect(connexions[0]).toMatchObject({
        actorUserId: aliceA,
        resourceType: AUDIT_RESOURCES.SESSION,
        after: { emetteur: IDP },
      });
    });

    it('refuse de servir deux fois la même tentative', async () => {
      const { depart } = await parcoursOidc({ sub: 'sujet-alice', email: 'alice@a.tn' });
      const rejeu = await retourOidc({ state: depart.state, code: 'code-1' }, depart.lien).expect(
        303,
      );
      expect(motif(rejeu)).toBe('TENTATIVE_INVALIDE');
      expect(await compteDeLaSession(rejeu)).toBeNull();
    });

    it('refuse un retour dans un autre navigateur, ou sans cookie de liaison', async () => {
      const depart = await demarrer();
      const ailleurs = await retourOidc(
        { state: depart.state, code: 'code-1' },
        'un-autre-navigateur',
      ).expect(303);
      expect(motif(ailleurs)).toBe('TENTATIVE_INVALIDE');
      const sansCookie = await retourOidc({ state: depart.state, code: 'code-1' }).expect(303);
      expect(motif(sansCookie)).toBe('TENTATIVE_INVALIDE');
      // La tentative n'a pas été consommée par l'intrus.
      expect((await tentative(depart.state)).status).toBe('EN_COURS');
    });

    it('refuse une tentative inconnue, expirée, ou un retour sans state', async () => {
      const inconnue = await retourOidc({ state: 'inconnu', code: 'c' }, 'x').expect(303);
      expect(motif(inconnue)).toBe('TENTATIVE_INVALIDE');

      const depart = await demarrer();
      await runWithoutTenant('préparation du test', () =>
        prisma.db.ssoAttempt.update({
          where: { stateHash: empreinte(depart.state) },
          data: { expiresAt: new Date(Date.now() - 1000) },
        }),
      );
      const expiree = await retourOidc({ state: depart.state, code: 'c' }, depart.lien).expect(303);
      expect(motif(expiree)).toBe('TENTATIVE_INVALIDE');

      const sansState = await retourOidc({ code: 'c' }).expect(303);
      expect(motif(sansState)).toBe('TENTATIVE_INVALIDE');
    });

    it('l’identité épinglée l’emporte sur l’adresse du jour', async () => {
      const { reponse } = await parcoursOidc({
        sub: 'sujet-alice',
        email: 'alice.nouvelle@ailleurs.tn',
        email_verified: false,
      });
      expect(await compteDeLaSession(reponse)).toBe(aliceA);
    });

    it('consigne un refus avec son motif — jamais le jeton (CA-8)', async () => {
      const { depart, reponse, jeton } = await parcoursOidc({
        sub: 'sujet-inconnu-1',
        email: 'carole@a.tn',
        email_verified: false,
      });
      expect(motif(reponse)).toBe('ADRESSE_NON_VERIFIEE');
      expect(await compteDeLaSession(reponse)).toBeNull();

      const ligne = await tentative(depart.state);
      expect(ligne).toMatchObject({ status: 'ECHOUEE', failureReason: 'ADRESSE_NON_VERIFIEE' });

      const entree = await dernierRefus();
      expect(entree).toMatchObject({
        actorUserId: null,
        resourceType: AUDIT_RESOURCES.CONFIGURATION_SSO,
        after: { motif: 'ADRESSE_NON_VERIFIEE', detail: null },
      });
      expect(JSON.stringify(entree)).not.toContain(jeton);
      expect(JSON.stringify(entree)).not.toContain(jeton.split('.')[1] ?? '§');
    });

    it.each([
      [
        'un domaine non déclaré',
        { sub: 's-2', email: 'carole@ailleurs.tn' },
        'DOMAINE_NON_AUTORISE',
      ],
      ['une adresse absente', { sub: 's-3' }, 'ADRESSE_NON_VERIFIEE'],
      [
        'CA-2 — un compte inconnu, approvisionnement fermé',
        { sub: 's-4', email: 'carole@a.tn' },
        'COMPTE_INCONNU',
      ],
      [
        'un compte déjà rattaché à un autre sujet',
        { sub: 's-5', email: 'bob@a.tn' },
        'IDENTITE_DIFFERENTE',
      ],
      ['CA-9 — un compte coupé', { sub: 's-6', email: 'desactive@a.tn' }, 'COMPTE_DESACTIVE'],
    ])('refuse %s', async (_cas, autres, attendu) => {
      const { reponse } = await parcoursOidc(autres);
      expect(motif(reponse)).toBe(attendu);
      expect(await compteDeLaSession(reponse)).toBeNull();
      expect((await dernierRefus())?.after).toMatchObject({ motif: attendu });
    });

    it('CA-9 — refuse aussi un compte coupé dont l’identité est épinglée', async () => {
      await runWithTenant(TENANT_A, async () => {
        await prisma.db.ssoIdentity.create({
          data: { tenantId: TENANT_A, userId: desactiveA, issuer: IDP, subject: 'sujet-coupe' },
        });
      });
      const { reponse } = await parcoursOidc({ sub: 'sujet-coupe', email: 'desactive@a.tn' });
      expect(motif(reponse)).toBe('COMPTE_DESACTIVE');
    });

    it('active un compte invité : le fournisseur a prouvé la maîtrise de l’adresse', async () => {
      const { reponse } = await parcoursOidc({ sub: 'sujet-invite', email: 'invite@a.tn' });
      expect(await compteDeLaSession(reponse)).toBe(inviteA);
      const etat = await runWithoutTenant('contrôle', async () => ({
        compte: await prisma.db.user.findUniqueOrThrow({ where: { id: inviteA } }),
        invitation: await prisma.db.invitation.findFirstOrThrow({ where: { userId: inviteA } }),
      }));
      expect(etat.compte.status).toBe('ACTIVE');
      expect(etat.invitation.usedAt).not.toBeNull();

      await flushAuditEvents();
      const activations = await runWithoutTenant('lecture du journal (test)', () =>
        prisma.db.journalAudit.findMany({
          where: {
            tenantId: TENANT_A,
            action: AUDIT_ACTIONS.ACTIVER,
            resourceType: AUDIT_RESOURCES.COMPTE,
          },
        }),
      );
      expect(activations).toHaveLength(1);
      expect(activations[0]).toMatchObject({ resourceId: inviteA, actorUserId: inviteA });
    });

    it('CA-3 — approvisionne un compte sans aucun rôle ni mot de passe utilisable', async () => {
      await configurer(TENANT_A, ownerA, {
        ...OIDC,
        clientSecret: undefined,
        comptesSecours: [ownerA],
        approvisionnement: true,
      } as ConfigurationSsoInput);
      try {
        const { reponse } = await parcoursOidc({ sub: 'sujet-nouveau', email: 'nouveau@a.tn' });
        const cree = await compteDeLaSession(reponse);
        expect(cree).not.toBeNull();
        expect(new URL(reponse.headers['location'] as string).pathname).toBe('/moi');

        const etat = await runWithoutTenant('contrôle', async () => ({
          compte: await prisma.db.user.findUniqueOrThrow({ where: { id: cree ?? '' } }),
          roles: await prisma.db.roleAssignment.count({ where: { userId: cree ?? '' } }),
        }));
        expect(etat.compte).toMatchObject({
          tenantId: TENANT_A,
          email: 'nouveau@a.tn',
          status: 'ACTIVE',
          passwordHash: EMPREINTE_INUTILISABLE,
        });
        expect(etat.roles).toBe(0);

        await flushAuditEvents();
        const approvisionnements = await runWithoutTenant('lecture du journal (test)', () =>
          prisma.db.journalAudit.findMany({
            where: { tenantId: TENANT_A, action: AUDIT_ACTIONS.APPROVISIONNER },
          }),
        );
        expect(approvisionnements).toHaveLength(1);
        expect(approvisionnements[0]).toMatchObject({
          resourceId: cree,
          actorUserId: null,
          after: { email: 'nouveau@a.tn', origine: 'sso' },
        });
      } finally {
        await configurer(TENANT_A, ownerA, {
          ...OIDC,
          clientSecret: undefined,
          comptesSecours: [ownerA],
        } as ConfigurationSsoInput);
      }
    });

    it('rend le refus du fournisseur comme une réponse invalide', async () => {
      const depart = await demarrer();
      const reponse = await retourOidc(
        { state: depart.state, error: 'access_denied' },
        depart.lien,
      ).expect(303);
      expect(motif(reponse)).toBe('REPONSE_INVALIDE');
      expect((await dernierRefus())?.after).toEqual({
        motif: 'REPONSE_INVALIDE',
        detail: 'fournisseur:access_denied',
      });
    });

    it('refuse un retour sans code', async () => {
      const depart = await demarrer();
      const reponse = await retourOidc({ state: depart.state }, depart.lien).expect(303);
      expect(motif(reponse)).toBe('REPONSE_INVALIDE');
      expect((await dernierRefus())?.after).toMatchObject({ detail: 'fournisseur:sans-code' });
    });

    it('refuse un jeton dont le nonce n’est pas celui de la tentative', async () => {
      const { reponse } = await parcoursOidc({ sub: 'sujet-alice', nonce: 'autre-nonce' });
      expect(motif(reponse)).toBe('REPONSE_INVALIDE');
      expect((await dernierRefus())?.after).toMatchObject({ detail: 'nonce' });
    });

    it.each([
      ['répond en erreur', () => reponseJson({ error: 'invalid_grant' }, 400)],
      [
        'est injoignable',
        () => {
          throw new TypeError('fetch failed');
        },
      ],
      ['ne rend aucun jeton d’identité', () => reponseJson({ access_token: 'x' })],
    ])('dit le fournisseur injoignable quand le point de jeton %s', async (_cas, servir) => {
      const depart = await demarrer();
      pointJeton = servir;
      const reponse = await retourOidc({ state: depart.state, code: 'c' }, depart.lien).expect(303);
      expect(motif(reponse)).toBe('FOURNISSEUR_INJOIGNABLE');
    });

    it('relit les clés une fois sur une clé inconnue : une rotation chez le fournisseur', async () => {
      pointCles = () => reponseJson({ keys: [cle1.jwk, cle2.jwk] });
      const avant = appelsCles;
      const { reponse } = await parcoursOidc({ sub: 'sujet-alice' }, cle2);
      expect(await compteDeLaSession(reponse)).toBe(aliceA);
      expect(appelsCles).toBe(avant + 1);
    });

    it('dit le fournisseur injoignable quand son jeu de clés est illisible', async () => {
      pointCles = () => reponseJson({ keys: 'illisible' });
      const { reponse } = await parcoursOidc({ sub: 'sujet-alice' }, cle3);
      expect(motif(reponse)).toBe('FOURNISSEUR_INJOIGNABLE');
      pointCles = () => reponseJson({ keys: [cle1.jwk, cle2.jwk] });
    });

    it('refuse un jeton signé d’une clé que le fournisseur ne publie pas', async () => {
      const { reponse } = await parcoursOidc({ sub: 'sujet-alice' }, cle3);
      expect(motif(reponse)).toBe('REPONSE_INVALIDE');
      expect((await dernierRefus())?.after).toMatchObject({ detail: 'cle-inconnue' });
    });

    it('ramène à la connexion quand le SSO a été coupé pendant l’aller-retour', async () => {
      const depart = await demarrer();
      await activer(TENANT_A, false);
      try {
        const reponse = await retourOidc({ state: depart.state, code: 'c' }, depart.lien).expect(
          303,
        );
        expect(motif(reponse)).toBe('INDISPONIBLE');
      } finally {
        await activer(TENANT_A, true);
      }
    });

    it('dit une panne inattendue comme une réponse refusée, et la consigne', async () => {
      jest.spyOn(auth, 'ouvrirSession').mockRejectedValueOnce(new Error('panne'));
      const { reponse } = await parcoursOidc({ sub: 'sujet-alice' });
      expect(motif(reponse)).toBe('REPONSE_INVALIDE');
      expect((await dernierRefus())?.after).toEqual({
        motif: 'REPONSE_INVALIDE',
        detail: 'erreur-interne',
      });
    });

    it('dit une panne au déchiffrement du vérificateur comme une réponse refusée', async () => {
      // Une tentative dont le vérificateur scellé est illisible : l'erreur
      // n'est pas celle d'un fournisseur injoignable, elle remonte telle quelle.
      await runWithTenant(TENANT_A, async () => {
        await prisma.db.ssoAttempt.create({
          data: {
            tenantId: TENANT_A,
            protocol: 'OIDC',
            stateHash: empreinte('verificateur-illisible'),
            bindingHash: empreinte('lien-illisible'),
            nonce: 'n',
            codeVerifierSealed: 'pas-un-scelle',
            expiresAt: new Date(Date.now() + 60_000),
          },
        });
      });
      pointJeton = () => reponseJson({ id_token: 'x.y.z' });
      const reponse = await retourOidc(
        { state: 'verificateur-illisible', code: 'c' },
        'lien-illisible',
      ).expect(303);
      expect(motif(reponse)).toBe('REPONSE_INVALIDE');
      expect((await dernierRefus())?.after).toMatchObject({ detail: 'erreur-interne' });
    });

    it('dit une panne à la lecture des clés comme une réponse refusée', async () => {
      pointCles = () =>
        ({
          ok: true,
          status: 200,
          text: () => Promise.reject(new Error('flux coupé')),
        }) as unknown as Response;
      try {
        const { reponse } = await parcoursOidc({ sub: 'sujet-alice' }, cle3);
        expect(motif(reponse)).toBe('REPONSE_INVALIDE');
        expect((await dernierRefus())?.after).toMatchObject({ detail: 'erreur-interne' });
      } finally {
        pointCles = () => reponseJson({ keys: [cle1.jwk, cle2.jwk] });
      }
    });

    it('lit le fournisseur actif de l’entreprise, ou rien', async () => {
      await expect(connexion.configurationActive(TENANT_A)).resolves.toMatchObject({
        protocol: 'OIDC',
        enabled: true,
      });
      await expect(connexion.configurationActive(TENANT_B)).resolves.toBeNull();
    });

    it.each([
      ['une erreur', new Error('panne')],
      ['une valeur quelconque', 'panne'],
    ])('ramène à la connexion sur %s inattendue au départ', async (_cas, cause) => {
      jest.spyOn(connexion, 'demarrer').mockRejectedValueOnce(cause);
      const reponse = await request(app.getHttpServer())
        .get(url('/auth/sso/demarrer'))
        .query({ entreprise: SLUG_A })
        .expect(303);
      expect(motif(reponse)).toBe('REPONSE_INVALIDE');
    });

    it('n’a appelé que les deux points du fournisseur simulé', () => {
      const adresses = new Set(
        fetchSpy.mock.calls.map(([entree]) => (typeof entree === 'string' ? entree : '?')),
      );
      expect([...adresses].sort()).toEqual([`${IDP}/jwks`, `${IDP}/token`]);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 / CA-5 — le mot de passe réservé aux secours
  // -------------------------------------------------------------------------

  describe('connexion par mot de passe, SSO actif', () => {
    const seConnecter = (email: string, password = MOT_DE_PASSE) =>
      request(app.getHttpServer())
        .post(url('/auth/login'))
        .send({ entreprise: SLUG_A, email, password });

    it('refuse le mot de passe hors secours, en nommant la porte à prendre', async () => {
      const reponse = await seConnecter('alice@a.tn').expect(403);
      expect(JSON.stringify(reponse.body)).toContain('sso-requis');
      expect(cookies(reponse).some((c) => c.startsWith('hrp_session='))).toBe(false);
    });

    it('vérifie le mot de passe avant : un mot de passe faux ne révèle rien du SSO', async () => {
      const reponse = await seConnecter('alice@a.tn', 'mot-de-passe-faux-mais-long').expect(401);
      expect(JSON.stringify(reponse.body)).not.toContain('sso-requis');
    });

    it('CA-5 — le secours entre par mot de passe et coupe le SSO d’un geste', async () => {
      const reponse = await seConnecter('owner@a.tn').expect(200);
      const session = cookies(reponse).find((c) => c.startsWith('hrp_session='));
      expect(session).toBeDefined();

      await request(app.getHttpServer())
        .post(url('/administration/sso/activation'))
        .set('Cookie', (session ?? '').split(';')[0] ?? '')
        .send({ active: false })
        .expect(200);
      // Le SSO coupé, le mot de passe rouvre à tous.
      await seConnecter('alice@a.tn').expect(200);

      await request(app.getHttpServer())
        .post(url('/administration/sso/activation'))
        .set('Cookie', cookieOwnerA)
        .send({ active: true })
        .expect(200);
    });

    it('laisse entrer le compte opérateur, hors de toute entreprise', async () => {
      await expect(connexion.motDePasseAdmis(null, ownerA)).resolves.toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // SAML
  // -------------------------------------------------------------------------

  describe('SAML', () => {
    const entityA = () => parametresPlateforme(TENANT_A).entityId;
    const entityB = () => parametresPlateforme(TENANT_B).entityId;
    const acsUrl = () => parametresPlateforme(TENANT_A).acsUrl;

    beforeAll(async () => {
      // `CA-7` — deux entreprises, **le même** fournisseur et le même certificat.
      await configurer(TENANT_A, ownerA, SAML(ownerA));
      await configurer(TENANT_B, adminB, SAML(adminB));
    });

    /** Démarre, et rend la réponse signée que le fournisseur renverrait. */
    const departSaml = async (
      slug: string,
      options: { sujet: string; email?: string | null; audience?: string; alterer?: boolean },
    ) => {
      const depart = await demarrer(slug);
      const requete = idDeRequeteSaml(depart.location.href);
      const reponse = reponseSamlSignee({
        emetteur: IDP_SAML,
        requestId: requete.id,
        acsUrl: acsUrl(),
        audience: options.audience ?? (slug === SLUG_A ? entityA() : entityB()),
        sujet: options.sujet,
        email: options.email ?? null,
        ...(options.alterer ? { alterer: true } : {}),
      });
      return { depart, requete, reponse };
    };

    it('redirige avec une requête d’authentification à l’audience de l’entreprise', async () => {
      const { depart, requete } = await departSaml(SLUG_A, { sujet: 'x' });
      expect(depart.location.origin + depart.location.pathname).toBe(`${IDP}/saml/sso`);
      expect(requete.relayState).toBe(depart.state);
      expect(requete.xml).toContain(`<saml:Issuer>${entityA()}</saml:Issuer>`);
      expect(requete.xml).toContain(`AssertionConsumerServiceURL="${acsUrl()}"`);
      expect(await tentative(depart.state)).toMatchObject({
        protocol: 'SAML',
        requestId: requete.id,
        nonce: null,
        codeVerifierSealed: null,
      });
    });

    it('valide l’assertion à la réception, puis ouvre la session dans le navigateur d’origine', async () => {
      const { depart, reponse } = await departSaml(SLUG_A, {
        sujet: 'saml-alice',
        email: 'alice@a.tn',
      });
      const reception = await acs({ SAMLResponse: reponse, RelayState: depart.state }).expect(303);
      // Aucune session à la réception : le POST intersite ne porte pas le cookie.
      expect(await compteDeLaSession(reception)).toBeNull();
      const suite = new URL(reception.headers['location'] as string);
      expect(suite.pathname).toBe(`/${API_PREFIX}/auth/sso/saml/finaliser`);
      expect(suite.searchParams.get('state')).toBe(depart.state);
      expect(await tentative(depart.state)).toMatchObject({ status: 'VALIDEE', userId: aliceA });

      const ouverte = await finaliser(depart.state, depart.lien).expect(303);
      expect(await compteDeLaSession(ouverte)).toBe(aliceA);
      expect((await tentative(depart.state)).status).toBe('SERVIE');

      // Ni la réception ni la finalisation ne se rejouent.
      const rejeuAcs = await acs({ SAMLResponse: reponse, RelayState: depart.state }).expect(303);
      expect(motif(rejeuAcs)).toBe('TENTATIVE_INVALIDE');
      const rejeuFin = await finaliser(depart.state, depart.lien).expect(303);
      expect(motif(rejeuFin)).toBe('TENTATIVE_INVALIDE');
    });

    it('CA-7 — deux entreprises au même fournisseur : chacune son compte', async () => {
      const b = await departSaml(SLUG_B, { sujet: 'saml-alice', email: 'alice@a.tn' });
      await acs({ SAMLResponse: b.reponse, RelayState: b.depart.state }).expect(303);
      const ouverte = await finaliser(b.depart.state, b.depart.lien).expect(303);
      expect(await compteDeLaSession(ouverte)).toBe(aliceB);

      const identites = await runWithoutTenant('contrôle', () =>
        prisma.db.ssoIdentity.findMany({ where: { issuer: IDP_SAML, subject: 'saml-alice' } }),
      );
      expect(identites.map((i) => [i.tenantId, i.userId]).sort()).toEqual(
        [
          [TENANT_A, aliceA],
          [TENANT_B, aliceB],
        ].sort(),
      );
    });

    it('CA-7 — refuse dans B une assertion émise pour l’audience de A', async () => {
      const { depart, reponse } = await departSaml(SLUG_B, {
        sujet: 'saml-alice',
        email: 'alice@a.tn',
        audience: entityA(),
      });
      const reception = await acs({ SAMLResponse: reponse, RelayState: depart.state }).expect(303);
      expect(motif(reception)).toBe('REPONSE_INVALIDE');
      expect((await dernierRefus(TENANT_B))?.after).toMatchObject({ detail: 'audience' });
    });

    it('CA-7 — refuse une réponse qui répond à la requête d’une autre entreprise', async () => {
      const a = await departSaml(SLUG_A, { sujet: 'saml-alice', email: 'alice@a.tn' });
      const b = await demarrer(SLUG_B);
      const reception = await acs({ SAMLResponse: a.reponse, RelayState: b.state }).expect(303);
      expect(motif(reception)).toBe('REPONSE_INVALIDE');
      expect((await dernierRefus(TENANT_B))?.after).toMatchObject({ detail: 'reponse-a' });
      expect((await tentative(b.state)).status).toBe('ECHOUEE');
    });

    it('CA-8 — rejette une assertion altérée et la consigne, sans l’assertion', async () => {
      const { depart, reponse } = await departSaml(SLUG_A, {
        sujet: 'saml-alice',
        email: 'alice@a.tn',
        alterer: true,
      });
      const reception = await acs({ SAMLResponse: reponse, RelayState: depart.state }).expect(303);
      expect(motif(reception)).toBe('REPONSE_INVALIDE');
      expect(await tentative(depart.state)).toMatchObject({
        status: 'ECHOUEE',
        failureReason: 'REPONSE_INVALIDE',
      });
      const entree = await dernierRefus();
      expect(entree?.after).toEqual({ motif: 'REPONSE_INVALIDE', detail: 'condensat' });
      expect(JSON.stringify(entree)).not.toContain(reponse.slice(0, 40));
      expect(JSON.stringify(entree)).not.toContain('intrus@exemple.tn');
    });

    it('rattache par l’adresse de l’assertion, et refuse une adresse absente', async () => {
      const { depart, reponse } = await departSaml(SLUG_A, { sujet: 'saml-sans-adresse' });
      const reception = await acs({ SAMLResponse: reponse, RelayState: depart.state }).expect(303);
      expect(motif(reception)).toBe('ADRESSE_NON_VERIFIEE');
    });

    it('refuse une réception aux paramètres manquants', async () => {
      const reponse = await acs({ RelayState: 'x' }).expect(303);
      expect(motif(reponse)).toBe('TENTATIVE_INVALIDE');
    });

    it('refuse de finaliser dans un autre navigateur', async () => {
      const { depart, reponse } = await departSaml(SLUG_A, {
        sujet: 'saml-alice',
        email: 'alice@a.tn',
      });
      await acs({ SAMLResponse: reponse, RelayState: depart.state }).expect(303);
      const sansCookie = await finaliser(depart.state).expect(303);
      expect(motif(sansCookie)).toBe('TENTATIVE_INVALIDE');
      expect((await tentative(depart.state)).status).toBe('VALIDEE');
    });

    it('CA-9 — relit le statut à l’ouverture : un compte coupé entre-temps est refusé', async () => {
      const { depart, reponse } = await departSaml(SLUG_A, {
        sujet: 'saml-bob',
        email: 'bob@a.tn',
      });
      // Bob est rattaché à un sujet OIDC ; chez ce fournisseur-ci, il est libre.
      await acs({ SAMLResponse: reponse, RelayState: depart.state }).expect(303);
      await runWithoutTenant('préparation du test', () =>
        prisma.db.user.update({ where: { id: bobA }, data: { status: 'DISABLED' } }),
      );
      try {
        const ouverte = await finaliser(depart.state, depart.lien).expect(303);
        expect(motif(ouverte)).toBe('COMPTE_DESACTIVE');
        expect(await compteDeLaSession(ouverte)).toBeNull();
        expect((await tentative(depart.state)).status).toBe('ECHOUEE');
      } finally {
        await runWithoutTenant('préparation du test', () =>
          prisma.db.user.update({ where: { id: bobA }, data: { status: 'ACTIVE' } }),
        );
      }
    });

    it('refuse de finaliser quand le SSO a été coupé entre la réception et l’ouverture', async () => {
      const { depart, reponse } = await departSaml(SLUG_A, {
        sujet: 'saml-alice',
        email: 'alice@a.tn',
      });
      await acs({ SAMLResponse: reponse, RelayState: depart.state }).expect(303);
      await activer(TENANT_A, false);
      try {
        const ouverte = await finaliser(depart.state, depart.lien).expect(303);
        expect(motif(ouverte)).toBe('INDISPONIBLE');
      } finally {
        await activer(TENANT_A, true);
      }
    });

    it('refuse une réception quand le SSO a été coupé pendant l’aller-retour', async () => {
      const { depart, reponse } = await departSaml(SLUG_A, {
        sujet: 'saml-alice',
        email: 'alice@a.tn',
      });
      await activer(TENANT_A, false);
      try {
        const reception = await acs({ SAMLResponse: reponse, RelayState: depart.state }).expect(
          303,
        );
        expect(motif(reception)).toBe('INDISPONIBLE');
      } finally {
        await activer(TENANT_A, true);
      }
    });

    it('refuse de croiser les protocoles : un retour OIDC sur une tentative SAML', async () => {
      const depart = await demarrer(SLUG_A);
      const reponse = await retourOidc({ state: depart.state, code: 'c' }, depart.lien).expect(303);
      expect(motif(reponse)).toBe('TENTATIVE_INVALIDE');
    });

    it('refuse de croiser les protocoles : une réception SAML sur une tentative OIDC', async () => {
      await runWithTenant(TENANT_A, async () => {
        await prisma.db.ssoAttempt.create({
          data: {
            tenantId: TENANT_A,
            protocol: 'OIDC',
            stateHash: empreinte('tentative-oidc'),
            bindingHash: empreinte('lien'),
            nonce: 'n',
            codeVerifierSealed: 'scelle',
            expiresAt: new Date(Date.now() + 60_000),
          },
        });
      });
      const reponse = await acs({ SAMLResponse: 'PHg+', RelayState: 'tentative-oidc' }).expect(303);
      expect(motif(reponse)).toBe('TENTATIVE_INVALIDE');
    });

    it('refuse de finaliser une tentative OIDC', async () => {
      await runWithTenant(TENANT_A, async () => {
        await prisma.db.ssoAttempt.create({
          data: {
            tenantId: TENANT_A,
            protocol: 'OIDC',
            status: 'VALIDEE',
            userId: aliceA,
            stateHash: empreinte('oidc-validee'),
            bindingHash: empreinte('lien-oidc'),
            nonce: 'n',
            codeVerifierSealed: 'scelle',
            expiresAt: new Date(Date.now() + 60_000),
          },
        });
      });
      const reponse = await finaliser('oidc-validee', 'lien-oidc').expect(303);
      expect(motif(reponse)).toBe('TENTATIVE_INVALIDE');
    });
  });
});
