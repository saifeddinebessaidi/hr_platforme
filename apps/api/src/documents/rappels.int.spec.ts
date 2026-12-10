import { Test } from '@nestjs/testing';
import { NOTIFICATION_TYPES, ROLES, type DocumentFiche } from '@hrp/shared';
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
import { RappelsWorker } from './rappels.worker';
import {
  TENANT_A,
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Rappels d'expiration (HRP-046).
 *
 * Ce qui s'éprouve ici est **l'absence de doublon** — une propriété qui ne se
 * voit qu'en rejouant la tâche — et le silence : pour un dossier clos, pour
 * une échéance trop lointaine, pour un document déjà expiré.
 */
describe('Rappels d’expiration des documents', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let rappels: RappelsWorker;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const PDF = Buffer.from('%PDF-1.7\nun contrat').toString('base64');

  let cookieRh: string;
  let rhUserId: string;
  let employeUserId: string;
  let employeId: string;

  /** Date civile décalée de `jours` par rapport à aujourd'hui. */
  const dans = (jours: number): string => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + jours);
    return date.toISOString().slice(0, 10);
  };

  const deposer = (corps: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(url('/documents'))
      .set('Cookie', cookieRh)
      .send({
        employeId,
        categorie: 'CONTRAT',
        nomFichier: 'contrat.pdf',
        contenuBase64: PDF,
        ...corps,
      });

  const notificationsDe = (userId: string, type?: string) =>
    runWithoutTenant('lecture des notifications (test)', () =>
      prisma.db.notification.findMany({
        where: { recipientUserId: userId, ...(type ? { type } : {}) },
        orderBy: { createdAt: 'asc' },
      }),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);
    rappels = module.get(RappelsWorker);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.documentReminder.deleteMany({});
      await prisma.db.notification.deleteMany({});
      await prisma.db.documentAccessLog.deleteMany({});
      await prisma.db.employeeDocument.deleteMany({});
      await prisma.db.file.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.user.deleteMany({});
    });
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
    rhUserId = await compte('rh@a.tn');
    employeUserId = await compte('employe@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rhUserId, ROLES.HR_MANAGER);

      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Siège',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
        },
        select: { id: true },
      });
      const dep = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });

      employeId = (
        await prisma.db.employee.create({
          data: {
            tenantId: TENANT_A,
            employeeNumber: 'E-001',
            firstName: 'Amina',
            lastName: 'Ben Salah',
            workEmail: 'amina@a.tn',
            jobTitle: 'Développeuse',
            departmentId: dep.id,
            siteId: site.id,
            status: 'ACTIVE',
            hireDate: new Date('2026-03-01T00:00:00.000Z'),
            userId: employeUserId,
          },
          select: { id: true },
        })
      ).id;
    });

    cookieRh = `hrp_session=${(await auth.ouvrirSession(rhUserId)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — le rappel part
  // -------------------------------------------------------------------------

  describe('CA-1 — un document expirant dans 30 jours prévient les RH', () => {
    it('crée la notification', async () => {
      await deposer({ dateExpiration: dans(30) }).expect(201);

      const rapport = await rappels.envoyerLesRappels();

      expect(rapport.rappels).toBeGreaterThan(0);
      const recues = await notificationsDe(rhUserId, NOTIFICATION_TYPES.EMPLOYES_DOCUMENT_EXPIRE);
      expect(recues.length).toBeGreaterThan(0);
      expect(recues[0]?.variables).toMatchObject({ document: 'contrat.pdf' });
    });

    it('ne prévient personne trop tôt', async () => {
      await deposer({ dateExpiration: dans(200) }).expect(201);

      // Au-delà de l'horizon, le document n'est même pas sélectionné.
      expect((await rappels.envoyerLesRappels()).rappels).toBe(0);
      expect(await notificationsDe(rhUserId)).toHaveLength(0);
    });

    it('ne prévient pas pour un document sans date d’expiration', async () => {
      await deposer({}).expect(201);

      expect((await rappels.envoyerLesRappels()).examines).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — l'idempotence
  // -------------------------------------------------------------------------

  describe('CA-2 — deux passages ne font pas deux rappels', () => {
    it('n’écrit rien à la seconde exécution', async () => {
      await deposer({ dateExpiration: dans(30) }).expect(201);

      const premier = await rappels.envoyerLesRappels();
      const second = await rappels.envoyerLesRappels();

      expect(premier.rappels).toBe(2); // les échéances 60 et 30, toutes deux atteintes
      expect(second.rappels).toBe(0);
    });

    it('envoie l’échéance suivante le moment venu, sans répéter la précédente', async () => {
      await deposer({ dateExpiration: dans(30) }).expect(201);
      await rappels.envoyerLesRappels();

      // Vingt-trois jours plus tard, l'échéance à 7 jours est atteinte.
      const plusTard = new Date();
      plusTard.setUTCDate(plusTard.getUTCDate() + 23);

      expect((await rappels.envoyerLesRappels(plusTard)).rappels).toBe(1);

      const posees = await runWithTenant(TENANT_A, () =>
        prisma.db.documentReminder.findMany({ orderBy: { daysBefore: 'desc' } }),
      );
      expect(posees.map((ligne) => ligne.daysBefore)).toEqual([60, 30, 7]);
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — le document expiré
  // -------------------------------------------------------------------------

  describe('CA-3 — un document expiré est signalé', () => {
    it('rend un nombre de jours négatif', async () => {
      await deposer({ dateExpiration: dans(-12) }).expect(201);

      const documents = (
        await request(app.getHttpServer())
          .get(url(`/employes/${employeId}/documents`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as DocumentFiche[];

      expect(documents[0]?.joursAvantExpiration).toBe(-12);
    });

    it('n’envoie plus de rappel une fois le terme passé', async () => {
      await deposer({ dateExpiration: dans(-12) }).expect(201);

      // Répéter « il expire dans trente jours » serait faux.
      expect((await rappels.envoyerLesRappels()).rappels).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — l'employé
  // -------------------------------------------------------------------------

  describe('CA-4 — l’employé est prévenu sans détail sensible', () => {
    it('reçoit un message qui ne nomme pas le document', async () => {
      await deposer({ dateExpiration: dans(30) }).expect(201);
      await rappels.envoyerLesRappels();

      const sienne = await notificationsDe(employeUserId, NOTIFICATION_TYPES.MOI_DOCUMENT_EXPIRE);
      expect(sienne.length).toBeGreaterThan(0);
      // Ni titre ni catégorie : « votre titre de séjour expire » en dirait
      // déjà trop dans une liste lue par-dessus l'épaule.
      expect(JSON.stringify(sienne[0]?.variables)).not.toContain('contrat');
      expect(sienne[0]?.resourceId).not.toBeNull();
    });

    it('ne prévient pas l’employé pour une catégorie qui ne le prévoit pas', async () => {
      await deposer({ categorie: 'ATTESTATION', dateExpiration: dans(30) }).expect(201);
      await rappels.envoyerLesRappels();

      expect(await notificationsDe(employeUserId)).toHaveLength(0);
      expect((await notificationsDe(rhUserId)).length).toBeGreaterThan(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — l'employé parti
  // -------------------------------------------------------------------------

  describe('CA-5 — un dossier clos ne reçoit plus de rappel', () => {
    it('se tait pour un employé parti', async () => {
      await deposer({ dateExpiration: dans(30) }).expect(201);
      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.update({
          where: { id: employeId },
          data: { status: 'LEFT', departureDate: new Date() },
        }),
      );

      // Prévenir du renouvellement du contrat de quelqu'un qui est parti
      // ferait rouvrir un dossier clos.
      const rapport = await rappels.envoyerLesRappels();
      expect(rapport.examines).toBe(0);
      expect(await notificationsDe(rhUserId)).toHaveLength(0);
    });
  });
});
