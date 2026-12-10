import { Test } from '@nestjs/testing';
import { INVITATION_TTL_MS, PASSWORD_MIN_LENGTH, ROLES, SCOPES } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { MailQueueWorker } from '../mail/mail-queue.worker';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { InvitationService } from './invitation.service';

/**
 * Invitation et acceptation, de bout en bout (HRP-023).
 *
 * Le parcours complet est éprouvé par HTTP — invitation, courriel mis en file,
 * acceptation, session ouverte avec les bons rôles — parce que c'est
 * exactement là que ce mécanisme peut se casser sans qu'aucun test unitaire
 * ne s'en aperçoive.
 */
describe('Invitations — API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let invitations: InvitationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const NOUVEAU_MOT_DE_PASSE = 'un-nouveau-mot-de-passe-solide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let administrateur: string;
  let cookieAdmin: string;
  let cookieSalarie: string;

  const serveur = () => app.getHttpServer();

  /** Cookie de session posé par une réponse, parmi les autres `Set-Cookie`. */
  const cookieDeSession = (reponse: request.Response): string =>
    (reponse.headers['set-cookie'] as unknown as string[] | undefined)
      ?.find((entete) => entete.startsWith('hrp_session='))
      ?.split(';')[0] ?? '';

  const inviter = (corps: object, cookie = cookieAdmin) =>
    request(serveur()).post(url('/utilisateurs/invitations')).set('Cookie', cookie).send(corps);

  /** Récupère le jeton depuis le lien du courriel mis en file. */
  const jetonDuDernierCourriel = async (): Promise<string> => {
    const message = await runWithoutTenant('contrôle', () =>
      prisma.db.emailMessage.findFirst({
        where: { template: 'invitation' },
        orderBy: { createdAt: 'desc' },
      }),
    );

    const lien = /jeton=([A-Za-z0-9_-]+)/.exec(message?.bodyText ?? '');
    if (!lien?.[1]) throw new Error('Aucun lien d’invitation dans le courriel.');
    return lien[1];
  };

  const compte = (email: string) =>
    runWithoutTenant('contrôle', () =>
      prisma.db.user.findFirst({ where: { email }, select: { id: true, status: true } }),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    invitations = module.get(InvitationService);
    const auth = module.get(AuthService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());

    administrateur = (
      await auth.createUser({ tenantId: TENANT_A, email: 'admin@a.tn', password: MOT_DE_PASSE })
    ).id;
    const salarie = (
      await auth.createUser({ tenantId: TENANT_A, email: 'salarie@a.tn', password: MOT_DE_PASSE })
    ).id;

    await runWithTenant(TENANT_A, () =>
      module
        .get(RoleAssignmentService)
        .assignSystemRole(administrateur, ROLES.TENANT_ADMIN, SCOPES.ENTREPRISE),
    );

    const cookie = async (userId: string) =>
      `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

    cookieAdmin = await cookie(administrateur);
    cookieSalarie = await cookie(salarie);
  });

  beforeEach(async () => {
    // Tous les comptes créés par les tests disparaissent, y compris ceux
    // devenus actifs par acceptation : sans cela, le test suivant invitant la
    // même adresse se heurterait à `CA-5` et échouerait pour une raison qui
    // n'a rien à voir avec ce qu'il vérifie.
    await runWithoutTenant('nettoyage', async () => {
      await prisma.db.invitation.deleteMany({});
      await prisma.db.emailMessage.deleteMany({});
      const fixtures = ['admin@a.tn', 'salarie@a.tn'];
      // Le journal référence son acteur en `onDelete: Restrict` (HRP-026) :
      // il part en premier, par la seule porte prévue pour cela.
      await prisma.db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL hrp.audit_purge = 'on'");
        await tx.$executeRawUnsafe('DELETE FROM "journal_audit"');
      });
      await prisma.db.roleAssignment.deleteMany({
        where: { user: { email: { notIn: fixtures } } },
      });
      await prisma.db.session.deleteMany({ where: { user: { email: { notIn: fixtures } } } });
      await prisma.db.user.deleteMany({ where: { email: { notIn: fixtures } } });
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // ---------------------------------------------------------------------------
  // Autorisation
  // ---------------------------------------------------------------------------

  describe('autorisation', () => {
    it('refuse un compte sans la permission — 403', async () => {
      const reponse = await inviter({ invitations: [{ email: 'x@a.tn' }] }, cookieSalarie);

      expect(reponse.status).toBe(403);
    });

    it('refuse un appel sans session — 401', async () => {
      const reponse = await request(serveur())
        .post(url('/utilisateurs/invitations'))
        .send({ invitations: [{ email: 'x@a.tn' }] });

      expect(reponse.status).toBe(401);
    });

    it('refuse un corps invalide — 422', async () => {
      await expect(inviter({ invitations: [] })).resolves.toMatchObject({ status: 422 });
      await expect(inviter({ invitations: [{ email: 'pas-une-adresse' }] })).resolves.toMatchObject(
        { status: 422 },
      );
    });
  });

  // ---------------------------------------------------------------------------
  // CA-1
  // ---------------------------------------------------------------------------

  describe('CA-1 — invitation', () => {
    it('crée un compte invité avec ses rôles et met un courriel en file', async () => {
      const reponse = await inviter({
        invitations: [
          { email: 'Nouvelle@A.tn', roles: [{ code: ROLES.MANAGER, scope: SCOPES.SOUS_ARBRE }] },
        ],
      });

      expect(reponse.status).toBe(201);
      expect(reponse.body.envoyees).toHaveLength(1);
      expect(reponse.body.refusees).toEqual([]);

      // L'adresse est normalisée : une casse différente ne crée pas un doublon.
      const cree = await compte('nouvelle@a.tn');
      expect(cree?.status).toBe('INVITED');

      const attributions = await runWithTenant(TENANT_A, () =>
        prisma.db.roleAssignment.findMany({
          where: { userId: cree!.id },
          select: { scope: true, role: { select: { code: true } } },
        }),
      );
      expect(attributions).toHaveLength(1);
      expect(attributions[0]).toMatchObject({
        scope: SCOPES.SOUS_ARBRE,
        role: { code: ROLES.MANAGER },
      });

      const courriel = await runWithoutTenant('contrôle', () =>
        prisma.db.emailMessage.findFirst({ where: { template: 'invitation' } }),
      );
      expect(courriel?.recipient).toBe('nouvelle@a.tn');
    });

    it('n’écrit jamais de mot de passe dans le courriel', async () => {
      await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });

      const courriel = await runWithoutTenant('contrôle', () =>
        prisma.db.emailMessage.findFirst({ where: { template: 'invitation' } }),
      );

      expect(courriel?.bodyText).not.toMatch(/mot de passe\s*:/i);
      expect(courriel?.bodyText).toContain('/invitation?jeton=');
    });

    it('accepte une invitation sans rôle : le rôle Employé est implicite', async () => {
      const reponse = await inviter({ invitations: [{ email: 'salariee@a.tn' }] });

      expect(reponse.status).toBe(201);
      expect(reponse.body.envoyees).toHaveLength(1);
    });

    it('traite un lot sans l’abandonner sur un refus', async () => {
      const reponse = await inviter({
        invitations: [
          { email: 'une@a.tn' },
          { email: 'admin@a.tn' }, // déjà actif : refusée
          { email: 'deux@a.tn' },
        ],
      });

      expect(reponse.body.envoyees.map((e: { email: string }) => e.email)).toEqual([
        'une@a.tn',
        'deux@a.tn',
      ]);
      expect(reponse.body.refusees).toEqual([
        { email: 'admin@a.tn', raison: 'compte-actif-existant' },
      ]);
    });

    it('nomme le refus d’un rôle inconnu sans rien créer', async () => {
      const reponse = await inviter({
        invitations: [{ email: 'inconnue@a.tn', roles: [{ code: 'role-fantome' }] }],
      });

      expect(reponse.body.refusees).toEqual([{ email: 'inconnue@a.tn', raison: 'role-inconnu' }]);
    });

    it('nomme le refus d’une portée incompatible', async () => {
      const reponse = await inviter({
        invitations: [
          { email: 'inconnue@a.tn', roles: [{ code: ROLES.MANAGER, scope: SCOPES.ENTREPRISE }] },
        ],
      });

      expect(reponse.body.refusees).toEqual([{ email: 'inconnue@a.tn', raison: 'portee-refusee' }]);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-5
  // ---------------------------------------------------------------------------

  describe('CA-5 — adresse déjà rattachée à un compte actif', () => {
    it('refuse, et le dit explicitement', async () => {
      const reponse = await inviter({ invitations: [{ email: 'admin@a.tn' }] });

      expect(reponse.body.envoyees).toEqual([]);
      expect(reponse.body.refusees[0].raison).toBe('compte-actif-existant');
    });

    it('laisse réinviter un compte encore en attente', async () => {
      await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });
      const seconde = await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });

      expect(seconde.body.envoyees).toHaveLength(1);

      // Un seul compte, un seul lien ouvert.
      const comptes = await runWithoutTenant('contrôle', () =>
        prisma.db.user.count({ where: { email: 'nouvelle@a.tn' } }),
      );
      const ouvertes = await runWithoutTenant('contrôle', () =>
        prisma.db.invitation.count({ where: { usedAt: null } }),
      );
      expect(comptes).toBe(1);
      expect(ouvertes).toBe(1);
    });

    it('n’empêche pas la même adresse dans une autre entreprise', async () => {
      await inviter({ invitations: [{ email: 'partagee@exemple.tn' }] });

      const chezB = await runWithTenant(TENANT_B, () =>
        invitations.inviter([{ email: 'partagee@exemple.tn', roles: [] }], null),
      );

      expect(chezB.envoyees).toHaveLength(1);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-2
  // ---------------------------------------------------------------------------

  describe('CA-2 — acceptation', () => {
    it('active le compte, consomme l’invitation et ouvre une session', async () => {
      await inviter({
        invitations: [{ email: 'nouvelle@a.tn', roles: [{ code: ROLES.HR_MANAGER }] }],
      });
      const jeton = await jetonDuDernierCourriel();

      const reponse = await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton, motDePasse: NOUVEAU_MOT_DE_PASSE });

      expect(reponse.status).toBe(200);
      expect(reponse.body.statut).toBe('session');
      expect(cookieDeSession(reponse)).toContain('hrp_session=');

      expect((await compte('nouvelle@a.tn'))?.status).toBe('ACTIVE');

      const consommee = await runWithoutTenant('contrôle', () =>
        prisma.db.invitation.findFirst({ where: { usedAt: { not: null } } }),
      );
      expect(consommee).not.toBeNull();
    });

    it('permet ensuite de se connecter avec le mot de passe choisi, et les bons rôles', async () => {
      await inviter({
        invitations: [{ email: 'nouvelle@a.tn', roles: [{ code: ROLES.HR_MANAGER }] }],
      });
      const jeton = await jetonDuDernierCourriel();
      await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton, motDePasse: NOUVEAU_MOT_DE_PASSE });

      const connexion = await request(serveur()).post(url('/auth/login')).send({
        entreprise: 'entreprise-a',
        email: 'nouvelle@a.tn',
        password: NOUVEAU_MOT_DE_PASSE,
      });

      expect(connexion.status).toBe(200);

      const cree = await compte('nouvelle@a.tn');
      const roles = await runWithTenant(TENANT_A, () =>
        app.get(RoleAssignmentService).rolesFor(cree!.id),
      );
      expect(roles).toContain(ROLES.HR_MANAGER);
    });

    it('refuse un jeton déjà servi, sans dire pourquoi', async () => {
      await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });
      const jeton = await jetonDuDernierCourriel();
      await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton, motDePasse: NOUVEAU_MOT_DE_PASSE });

      const rejeu = await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton, motDePasse: NOUVEAU_MOT_DE_PASSE });

      expect(rejeu.status).toBe(409);
    });

    it('refuse un jeton inconnu avec le même code', async () => {
      const reponse = await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton: 'jeton-invente', motDePasse: NOUVEAU_MOT_DE_PASSE });

      expect(reponse.status).toBe(409);
    });

    it('ne consomme pas le lien quand le mot de passe est refusé', async () => {
      await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });
      const jeton = await jetonDuDernierCourriel();

      const refus = await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton, motDePasse: 'court' });
      expect(refus.status).toBe(422);

      const reprise = await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton, motDePasse: NOUVEAU_MOT_DE_PASSE });
      expect(reprise.status).toBe(200);
      expect(NOUVEAU_MOT_DE_PASSE.length).toBeGreaterThanOrEqual(PASSWORD_MIN_LENGTH);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-3
  // ---------------------------------------------------------------------------

  describe('CA-3 — lien expiré', () => {
    it('refuse un lien de plus de sept jours', async () => {
      await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });
      const jeton = await jetonDuDernierCourriel();

      await runWithoutTenant('vieillissement du lien', () =>
        prisma.db.invitation.updateMany({
          where: { usedAt: null },
          data: { expiresAt: new Date(Date.now() - 1000) },
        }),
      );

      const reponse = await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton, motDePasse: NOUVEAU_MOT_DE_PASSE });

      expect(reponse.status).toBe(409);
      expect((await compte('nouvelle@a.tn'))?.status).toBe('INVITED');
    });

    it('pose une expiration à sept jours', async () => {
      const avant = Date.now();
      const reponse = await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });

      const expire = new Date(reponse.body.envoyees[0].expiresAt).getTime();
      expect(expire - avant).toBeGreaterThan(INVITATION_TTL_MS - 60_000);
      expect(expire - avant).toBeLessThan(INVITATION_TTL_MS + 60_000);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-4
  // ---------------------------------------------------------------------------

  describe('CA-4 — renvoi', () => {
    const inviterPuisRenvoyer = async () => {
      const premiere = await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });
      const premierJeton = await jetonDuDernierCourriel();

      const renvoi = await request(serveur())
        .post(url(`/utilisateurs/invitations/${premiere.body.envoyees[0].id}/renvoyer`))
        .set('Cookie', cookieAdmin);

      return { premierJeton, renvoi, secondJeton: await jetonDuDernierCourriel() };
    };

    it('invalide l’ancien lien et n’en laisse qu’un valide', async () => {
      const { premierJeton, renvoi, secondJeton } = await inviterPuisRenvoyer();

      expect(renvoi.status).toBe(200);
      expect(secondJeton).not.toBe(premierJeton);

      const ouvertes = await runWithoutTenant('contrôle', () =>
        prisma.db.invitation.count({ where: { usedAt: null } }),
      );
      expect(ouvertes).toBe(1);

      const ancien = await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton: premierJeton, motDePasse: NOUVEAU_MOT_DE_PASSE });
      expect(ancien.status).toBe(409);
    });

    it('laisse le nouveau lien fonctionner', async () => {
      const { secondJeton } = await inviterPuisRenvoyer();

      const reponse = await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton: secondJeton, motDePasse: NOUVEAU_MOT_DE_PASSE });

      expect(reponse.status).toBe(200);
    });

    it('refuse de renvoyer une invitation déjà acceptée', async () => {
      const premiere = await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });
      const jeton = await jetonDuDernierCourriel();
      await request(serveur())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton, motDePasse: NOUVEAU_MOT_DE_PASSE });

      const renvoi = await request(serveur())
        .post(url(`/utilisateurs/invitations/${premiere.body.envoyees[0].id}/renvoyer`))
        .set('Cookie', cookieAdmin);

      expect(renvoi.status).toBe(409);
    });

    it('renvoie 404 pour l’invitation d’une autre entreprise', async () => {
      const chezB = await runWithTenant(TENANT_B, () =>
        invitations.inviter([{ email: 'chez-b@b.tn', roles: [] }], null),
      );

      const renvoi = await request(serveur())
        .post(url(`/utilisateurs/invitations/${chezB.envoyees[0]!.id}/renvoyer`))
        .set('Cookie', cookieAdmin);

      expect(renvoi.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-6
  // ---------------------------------------------------------------------------

  it('CA-6 — ferme la session en cours avant d’accepter sous un autre compte', async () => {
    await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });
    const jeton = await jetonDuDernierCourriel();

    // Session jetable : celle du test, pas celle des autres cas.
    const sessionOuverte = `hrp_session=${(await app.get(AuthService).ouvrirSession(administrateur)).token}`;

    // L'administrateur, connecté, ouvre le lien reçu par quelqu'un d'autre.
    const reponse = await request(serveur())
      .post(url('/auth/invitation/accepter'))
      .set('Cookie', sessionOuverte)
      .send({ jeton, motDePasse: NOUVEAU_MOT_DE_PASSE });

    expect(reponse.status).toBe(200);

    // L'ancienne session ne vaut plus rien : elle a été révoquée.
    const ancienne = await request(serveur()).get(url('/auth/moi')).set('Cookie', sessionOuverte);
    expect(ancienne.status).toBe(401);

    // Le nouveau cookie est celui de l'invitée.
    const nouveauCookie = cookieDeSession(reponse);
    const maintenant = await request(serveur()).get(url('/auth/moi')).set('Cookie', nouveauCookie);
    expect(maintenant.status).toBe(200);
    expect(maintenant.body.userId).toBe((await compte('nouvelle@a.tn'))?.id);
  });

  // ---------------------------------------------------------------------------
  // Courriel réellement envoyé
  // ---------------------------------------------------------------------------

  it('fait partir le courriel au passage du travailleur', async () => {
    await inviter({ invitations: [{ email: 'nouvelle@a.tn' }] });

    await app.get(MailQueueWorker).processPending();

    const message = await runWithoutTenant('contrôle', () =>
      prisma.db.emailMessage.findFirst({ where: { template: 'invitation' } }),
    );
    expect(message?.status).toBe('SENT');
  });
});
