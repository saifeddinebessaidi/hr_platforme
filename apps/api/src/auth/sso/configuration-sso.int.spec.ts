import { Test } from '@nestjs/testing';
import { REFUS_CONFIGURATION_SSO, ROLES, type ConfigurationSsoVue } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { PermissionCatalogService } from '../../authz/permission-catalog.service';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { RolesService } from '../../authz/roles.service';
import { API_PREFIX } from '../../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { flushAuditEvents } from '../../common/audit/audit-log';
import { dechiffrer } from '../../common/crypto/secret-box';
import { runWithTenant, runWithoutTenant } from '../../common/tenant/tenant-context';
import * as env from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { EMPREINTE_INUTILISABLE } from '../../users/invitation.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../../test/db';
import { CERTIFICAT_IDP } from '../../../test/sso-services-fixtures';
import { AuthService } from '../auth.service';
import { ConfigurationSsoService } from './configuration-sso.service';
import { lireCertificat } from './saml';

/**
 * Configuration de l'authentification unique, par l'API (`HRP-133`, `CA-4`,
 * `CA-5`).
 *
 * Tout passe par le **contrôleur**, cookie compris : la permission est une
 * affaire de session, et la vérifier sur le service aurait éprouvé le mauvais
 * chemin (`HRP-080`). Seuls deux cas vont au service — l'horloge (certificat
 * bientôt expiré) et l'environnement de production — parce que la route ne
 * laisse ni l'une ni l'autre se régler.
 */
describe('Configuration SSO — API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let service: ConfigurationSsoService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const SECRET = 'secret-du-client-tres-confidentiel';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieOwner = '';
  let cookieAdmin = '';
  let cookieEmploye = '';
  let cookieAdminB = '';

  let owner = '';
  let admin = '';
  let employe = '';
  let adminInactif = '';
  let adminSansMotDePasse = '';
  let adminB = '';

  const OIDC = {
    protocole: 'OIDC',
    emetteur: 'https://idp.exemple.tn',
    clientId: 'plateforme-rh',
    pointAutorisation: 'https://idp.exemple.tn/authorize',
    pointJeton: 'https://idp.exemple.tn/token',
    pointCles: 'https://idp.exemple.tn/jwks',
    domaines: ['a.tn'],
    approvisionnement: false,
    comptesSecours: [] as string[],
    active: false,
  };

  const SAML = {
    protocole: 'SAML',
    emetteur: 'https://idp.exemple.tn/saml',
    pointConnexion: 'https://idp.exemple.tn/saml/sso',
    attributEmail: null,
    domaines: ['a.tn'],
    approvisionnement: false,
    comptesSecours: [] as string[],
    active: false,
  };

  const journal = async (action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { tenantId: TENANT_A, action, resourceType: AUDIT_RESOURCES.CONFIGURATION_SSO },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  const configEnBase = () =>
    runWithTenant(TENANT_A, async () => await prisma.db.ssoConfiguration.findFirstOrThrow());

  const mettre = (corps: object, cookie = cookieAdmin) =>
    request(app.getHttpServer()).put(url('/administration/sso')).set('Cookie', cookie).send(corps);

  const basculer = (active: boolean, cookie = cookieAdmin) =>
    request(app.getHttpServer())
      .post(url('/administration/sso/activation'))
      .set('Cookie', cookie)
      .send({ active });

  const statut = (userId: string, status: 'ACTIVE' | 'DISABLED') =>
    runWithoutTenant('préparation du test', () =>
      prisma.db.user.update({ where: { id: userId }, data: { status } }),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    service = module.get(ConfigurationSsoService);
    const auth = module.get(AuthService);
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
    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;

    owner = await compte(TENANT_A, 'owner@a.tn', ROLES.OWNER);
    admin = await compte(TENANT_A, 'admin@a.tn', ROLES.TENANT_ADMIN);
    employe = await compte(TENANT_A, 'employe@a.tn', ROLES.EMPLOYEE);
    adminInactif = await compte(TENANT_A, 'inactif@a.tn', ROLES.TENANT_ADMIN);
    adminSansMotDePasse = await compte(TENANT_A, 'sans-mdp@a.tn', ROLES.TENANT_ADMIN);
    adminB = await compte(TENANT_B, 'admin@b.tn', ROLES.TENANT_ADMIN);

    cookieOwner = await cookie(owner);
    cookieAdmin = await cookie(admin);
    cookieEmploye = await cookie(employe);
    cookieAdminB = await cookie(adminB);

    await statut(adminInactif, 'DISABLED');
    await runWithoutTenant('préparation du test', () =>
      prisma.db.user.update({
        where: { id: adminSansMotDePasse },
        data: { passwordHash: EMPREINTE_INUTILISABLE },
      }),
    );
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Permissions
  // -------------------------------------------------------------------------

  describe('accès', () => {
    it('refuse la lecture sans session (401) et sans permission (403)', async () => {
      await request(app.getHttpServer()).get(url('/administration/sso')).expect(401);
      await request(app.getHttpServer())
        .get(url('/administration/sso'))
        .set('Cookie', cookieEmploye)
        .expect(403);
    });

    it('refuse l’écriture, la bascule et la liste des secours à l’employé', async () => {
      await mettre({ ...OIDC, clientSecret: SECRET }, cookieEmploye).expect(403);
      await basculer(false, cookieEmploye).expect(403);
      await request(app.getHttpServer())
        .get(url('/administration/sso/secours'))
        .set('Cookie', cookieEmploye)
        .expect(403);
    });

    it('rend « non configurée » avec les adresses à déclarer, propres à l’entreprise', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/administration/sso'))
        .set('Cookie', cookieOwner)
        .expect(200);
      const vue = reponse.body as ConfigurationSsoVue;
      expect(vue.configuree).toBe(false);
      expect(vue.modifiable).toBe(true);
      expect(vue.plateforme.redirectUri).toMatch(/\/auth\/sso\/oidc\/retour$/);
      expect(vue.plateforme.acsUrl).toMatch(/\/auth\/sso\/saml\/acs$/);
      // `CA-7` — l'audience SAML est propre à chaque entreprise.
      expect(vue.plateforme.entityId).toMatch(new RegExp(`/saml/entreprise/${TENANT_A}$`));
    });

    it('dit la lecture seule à qui n’a pas le droit de configurer', async () => {
      const vue = await runWithTenant(TENANT_A, () => service.lire(new Map()));
      expect(vue).toMatchObject({ configuree: false, modifiable: false });
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — les comptes de secours
  // -------------------------------------------------------------------------

  describe('comptes de secours éligibles', () => {
    it('ne propose que les comptes actifs, dotés d’un mot de passe et du droit de configurer', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/administration/sso/secours'))
        .set('Cookie', cookieAdmin)
        .expect(200);
      expect(reponse.body).toEqual([
        { userId: admin, email: 'admin@a.tn', motif: null },
        { userId: owner, email: 'owner@a.tn', motif: null },
      ]);
    });

    it('ne propose rien d’une autre entreprise', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/administration/sso/secours'))
        .set('Cookie', cookieAdminB)
        .expect(200);
      expect(reponse.body).toEqual([{ userId: adminB, email: 'admin@b.tn', motif: null }]);
    });
  });

  // -------------------------------------------------------------------------
  // OIDC — enregistrement
  // -------------------------------------------------------------------------

  describe('enregistrement OIDC', () => {
    it('exige le secret du client à la première écriture, sans rien enregistrer', async () => {
      const reponse = await mettre(OIDC).expect(422);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_CONFIGURATION_SSO.SECRET_REQUIS);
      const lignes = await runWithTenant(
        TENANT_A,
        async () => await prisma.db.ssoConfiguration.count(),
      );
      expect(lignes).toBe(0);
    });

    it('scelle le secret, ne le rend jamais, et consigne la création sans lui', async () => {
      const reponse = await mettre({ ...OIDC, clientSecret: SECRET }).expect(200);
      expect(JSON.stringify(reponse.body)).not.toContain(SECRET);
      expect(reponse.body).toMatchObject({
        configuree: true,
        protocole: 'OIDC',
        clientId: 'plateforme-rh',
        secretEnregistre: true,
        pointConnexion: null,
        certificat: null,
        domaines: ['a.tn'],
        active: false,
        activeLe: null,
        comptesSecours: [],
        avertissements: [],
      });

      const config = await configEnBase();
      expect(config.clientSecretSealed).not.toBe(SECRET);
      expect(dechiffrer(config.clientSecretSealed ?? '')).toBe(SECRET);

      const creations = await journal(AUDIT_ACTIONS.CREER);
      expect(creations).toHaveLength(1);
      expect(creations[0]?.after).toMatchObject({ secretRemplace: true, secretEnregistre: true });
      expect(JSON.stringify(creations[0])).not.toContain(SECRET);
      expect(JSON.stringify(creations[0])).not.toContain(config.clientSecretSealed ?? '§');
    });

    it('conserve le secret quand une écriture ne le porte pas, et consigne le diff', async () => {
      const avant = await configEnBase();
      const reponse = await mettre({ ...OIDC, domaines: ['a.tn', 'filiale.a.tn'] }).expect(200);
      expect(reponse.body).toMatchObject({
        secretEnregistre: true,
        domaines: ['a.tn', 'filiale.a.tn'],
      });
      const apres = await configEnBase();
      expect(apres.clientSecretSealed).toBe(avant.clientSecretSealed);

      const modifications = await journal(AUDIT_ACTIONS.MODIFIER);
      expect(modifications).toHaveLength(1);
      expect(modifications[0]?.before).toMatchObject({ domaines: ['a.tn'] });
      expect(modifications[0]?.after).toMatchObject({ domaines: ['a.tn', 'filiale.a.tn'] });
      expect(modifications[0]?.after).not.toHaveProperty('secretRemplace');
    });

    it('ne consigne rien quand rien n’a changé', async () => {
      await mettre({ ...OIDC, domaines: ['filiale.a.tn', 'a.tn'] }).expect(200);
      expect(await journal(AUDIT_ACTIONS.MODIFIER)).toHaveLength(1);
    });

    it('refuse une configuration mal formée par le schéma', async () => {
      await mettre({ ...OIDC, domaines: ['*.a.tn'] }).expect(422);
      await mettre({ ...OIDC, pointJeton: 'http://idp.exemple.tn/token' }).expect(422);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — activer exige un secours utilisable
  // -------------------------------------------------------------------------

  describe('activation', () => {
    it('refuse d’activer sans compte de secours', async () => {
      const reponse = await mettre({ ...OIDC, active: true }).expect(422);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_CONFIGURATION_SSO.SECOURS_REQUIS);
    });

    it('nomme chaque compte inéligible et son motif — trois motifs, trois corrections', async () => {
      const reponse = await mettre({
        ...OIDC,
        active: true,
        comptesSecours: [employe, adminInactif, adminSansMotDePasse],
      }).expect(422);
      const details = (reponse.body as { details: { rule: string; params?: unknown }[] }).details;
      expect(details).toHaveLength(3);
      expect(details.every((d) => d.rule === REFUS_CONFIGURATION_SSO.SECOURS_INELIGIBLE)).toBe(
        true,
      );
      expect(details.map((d) => d.params)).toEqual(
        expect.arrayContaining([
          { userId: employe, motif: 'SANS_DROIT' },
          { userId: adminInactif, motif: 'INACTIF' },
          { userId: adminSansMotDePasse, motif: 'SANS_MOT_DE_PASSE' },
        ]),
      );
    });

    it('refuse un compte d’une autre entreprise, introuvable ici', async () => {
      const reponse = await mettre({ ...OIDC, active: true, comptesSecours: [adminB] }).expect(422);
      const details = (reponse.body as { details: { rule: string; params?: unknown }[] }).details;
      expect(details).toEqual([
        expect.objectContaining({
          field: 'comptesSecours',
          rule: REFUS_CONFIGURATION_SSO.SECOURS_INELIGIBLE,
        }),
      ]);
      expect(details[0]?.params).toBeUndefined();
    });

    it('active avec un secours utilisable, et consigne l’activation', async () => {
      const reponse = await mettre({ ...OIDC, active: true, comptesSecours: [owner] }).expect(200);
      expect(reponse.body).toMatchObject({
        active: true,
        comptesSecours: [{ userId: owner, email: 'owner@a.tn', motif: null }],
        avertissements: [],
      });
      expect((reponse.body as { activeLe: string | null }).activeLe).not.toBeNull();
      expect(await journal(AUDIT_ACTIONS.ACTIVER)).toHaveLength(1);
    });

    it('garde la date d’activation tant que le SSO reste actif', async () => {
      const avant = await configEnBase();
      await mettre({
        ...OIDC,
        active: true,
        comptesSecours: [owner, owner],
        approvisionnement: true,
      }).expect(200);
      const apres = await configEnBase();
      expect(apres.enabledAt?.toISOString()).toBe(avant.enabledAt?.toISOString());
      expect(apres.provisioning).toBe(true);
    });

    it('avertit quand plus aucun secours n’est utilisable', async () => {
      await statut(owner, 'DISABLED');
      try {
        const reponse = await request(app.getHttpServer())
          .get(url('/administration/sso'))
          .set('Cookie', cookieAdmin)
          .expect(200);
        expect(reponse.body).toMatchObject({
          avertissements: ['SECOURS_INUTILISABLE'],
          comptesSecours: [{ userId: owner, motif: 'INACTIF' }],
        });
      } finally {
        await statut(owner, 'ACTIVE');
      }
    });

    it('refuse en base, par le déclencheur différé, un SSO actif sans secours', async () => {
      const config = await configEnBase();
      await expect(
        runWithTenant(
          TENANT_A,
          async () =>
            await prisma.db.ssoEmergencyAccount.deleteMany({
              where: { configurationId: config.id },
            }),
        ),
      ).rejects.toThrow(/hrp_sso_secours_requis/);
      const secours = await runWithTenant(
        TENANT_A,
        async () => await prisma.db.ssoEmergencyAccount.count(),
      );
      expect(secours).toBe(1);
    });

    it('refuse en base un secours rattaché à un compte d’une autre entreprise', async () => {
      const config = await configEnBase();
      await expect(
        runWithTenant(
          TENANT_A,
          async () =>
            await prisma.db.ssoEmergencyAccount.create({
              data: { tenantId: TENANT_A, configurationId: config.id, userId: adminB },
            }),
        ),
      ).rejects.toThrow(/hrp_sso_entreprise/);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — couper d'un geste
  // -------------------------------------------------------------------------

  describe('bascule', () => {
    it('coupe le SSO sans ressaisir la configuration, et le consigne', async () => {
      const reponse = await basculer(false).expect(200);
      expect(reponse.body).toMatchObject({ active: false, activeLe: null, secretEnregistre: true });
      const coupures = await journal(AUDIT_ACTIONS.DESACTIVER_SSO);
      expect(coupures).toHaveLength(1);
      expect(coupures[0]?.before).toEqual({ active: true });
      expect(coupures[0]?.after).toEqual({ active: false });
    });

    it('ne fait rien quand l’état demandé est déjà celui en vigueur', async () => {
      await basculer(false).expect(200);
      expect(await journal(AUDIT_ACTIONS.DESACTIVER_SSO)).toHaveLength(1);
    });

    it('refuse de rouvrir quand le secours désigné n’est plus utilisable', async () => {
      await statut(owner, 'DISABLED');
      try {
        const reponse = await basculer(true).expect(422);
        expect(JSON.stringify(reponse.body)).toContain('INACTIF');
      } finally {
        await statut(owner, 'ACTIVE');
      }
    });

    it('rouvre d’un geste quand le secours est utilisable', async () => {
      await basculer(true).expect(200);
      expect(await journal(AUDIT_ACTIONS.ACTIVER)).toHaveLength(2);
    });

    it('désactive aussi par une écriture complète, sous le verbe propre', async () => {
      await mettre({ ...OIDC, active: false, comptesSecours: [owner] }).expect(200);
      expect(await journal(AUDIT_ACTIONS.DESACTIVER_SSO)).toHaveLength(2);
    });

    it('refuse de basculer une entreprise sans configuration (409)', async () => {
      const reponse = await basculer(true, cookieAdminB).expect(409);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_CONFIGURATION_SSO.NON_CONFIGURE);
    });
  });

  // -------------------------------------------------------------------------
  // SAML — le certificat, jamais relu
  // -------------------------------------------------------------------------

  describe('enregistrement SAML', () => {
    it('exige un certificat au passage à SAML', async () => {
      const reponse = await mettre(SAML).expect(422);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_CONFIGURATION_SSO.CERTIFICAT_REQUIS);
    });

    it('refuse un certificat illisible', async () => {
      const reponse = await mettre({ ...SAML, certificat: 'pas un certificat' }).expect(422);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_CONFIGURATION_SSO.CERTIFICAT_INVALIDE);
    });

    it('enregistre le certificat, efface les champs OIDC et rend sa lecture', async () => {
      const reponse = await mettre({ ...SAML, certificat: CERTIFICAT_IDP }).expect(200);
      expect(reponse.body).toMatchObject({
        protocole: 'SAML',
        clientId: null,
        secretEnregistre: false,
        pointAutorisation: null,
        pointConnexion: SAML.pointConnexion,
        certificat: { bientotExpire: false },
      });
      const certificat = (reponse.body as { certificat: { sujet: string; empreinte: string } })
        .certificat;
      expect(certificat.sujet).toContain('idp-test.exemple.tn');
      expect(certificat.empreinte).toBe(lireCertificat(CERTIFICAT_IDP)?.empreinte);
      expect(JSON.stringify(reponse.body)).not.toContain('BEGIN CERTIFICATE');

      const modifications = await journal(AUDIT_ACTIONS.MODIFIER);
      const derniere = modifications[modifications.length - 1];
      expect(derniere?.after).toMatchObject({ certificat: certificat.empreinte });
      expect(JSON.stringify(derniere)).not.toContain('BEGIN CERTIFICATE');
    });

    it('conserve le certificat quand une écriture ne le porte pas', async () => {
      await mettre({ ...SAML, attributEmail: 'mail' }).expect(200);
      const config = await configEnBase();
      expect(config.certificate).toBe(CERTIFICAT_IDP);
      expect(config.emailAttribute).toBe('mail');
    });

    it('signale un certificat qui expire dans moins de trente jours', async () => {
      const expireLe = lireCertificat(CERTIFICAT_IDP)?.expireLe ?? new Date();
      const vue = await runWithTenant(TENANT_A, () =>
        service.lire(new Map(), new Date(expireLe.getTime() - 10 * 86_400_000)),
      );
      expect(vue).toMatchObject({
        avertissements: ['CERTIFICAT_BIENTOT_EXPIRE'],
        certificat: { bientotExpire: true },
      });
    });

    it('exige un nouveau secret en revenant à OIDC', async () => {
      const reponse = await mettre(OIDC).expect(422);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_CONFIGURATION_SSO.SECRET_REQUIS);
    });
  });

  // -------------------------------------------------------------------------
  // Production — aucun point d'accès en clair
  // -------------------------------------------------------------------------

  describe('en production', () => {
    afterEach(() => jest.restoreAllMocks());

    const enProduction = () => {
      const reel = env.getEnv();
      jest.spyOn(env, 'getEnv').mockReturnValue({ ...reel, NODE_ENV: 'production' });
    };

    it('refuse un fournisseur OIDC joint en clair, même sur le poste', async () => {
      enProduction();
      await expect(
        runWithTenant(TENANT_A, () =>
          service.enregistrer(
            {
              ...OIDC,
              protocole: 'OIDC',
              emetteur: 'http://localhost:9000',
              pointAutorisation: 'http://localhost:9000/authorize',
              pointJeton: 'https://idp.exemple.tn/token',
              pointCles: 'http://127.0.0.1:9000/jwks',
              clientSecret: SECRET,
            },
            admin,
            new Map(),
          ),
        ),
      ).rejects.toMatchObject({
        details: [
          { field: 'emetteur', rule: 'url-fournisseur' },
          { field: 'pointAutorisation', rule: 'url-fournisseur' },
          { field: 'pointCles', rule: 'url-fournisseur' },
        ],
      });
    });

    it('refuse un point de connexion SAML en clair', async () => {
      enProduction();
      await expect(
        runWithTenant(TENANT_A, () =>
          service.enregistrer(
            { ...SAML, protocole: 'SAML', pointConnexion: 'http://localhost:9000/sso' },
            admin,
            new Map(),
          ),
        ),
      ).rejects.toMatchObject({ details: [{ field: 'pointConnexion', rule: 'url-fournisseur' }] });
    });

    it('accepte des adresses https', async () => {
      enProduction();
      const vue = await runWithTenant(TENANT_A, () =>
        service.enregistrer({ ...SAML, protocole: 'SAML' }, admin, new Map()),
      );
      expect(vue).toMatchObject({ protocole: 'SAML' });
    });
  });
});
