import { Test } from '@nestjs/testing';
import { ROLES, type ConsultationDocument, type DocumentFiche, type LienSigne } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { flushAuditEvents } from '../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Documents de l'employé (HRP-045).
 *
 * La matrice de visibilité est pure et éprouvée ailleurs ; ce qui se vérifie
 * ici est qu'elle est **réellement branchée** — que le manager reçoit 404 sur
 * un confidentiel RH, que l'historique se remplit, et qu'une tentative
 * d'accès par identifiant manipulé laisse une trace (`CA-5`).
 */
describe('Documents de l’employé', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const PDF = Buffer.from('%PDF-1.7\nun contrat').toString('base64');

  let cookieRh: string;
  let cookieManager: string;
  let cookieEmploye: string;
  let cookieCollegue: string;

  let socle: { siteId: string; departementId: string };
  let chefId: string;
  let employeId: string;
  let collegueId: string;

  const deposer = (corps: Record<string, unknown>, cookie = cookieRh) =>
    request(app.getHttpServer())
      .post(url('/documents'))
      .set('Cookie', cookie)
      .send({
        employeId,
        categorie: 'CONTRAT',
        nomFichier: 'contrat.pdf',
        contenuBase64: PDF,
        ...corps,
      });

  const lister = (id: string, cookie: string) =>
    request(app.getHttpServer())
      .get(url(`/employes/${id}/documents`))
      .set('Cookie', cookie);

  const emettreUnLien = (documentId: string, cookie: string) =>
    request(app.getHttpServer())
      .post(url(`/documents/${documentId}/lien`))
      .set('Cookie', cookie);

  // Les refus sensibles sont consignés **hors de la requête** (`HRP-042`) :
  // l'attente vit dans le lecteur et non aux points d'appel, où elle aurait
  // fini par manquer au suivant (`HRP-100`, `CA-7`).
  const journalDe = async (action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { action, resourceType: 'document_employe' },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  const creerDossier = (surcharge: Record<string, unknown>) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.employee.create({
        data: {
          tenantId: TENANT_A,
          employeeNumber: 'E-000',
          firstName: 'Amina',
          lastName: 'Ben Salah',
          workEmail: 'amina@a.tn',
          jobTitle: 'Développeuse',
          departmentId: socle.departementId,
          siteId: socle.siteId,
          status: 'ACTIVE',
          hireDate: new Date('2026-03-01T00:00:00.000Z'),
          ...surcharge,
        },
        select: { id: true },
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

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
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
    const rh = await compte('rh@a.tn');
    const manager = await compte('manager@a.tn');
    const employe = await compte('employe@a.tn');
    const collegue = await compte('collegue@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(manager, ROLES.MANAGER);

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
      socle = { siteId: site.id, departementId: dep.id };
    });

    chefId = (
      await creerDossier({
        employeeNumber: 'M-001',
        firstName: 'Sami',
        lastName: 'Trabelsi',
        workEmail: 'sami@a.tn',
        userId: manager,
      })
    ).id;
    employeId = (
      await creerDossier({ employeeNumber: 'E-001', userId: employe, managerId: chefId })
    ).id;
    collegueId = (
      await creerDossier({
        employeeNumber: 'E-002',
        firstName: 'Leïla',
        lastName: 'Khelifi',
        workEmail: 'leila@a.tn',
        userId: collegue,
      })
    ).id;

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieManager = await cookie(manager);
    cookieEmploye = await cookie(employe);
    cookieCollegue = await cookie(collegue);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — mes documents
  // -------------------------------------------------------------------------

  describe('CA-1 — l’employé accède à ses documents', () => {
    it('les voit et obtient un lien de téléchargement', async () => {
      const document = (await deposer({}).expect(201)).body as DocumentFiche;

      const miens = (await lister(employeId, cookieEmploye).expect(200)).body as DocumentFiche[];
      expect(miens.map((ligne) => ligne.id)).toEqual([document.id]);

      const lien = (await emettreUnLien(document.id, cookieEmploye).expect(201)).body as LienSigne;
      const telechargement = await request(app.getHttpServer())
        .get(url(lien.url))
        .set('Cookie', cookieEmploye);

      expect(telechargement.status).toBe(200);
    });

    it('ne voit pas un document déposé pour les RH sur son dossier', async () => {
      await deposer({ visibleParEmploye: false }).expect(201);

      expect((await lister(employeId, cookieEmploye)).body).toHaveLength(0);
      // Les RH, eux, le voient : c'est leur dossier.
      expect((await lister(employeId, cookieRh)).body).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — le manager
  // -------------------------------------------------------------------------

  describe('CA-2 — le manager ne voit que le partagé', () => {
    it('ne voit pas un contrat, non partagé par défaut', async () => {
      await deposer({ categorie: 'CONTRAT' }).expect(201);

      expect((await lister(employeId, cookieManager).expect(200)).body).toHaveLength(0);
    });

    it('voit une attestation, partagée par défaut', async () => {
      await deposer({ categorie: 'ATTESTATION', nomFichier: 'attestation.pdf' }).expect(201);

      expect((await lister(employeId, cookieManager).expect(200)).body).toHaveLength(1);
    });

    it('ne voit **jamais** un confidentiel RH, même déposé comme partagé', async () => {
      const document = (
        await deposer({
          categorie: 'AUTRE',
          sensibilite: 'CONFIDENTIEL_RH',
          partageAvecLeManager: true,
        }).expect(201)
      ).body as DocumentFiche;

      // Le partage demandé n'a même pas été enregistré : la sensibilité
      // l'emporte, et la base le répète par une contrainte.
      expect(document.partageAvecLeManager).toBe(false);
      expect((await lister(employeId, cookieManager)).body).toHaveLength(0);
      await emettreUnLien(document.id, cookieManager).expect(404);
    });

    it('n’atteint pas le dossier d’un employé qui n’est pas le sien', async () => {
      await deposer({ employeId: collegueId, categorie: 'ATTESTATION' }).expect(201);

      // **404 et non une liste vide** : une liste vide laisserait croire que
      // le dossier existe et qu'il ne contient rien.
      await lister(collegueId, cookieManager).expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 et CA-4 — l'historique de consultation
  // -------------------------------------------------------------------------

  describe('CA-3 et CA-4 — l’historique de consultation', () => {
    it('consigne l’ouverture d’un document sensible, avec acteur et adresse', async () => {
      const document = (await deposer({ sensibilite: 'SENSIBLE' }).expect(201))
        .body as DocumentFiche;

      await emettreUnLien(document.id, cookieEmploye).expect(201);

      const consultations = (
        await request(app.getHttpServer())
          .get(url(`/documents/${document.id}/consultations`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as ConsultationDocument[];

      expect(consultations).toHaveLength(1);
      expect(consultations[0]?.acteurUserId).not.toBeNull();
      expect(consultations[0]?.adresseIp).not.toBeNull();
    });

    it('ne consigne pas l’ouverture d’un document ordinaire', async () => {
      // Tracer toutes les ouvertures noierait celles qui comptent.
      const document = (await deposer({ sensibilite: 'NORMAL' }).expect(201)).body as DocumentFiche;
      await emettreUnLien(document.id, cookieEmploye).expect(201);

      const consultations = (
        await request(app.getHttpServer())
          .get(url(`/documents/${document.id}/consultations`))
          .set('Cookie', cookieRh)
      ).body as ConsultationDocument[];

      expect(consultations).toHaveLength(0);
    });

    it('réserve l’historique aux RH', async () => {
      const document = (await deposer({ sensibilite: 'SENSIBLE' }).expect(201))
        .body as DocumentFiche;

      // L'employé voit son document, pas la liste de ceux qui l'ont ouvert.
      await request(app.getHttpServer())
        .get(url(`/documents/${document.id}/consultations`))
        .set('Cookie', cookieEmploye)
        .expect(403);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — l'identifiant manipulé
  // -------------------------------------------------------------------------

  describe('CA-5 — un identifiant manipulé répond 404 et laisse une trace', () => {
    it('refuse le document d’un collègue et consigne la tentative', async () => {
      const document = (await deposer({ employeId: collegueId }).expect(201)).body as DocumentFiche;
      await viderLeJournalDAudit(prisma);

      const refus = await emettreUnLien(document.id, cookieEmploye);

      // 404 : dire 403 apprendrait qu'un document existe sur le dossier d'un
      // collègue, ce qui est déjà une information.
      expect(refus.status).toBe(404);

      const journal = await journalDe('acces_refuse');
      expect(journal).toHaveLength(1);
      expect(journal[0]?.resourceId).toBe(document.id);
      expect(journal[0]?.actorUserId).not.toBeNull();
    });

    it('refuse un identifiant qui n’existe pas, de la même façon', async () => {
      await emettreUnLien('01930000-0000-7000-8000-00000000d00d', cookieCollegue).expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — le dossier d'un parti
  // -------------------------------------------------------------------------

  describe('CA-6 — les documents d’un parti restent accessibles aux RH', () => {
    it('les rend encore après le départ', async () => {
      await deposer({}).expect(201);
      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.update({
          where: { id: employeId },
          data: { status: 'LEFT', departureDate: new Date('2026-06-30T00:00:00.000Z') },
        }),
      );

      // Un départ ne supprime rien : la rétention est `HRP-099`.
      expect((await lister(employeId, cookieRh).expect(200)).body).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // Dépôt et suppression
  // -------------------------------------------------------------------------

  describe('dépôt et suppression', () => {
    it('refuse le dépôt à qui n’a pas le droit', async () => {
      await deposer({}, cookieEmploye).expect(403);
    });

    it('refuse un contenu qui n’est pas du type annoncé', async () => {
      // Le socle vérifie par les octets (`HRP-044`, CA-6) : la règle vaut
      // aussi quand le dépôt passe par le métier.
      const refus = await deposer({
        contenuBase64: Buffer.from('pas un pdf').toString('base64'),
      });

      expect(refus.status).toBe(422);
    });

    it('supprime la fiche et son contenu', async () => {
      const document = (await deposer({}).expect(201)).body as DocumentFiche;

      await request(app.getHttpServer())
        .delete(url(`/documents/${document.id}`))
        .set('Cookie', cookieRh)
        .expect(204);

      const restants = await runWithTenant(TENANT_A, () => prisma.db.employeeDocument.findMany({}));
      const fichiers = await runWithTenant(TENANT_A, () => prisma.db.file.findMany({}));
      expect(restants).toHaveLength(0);
      expect(fichiers).toHaveLength(0);
      expect(await journalDe('supprimer')).toHaveLength(1);
    });
  });
});
