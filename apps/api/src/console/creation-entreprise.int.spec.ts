import { Test } from '@nestjs/testing';
import { AVERTISSEMENT_IDENTIFIANT_LEGAL, ROLES, SCOPES, TENANT_SYSTEM_ROLES } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { flushAuditEvents } from '../common/audit/audit-log';
import { MailService } from '../mail/mail.service';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Création d'une entreprise depuis la console (HRP-020).
 *
 * Le parcours est éprouvé de bout en bout — création, invitation, acceptation,
 * connexion du Propriétaire — parce que c'est le seul endroit où l'on vérifie
 * ce qui compte vraiment : qu'un client peut entrer dans la plateforme, et que
 * l'éditeur ne peut pas entrer chez lui.
 */
describe('Console — création d’entreprise (API)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const MOT_DE_PASSE_PROPRIETAIRE = 'un-mot-de-passe-de-proprietaire';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const serveur = () => app.getHttpServer();

  let cookieOperateur: string;
  let cookieAdminClient: string;

  const CORPS = {
    nom: 'Medina Textile',
    slug: 'medina-textile-test',
    identifiantLegal: 'TN-123456',
    pays: 'TN',
    fuseau: 'Africa/Tunis',
    devise: 'TND',
    emailProprietaire: 'Proprietaire@Medina.tn',
  };

  const creer = (corps: object = CORPS, cookie = cookieOperateur) =>
    request(serveur()).post(url('/console/entreprises')).set('Cookie', cookie).send(corps);

  const entreprise = (slug: string) =>
    runWithoutTenant('contrôle', () =>
      prisma.db.tenant.findUnique({ where: { slug }, select: { id: true, name: true } }),
    );

  const jetonDInvitation = async (): Promise<string> => {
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

  /** Efface tout ce qu'un test a pu créer, entreprises comprises. */
  const nettoyer = async (): Promise<void> => {
    // Les événements d'authentification s'écrivent en arrière-plan (HRP-026) :
    // les attendre avant de purger, sinon ils renaissent après la purge et la
    // suppression des entreprises se heurte à leur clé étrangère.
    await flushAuditEvents();

    await runWithoutTenant('nettoyage', async () => {
      // Le journal d'abord : il référence l'entreprise **et** l'acteur en
      // `Restrict`, et c'est voulu (HRP-026). Par la seule porte prévue.
      await prisma.db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL hrp.audit_purge = 'on'");
        await tx.$executeRawUnsafe('DELETE FROM "journal_audit"');
      });
      await prisma.db.emailMessage.deleteMany({});
      await prisma.db.invitation.deleteMany({});
      const temoins = [TENANT_A];
      await prisma.db.roleAssignment.deleteMany({ where: { tenantId: { notIn: temoins } } });
      await prisma.db.rolePermission.deleteMany({ where: { tenantId: { notIn: temoins } } });
      await prisma.db.role.deleteMany({ where: { tenantId: { notIn: temoins } } });
      await prisma.db.session.deleteMany({ where: { user: { tenantId: { notIn: temoins } } } });
      await prisma.db.user.deleteMany({ where: { tenantId: { notIn: temoins } } });
      await prisma.db.department.deleteMany({ where: { tenantId: { notIn: temoins } } });
      await prisma.db.tenant.deleteMany({ where: { id: { notIn: temoins } } });
    });
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    const auth = module.get(AuthService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    // Compte opérateur : aucun tenant, donc aucune ligne RH accessible.
    const operateur = (
      await auth.createUser({ tenantId: null, email: 'ops@hrp.tn', password: MOT_DE_PASSE })
    ).id;
    const adminClient = (
      await auth.createUser({ tenantId: TENANT_A, email: 'admin@a.tn', password: MOT_DE_PASSE })
    ).id;

    await runWithTenant(TENANT_A, () =>
      module
        .get(RoleAssignmentService)
        .assignSystemRole(adminClient, ROLES.TENANT_ADMIN, SCOPES.ENTREPRISE),
    );

    const cookie = async (userId: string) =>
      `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

    cookieOperateur = await cookie(operateur);
    cookieAdminClient = await cookie(adminClient);
  });

  beforeEach(nettoyer);

  afterAll(async () => {
    await nettoyer();
    await resetDatabase(prisma);
    await app.close();
  });

  // ---------------------------------------------------------------------------
  // Autorisation
  // ---------------------------------------------------------------------------

  describe('autorisation', () => {
    it('refuse un administrateur d’entreprise, si large que soit sa portée — 403', async () => {
      const reponse = await creer(CORPS, cookieAdminClient);

      expect(reponse.status).toBe(403);
      expect(await entreprise(CORPS.slug)).toBeNull();
    });

    it('refuse un appel sans session — 401', async () => {
      const reponse = await request(serveur()).post(url('/console/entreprises')).send(CORPS);

      expect(reponse.status).toBe(401);
    });

    it('refuse un corps invalide — 422', async () => {
      await expect(creer({ ...CORPS, pays: 'TUN' })).resolves.toMatchObject({ status: 422 });
      await expect(creer({ ...CORPS, fuseau: 'Mars/Olympus' })).resolves.toMatchObject({
        status: 422,
      });
      await expect(
        creer({ ...CORPS, emailProprietaire: 'pas-une-adresse' }),
      ).resolves.toMatchObject({ status: 422 });
    });

    it('n’accepte aucun mot de passe de propriétaire, même proposé', async () => {
      const reponse = await creer({ ...CORPS, motDePasseProprietaire: 'intrus' });

      // Le champ est simplement ignoré : le schéma ne le connaît pas.
      expect(reponse.status).toBe(201);
      const proprietaire = await runWithoutTenant('contrôle', () =>
        prisma.db.user.findFirst({
          where: { email: 'proprietaire@medina.tn' },
          select: { passwordHash: true, status: true },
        }),
      );
      expect(proprietaire?.status).toBe('INVITED');
      expect(proprietaire?.passwordHash).not.toContain('intrus');
    });
  });

  // ---------------------------------------------------------------------------
  // CA-1
  // ---------------------------------------------------------------------------

  describe('CA-1 — entreprise, rôles, propriétaire, invitation', () => {
    it('tire l’identifiant d’URL du nom quand il n’est pas saisi, sans collision', async () => {
      const { slug: _omis, ...sansSlug } = CORPS;

      const premiere = await creer({ ...sansSlug, nom: 'Médina Atelier' });
      expect(premiere.status).toBe(201);
      expect(premiere.body.slug).toBe('medina-atelier');

      // Même nom, autre entreprise : le suivant libre, jamais un 409.
      const seconde = await creer({
        ...sansSlug,
        nom: 'Médina Atelier',
        slug: '',
        identifiantLegal: 'TN-654321',
        emailProprietaire: 'autre@medina.tn',
      });
      expect(seconde.status).toBe(201);
      expect(seconde.body.slug).toBe('medina-atelier-2');
    });

    it('refuse un nom qui ne donne aucun identifiant, en nommant le champ', async () => {
      const { slug: _omis, ...sansSlug } = CORPS;

      const reponse = await creer({ ...sansSlug, nom: 'شركة' });

      expect(reponse.status).toBe(422);
      expect(reponse.body.details).toEqual([
        expect.objectContaining({ field: 'slug', rule: 'slug-a-saisir' }),
      ]);
    });

    it('crée tout d’un coup', async () => {
      const reponse = await creer();

      expect(reponse.status).toBe(201);
      expect(reponse.body).toMatchObject({
        nom: 'Medina Textile',
        slug: 'medina-textile-test',
        proprietaire: { email: 'proprietaire@medina.tn' },
      });

      const creee = await entreprise(CORPS.slug);
      expect(creee).not.toBeNull();

      const roles = await runWithTenant(creee!.id, () => prisma.db.role.count());
      expect(roles).toBe(TENANT_SYSTEM_ROLES.length);

      const proprietaire = await runWithoutTenant('contrôle', () =>
        prisma.db.user.findFirst({
          where: { email: 'proprietaire@medina.tn' },
          select: { id: true, status: true, tenantId: true },
        }),
      );
      expect(proprietaire?.status).toBe('INVITED');
      expect(proprietaire?.tenantId).toBe(creee!.id);

      const attributions = await runWithTenant(creee!.id, () =>
        prisma.db.roleAssignment.findMany({ select: { role: { select: { code: true } } } }),
      );
      expect(attributions.map((a) => a.role.code).sort()).toEqual([
        ROLES.OWNER,
        ROLES.TENANT_ADMIN,
      ]);

      const courriel = await runWithoutTenant('contrôle', () =>
        prisma.db.emailMessage.findFirst({ where: { template: 'invitation' } }),
      );
      expect(courriel?.recipient).toBe('proprietaire@medina.tn');
      expect(courriel?.tenantId).toBe(creee!.id);
    });

    it('consigne la création au journal, avec l’opérateur pour acteur', async () => {
      const reponse = await creer();

      const entree = await runWithoutTenant('contrôle', () =>
        prisma.db.journalAudit.findFirst({
          where: { resourceType: 'entreprise', action: 'creer' },
        }),
      );

      expect(entree).toMatchObject({
        tenantId: reponse.body.id,
        resourceId: reponse.body.id,
      });
      expect(entree?.actorRoles).toContain(ROLES.OPERATOR);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-2
  // ---------------------------------------------------------------------------

  describe('CA-2 — atomicité', () => {
    it('ne laisse aucune entreprise partielle quand la mise en file échoue', async () => {
      const mail = app.get(MailService);
      const enqueue = jest
        .spyOn(mail, 'enqueue')
        .mockRejectedValueOnce(new Error('file de courriels indisponible'));

      try {
        const reponse = await creer();
        expect(reponse.status).toBe(500);
      } finally {
        enqueue.mockRestore();
      }

      expect(await entreprise(CORPS.slug)).toBeNull();

      const restes = await runWithoutTenant('contrôle', async () => ({
        comptes: await prisma.db.user.count({ where: { email: 'proprietaire@medina.tn' } }),
        invitations: await prisma.db.invitation.count(),
      }));
      expect(restes.comptes).toBe(0);
      expect(restes.invitations).toBe(0);
    });

    it('laisse la base intacte quand l’entreprise est refusée', async () => {
      await creer();
      await runWithoutTenant('nettoyage partiel', () => prisma.db.emailMessage.deleteMany({}));

      // Même slug : la contrainte d'unicité refuse.
      const doublon = await creer({ ...CORPS, identifiantLegal: 'TN-999999' });

      expect(doublon.status).toBeGreaterThanOrEqual(400);
      const courriels = await runWithoutTenant('contrôle', () => prisma.db.emailMessage.count());
      expect(courriels).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-3
  // ---------------------------------------------------------------------------

  it('CA-3 — le Propriétaire accepte, se connecte, et ne voit que son entreprise', async () => {
    const creation = await creer();
    const jeton = await jetonDInvitation();

    const acceptation = await request(serveur())
      .post(url('/auth/invitation/accepter'))
      .send({ jeton, motDePasse: MOT_DE_PASSE_PROPRIETAIRE });

    expect(acceptation.status).toBe(200);

    const connexion = await request(serveur()).post(url('/auth/login')).send({
      entreprise: CORPS.slug,
      email: 'proprietaire@medina.tn',
      password: MOT_DE_PASSE_PROPRIETAIRE,
    });
    expect(connexion.status).toBe(200);

    const cookie =
      (connexion.headers['set-cookie'] as unknown as string[] | undefined)
        ?.find((entete) => entete.startsWith('hrp_session='))
        ?.split(';')[0] ?? '';

    const moi = await request(serveur()).get(url('/auth/moi')).set('Cookie', cookie);
    expect(moi.status).toBe(200);
    expect(moi.body.tenantId).toBe(creation.body.id);
    expect(moi.body.roles).toContain(ROLES.OWNER);

    // Il ne voit que son entreprise : ses notifications sont vides, et rien
    // du journal ne parle d'une autre. Administrateur autant que Propriétaire,
    // il peut mettre son entreprise en route.
    const notifications = await request(serveur()).get(url('/notifications')).set('Cookie', cookie);
    expect(notifications.status).toBe(200);
    expect(notifications.body.total).toBe(0);

    const journal = await request(serveur()).get(url('/audit')).set('Cookie', cookie);
    expect(journal.status).toBe(200);

    const structure = await request(serveur())
      .post(url('/departements'))
      .set('Cookie', cookie)
      .send({ nom: 'Tech' });
    expect(structure.status).toBe(201);
  });

  // ---------------------------------------------------------------------------
  // CA-4
  // ---------------------------------------------------------------------------

  it('CA-4 — l’opérateur n’atteint aucun écran RH de l’entreprise créée', async () => {
    await creer();

    // Le journal d'audit est une ressource d'entreprise : l'opérateur ne
    // détient pas `securite.journal.consulter`, et sa portée `PLATEFORME`
    // n'ouvrirait de toute façon aucune ligne.
    const journal = await request(serveur()).get(url('/audit')).set('Cookie', cookieOperateur);
    expect(journal.status).toBe(403);

    const notifications = await request(serveur())
      .get(url('/notifications'))
      .set('Cookie', cookieOperateur);
    expect(notifications.status).toBe(403);

    const invitations = await request(serveur())
      .post(url('/utilisateurs/invitations'))
      .set('Cookie', cookieOperateur)
      .send({ invitations: [{ email: 'intrus@medina.tn' }] });
    expect(invitations.status).toBe(403);
  });

  // ---------------------------------------------------------------------------
  // CA-5
  // ---------------------------------------------------------------------------

  describe('CA-5 — identifiant légal déjà utilisé', () => {
    it('avertit et exige une confirmation pour un autre pays', async () => {
      await creer();

      const sansConfirmation = await creer({
        ...CORPS,
        slug: 'medina-textile-fr',
        pays: 'FR',
        fuseau: 'Europe/Paris',
        devise: 'EUR',
        emailProprietaire: 'proprietaire@medina.fr',
      });

      expect(sansConfirmation.status).toBe(409);
      expect(sansConfirmation.body.details[0].rule).toBe(AVERTISSEMENT_IDENTIFIANT_LEGAL);
      expect(await entreprise('medina-textile-fr')).toBeNull();

      const avecConfirmation = await creer({
        ...CORPS,
        slug: 'medina-textile-fr',
        pays: 'FR',
        fuseau: 'Europe/Paris',
        devise: 'EUR',
        emailProprietaire: 'proprietaire@medina.fr',
        confirmerIdentifiantLegalExistant: true,
      });

      expect(avecConfirmation.status).toBe(201);
    });

    it('refuse sans appel le même identifiant dans le même pays', async () => {
      await creer();

      const doublon = await creer({
        ...CORPS,
        slug: 'medina-textile-bis',
        emailProprietaire: 'autre@medina.tn',
        confirmerIdentifiantLegalExistant: true,
      });

      expect(doublon.status).toBe(409);
      expect(doublon.body.details[0].rule).toBe('deja-utilise-dans-ce-pays');
    });
  });
});
