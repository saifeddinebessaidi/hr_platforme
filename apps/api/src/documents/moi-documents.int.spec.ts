import { Test } from '@nestjs/testing';
import {
  ROLES,
  estExpire,
  grouperParCategorie,
  type DocumentFiche,
  type LienSigne,
} from '@hrp/shared';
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
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Mes documents — vue employé de `EMP-DOC-001` (HRP-073, `EXI-ESP-07`).
 *
 * `HRP-045` a éprouvé la matrice de visibilité **par le dossier**
 * (`/employes/:id/documents`). Ce qui manquait est la route que l'employé
 * emprunte réellement : `/moi/documents`, qui ne prend aucun identifiant et
 * résout le dossier depuis la session. Une règle vérifiée sur une route et
 * appliquée sur une autre n'est pas vérifiée.
 */
describe('Mes documents — EMP-DOC-001, côté employé', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const PDF = Buffer.from('%PDF-1.7\nun contrat').toString('base64');

  let cookieRh = '';
  let cookieEmploye = '';
  let cookieAdmin = '';
  let employeId = '';
  let collegueId = '';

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

  const miens = async (cookie = cookieEmploye): Promise<DocumentFiche[]> =>
    (
      await request(app.getHttpServer())
        .get(url('/moi/documents'))
        .set('Cookie', cookie)
        .expect(200)
    ).body as DocumentFiche[];

  const emettreUnLien = (documentId: string, cookie = cookieEmploye) =>
    request(app.getHttpServer())
      .post(url(`/documents/${documentId}/lien`))
      .set('Cookie', cookie);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    const rh = await compte('rh@a.tn');
    const employe = await compte('employe@a.tn');
    const collegue = await compte('collegue@a.tn');
    // Un compte sans dossier : l'administrateur purement technique.
    const admin = await compte('admin@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(employe, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(collegue, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(admin, ROLES.TENANT_ADMIN);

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
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });

      const dossier = async (matricule: string, userId: string) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Développeuse',
              departmentId: departement.id,
              siteId: site.id,
              status: 'ACTIVE' as never,
              hireDate: new Date('2026-03-01T00:00:00.000Z'),
              userId,
            },
            select: { id: true },
          })
        ).id;

      employeId = await dossier('E-001', employe);
      collegueId = await dossier('E-002', collegue);
    });

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieEmploye = await cookie(employe);
    cookieAdmin = await cookie(admin);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.documentAccessLog.deleteMany({});
      await prisma.db.employeeDocument.deleteMany({});
      await prisma.db.file.deleteMany({});
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 et CA-5
  // -------------------------------------------------------------------------

  it('liste mes documents avec leur catégorie et leur date de dépôt — CA-1', async () => {
    await deposer({ categorie: 'ATTESTATION', nomFichier: 'attestation.pdf' }).expect(201);
    await deposer({ categorie: 'CONTRAT' }).expect(201);

    const liste = await miens();
    expect(liste).toHaveLength(2);
    for (const document of liste) {
      expect(document.deposeLe).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }

    // L'ordre d'affichage vient du catalogue, pas de l'alphabet : la même
    // fonction que l'écran, appliquée aux données réellement rendues.
    expect(grouperParCategorie(liste).map((groupe) => groupe.categorie)).toEqual([
      'CONTRAT',
      'ATTESTATION',
    ]);
  });

  it('rend une liste vide plutôt qu’une erreur quand il n’y a rien — CA-5', async () => {
    expect(await miens()).toEqual([]);
  });

  it('rend une liste vide à un compte sans dossier', async () => {
    // Un administrateur purement technique n'a pas de documents : c'est une
    // donnée absente, pas une porte fermée.
    expect(await miens(cookieAdmin)).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // CA-2 — un document qui ne m'est pas destiné
  // -------------------------------------------------------------------------

  it('ne me montre pas un document déposé pour les RH sur mon dossier — CA-2', async () => {
    const document = (await deposer({ visibleParEmploye: false }).expect(201))
      .body as DocumentFiche;

    expect(await miens()).toEqual([]);
    // Et l'identifiant ne l'ouvre pas davantage : la liste n'est pas la
    // protection, la relation l'est.
    await emettreUnLien(document.id).expect(404);
  });

  it('refuse le document d’un collègue et consigne la tentative — CA-4', async () => {
    const document = (await deposer({ employeId: collegueId }).expect(201)).body as DocumentFiche;
    await viderLeJournalDAudit(prisma);

    await emettreUnLien(document.id).expect(404);

    // Les refus sensibles sont consignés **hors de la requête** (`HRP-042`) :
    // sans cette attente, l'assertion court contre une écriture non terminée
    // (`HRP-100`, `CA-7`).
    await flushAuditEvents();
    const journal = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { action: 'acces_refuse', resourceType: 'document_employe' },
      }),
    );
    expect(journal).toHaveLength(1);
    expect(journal[0]?.resourceId).toBe(document.id);
    expect(journal[0]?.actorUserId).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // CA-3 — le lien signé
  // -------------------------------------------------------------------------

  it('émet un lien de cinq minutes et ouvre le document — CA-3', async () => {
    const document = (await deposer({}).expect(201)).body as DocumentFiche;

    const avant = Date.now();
    const lien = (await emettreUnLien(document.id).expect(201)).body as LienSigne;

    const expiration = new Date(lien.expireLe).getTime();
    expect(expiration).toBeGreaterThanOrEqual(avant + 4 * 60 * 1000);
    expect(expiration).toBeLessThanOrEqual(avant + 6 * 60 * 1000);

    await request(app.getHttpServer()).get(url(lien.url)).set('Cookie', cookieEmploye).expect(200);
  });

  it('consigne la consultation d’un document sensible à l’émission du lien — CA-3', async () => {
    const document = (await deposer({ sensibilite: 'SENSIBLE' }).expect(201)).body as DocumentFiche;

    // À l'émission, pas au clic : un lien émis est un document ouvert
    // (`HRP-045`). Le téléchargement n'a même pas eu lieu.
    await emettreUnLien(document.id).expect(201);

    const acces = await runWithoutTenant('lecture de l’historique (test)', () =>
      prisma.db.documentAccessLog.findMany({ where: { documentId: document.id } }),
    );
    expect(acces).toHaveLength(1);
  });

  it('ne consigne rien pour un document ordinaire', async () => {
    // `HRP-045` : l'historique retient ce qui n'est pas ordinaire. Une ligne
    // par ouverture de contrat rendrait le registre illisible le jour où l'on
    // y cherche qui a lu quoi.
    const document = (await deposer({ sensibilite: 'NORMAL' }).expect(201)).body as DocumentFiche;
    await emettreUnLien(document.id).expect(201);

    const acces = await runWithoutTenant('lecture de l’historique (test)', () =>
      prisma.db.documentAccessLog.findMany({ where: { documentId: document.id } }),
    );
    expect(acces).toEqual([]);
  });

  it('refuse un lien dont la signature a été retouchée', async () => {
    const document = (await deposer({}).expect(201)).body as DocumentFiche;
    const lien = (await emettreUnLien(document.id).expect(201)).body as LienSigne;

    await request(app.getHttpServer())
      .get(url(`${lien.url.slice(0, -2)}ff`))
      .set('Cookie', cookieEmploye)
      .expect(404);
  });

  // -------------------------------------------------------------------------
  // CA-6 — l'expiration
  // -------------------------------------------------------------------------

  it('liste un document expiré en le signalant, sans le masquer — CA-6', async () => {
    await deposer({
      categorie: 'ATTESTATION',
      nomFichier: 'attestation.pdf',
      dateExpiration: '2020-01-01',
    }).expect(201);

    const liste = await miens();
    expect(liste).toHaveLength(1);
    expect(estExpire(liste[0] as DocumentFiche)).toBe(true);
    expect(liste[0]?.joursAvantExpiration).toBeLessThan(0);
  });
});
