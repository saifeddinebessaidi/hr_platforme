import { Test } from '@nestjs/testing';
import { NOTIFICATION_TYPES, ROLES, SCOPES } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';
import { NotificationService } from './notification.service';

/**
 * Écran Notifications, côté API (HRP-030).
 *
 * Ce qui est éprouvé ici tient en une phrase : **le destinataire vient de la
 * session, et d'elle seule**. Aucun endpoint n'accepte d'identifiant, et la
 * notification d'autrui est introuvable (`CA-4`).
 */
describe('Notifications — API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let notifications: NotificationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let manager: string;
  let autreManager: string;
  let cookieManager: string;
  let cookieAutre: string;

  const notifier = (destinataire: string, resourceId: string) =>
    runWithTenant(TENANT_A, () =>
      notifications.envoyer({
        type: NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER,
        destinataires: [destinataire],
        variables: { demandeur: 'Alice', debut: '2026-12-01', fin: '2026-12-05' },
        resourceId,
      }),
    );

  const premiereDe = async (cookie: string) => {
    const { body } = await request(app.getHttpServer())
      .get(url('/notifications'))
      .set('Cookie', cookie);
    return body.items[0];
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    notifications = module.get(NotificationService);
    const auth = module.get(AuthService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    manager = (
      await auth.createUser({ tenantId: TENANT_A, email: 'manager@a.tn', password: MOT_DE_PASSE })
    ).id;
    autreManager = (
      await auth.createUser({ tenantId: TENANT_A, email: 'autre@a.tn', password: MOT_DE_PASSE })
    ).id;

    const attributions = module.get(RoleAssignmentService);
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(manager, ROLES.MANAGER, SCOPES.EQUIPE_DIRECTE);
      await attributions.assignSystemRole(autreManager, ROLES.MANAGER, SCOPES.EQUIPE_DIRECTE);
    });

    const cookie = async (userId: string) =>
      `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

    cookieManager = await cookie(manager);
    cookieAutre = await cookie(autreManager);
  });

  beforeEach(async () => {
    await runWithoutTenant('nettoyage', () => prisma.db.notification.deleteMany({}));
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // ---------------------------------------------------------------------------
  // CA-1 — compteur
  // ---------------------------------------------------------------------------

  describe('CA-1 — compteur de non lues', () => {
    it('rend le nombre exact de non lues avec la liste', async () => {
      await notifier(manager, 'demande-1');
      await notifier(manager, 'demande-2');

      const { body } = await request(app.getHttpServer())
        .get(url('/notifications'))
        .set('Cookie', cookieManager);

      expect(body.nonLues).toBe(2);
      expect(body.total).toBe(2);
    });

    it('ne compte que les siennes', async () => {
      await notifier(autreManager, 'demande-1');

      const { body } = await request(app.getHttpServer())
        .get(url('/notifications'))
        .set('Cookie', cookieManager);

      expect(body.nonLues).toBe(0);
      expect(body.items).toEqual([]);
    });

    it('compte toutes pages confondues', async () => {
      await notifier(manager, 'demande-1');
      await notifier(manager, 'demande-2');
      await notifier(manager, 'demande-3');

      const { body } = await request(app.getHttpServer())
        .get(url('/notifications?pageSize=1'))
        .set('Cookie', cookieManager);

      expect(body.items).toHaveLength(1);
      expect(body.nonLues).toBe(3);
    });

    it('filtre sur les non lues à la demande', async () => {
      await notifier(manager, 'demande-1');
      const premiere = await premiereDe(cookieManager);
      await request(app.getHttpServer())
        .patch(url(`/notifications/${premiere.id}/lue`))
        .set('Cookie', cookieManager);
      await notifier(manager, 'demande-2');

      const { body } = await request(app.getHttpServer())
        .get(url('/notifications?nonLues=true'))
        .set('Cookie', cookieManager);

      expect(body.total).toBe(1);
      expect(body.items[0].resourceId).toBe('demande-2');
    });
  });

  // ---------------------------------------------------------------------------
  // CA-2 — ouverture
  // ---------------------------------------------------------------------------

  describe('CA-2 — ouvrir une notification', () => {
    it('la marque lue et rend la ressource visée', async () => {
      await notifier(manager, 'demande-1');
      const premiere = await premiereDe(cookieManager);

      const { status, body } = await request(app.getHttpServer())
        .patch(url(`/notifications/${premiere.id}/lue`))
        .set('Cookie', cookieManager);

      expect(status).toBe(200);
      expect(body.readAt).not.toBeNull();
      expect(body.resourceType).toBe('demande_conge');
      expect(body.resourceId).toBe('demande-1');
      expect(body.accessible).toBe(true);
    });

    it('reste sans effet si on l’ouvre deux fois', async () => {
      await notifier(manager, 'demande-1');
      const premiere = await premiereDe(cookieManager);

      const une = await request(app.getHttpServer())
        .patch(url(`/notifications/${premiere.id}/lue`))
        .set('Cookie', cookieManager);
      const deux = await request(app.getHttpServer())
        .patch(url(`/notifications/${premiere.id}/lue`))
        .set('Cookie', cookieManager);

      expect(deux.status).toBe(200);
      expect(deux.body.readAt).toBe(une.body.readAt);
    });

    it('rend une clé de traduction et des variables, jamais une phrase', async () => {
      await notifier(manager, 'demande-1');
      const premiere = await premiereDe(cookieManager);

      expect(premiere.messageKey).toBe('notifications.types.congesDemandeAValider');
      expect(premiere.variables).toMatchObject({ demandeur: 'Alice' });
    });
  });

  // ---------------------------------------------------------------------------
  // CA-3 — tout marquer lu
  // ---------------------------------------------------------------------------

  describe('CA-3 — tout marquer comme lu', () => {
    it('solde le compteur, et l’état persiste', async () => {
      await notifier(manager, 'demande-1');
      await notifier(manager, 'demande-2');

      const { body } = await request(app.getHttpServer())
        .post(url('/notifications/tout-lire'))
        .set('Cookie', cookieManager);

      expect(body.marquees).toBe(2);

      const apres = await request(app.getHttpServer())
        .get(url('/notifications'))
        .set('Cookie', cookieManager);
      expect(apres.body.nonLues).toBe(0);
      expect(apres.body.total).toBe(2); // lues, mais toujours là
    });

    it('ne touche pas aux notifications des autres', async () => {
      await notifier(autreManager, 'demande-1');

      await request(app.getHttpServer())
        .post(url('/notifications/tout-lire'))
        .set('Cookie', cookieManager);

      const { body } = await request(app.getHttpServer())
        .get(url('/notifications'))
        .set('Cookie', cookieAutre);
      expect(body.nonLues).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-4 — cloisonnement par destinataire
  // ---------------------------------------------------------------------------

  describe('CA-4 — destinataire déduit de la session', () => {
    it('renvoie 404 sur la notification d’un autre compte', async () => {
      await notifier(autreManager, 'demande-1');
      const sienne = await premiereDe(cookieAutre);

      const reponse = await request(app.getHttpServer())
        .patch(url(`/notifications/${sienne.id}/lue`))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(404);
    });

    it('renvoie 404 sur un identifiant inexistant', async () => {
      const reponse = await request(app.getHttpServer())
        .patch(url('/notifications/01930000-0000-7000-8000-0000000000ff/lue'))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(404);
    });

    it('refuse un appel sans session', async () => {
      await expect(request(app.getHttpServer()).get(url('/notifications'))).resolves.toMatchObject({
        status: 401,
      });
      await expect(
        request(app.getHttpServer()).post(url('/notifications/tout-lire')),
      ).resolves.toMatchObject({ status: 401 });
    });

    it('n’accepte aucun identifiant de destinataire en paramètre', async () => {
      await notifier(autreManager, 'demande-1');

      // Le paramètre est simplement ignoré : la liste reste celle de la session.
      const { body } = await request(app.getHttpServer())
        .get(url(`/notifications?destinataire=${autreManager}&userId=${autreManager}`))
        .set('Cookie', cookieManager);

      expect(body.items).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-5 — collection vide
  // ---------------------------------------------------------------------------

  it('CA-5 — rend une collection vide plutôt qu’une erreur', async () => {
    const { status, body } = await request(app.getHttpServer())
      .get(url('/notifications'))
      .set('Cookie', cookieManager);

    expect(status).toBe(200);
    expect(body).toMatchObject({ items: [], total: 0, nonLues: 0 });
  });
});
