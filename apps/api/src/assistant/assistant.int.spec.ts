import { Test } from '@nestjs/testing';
import { ROLES, type EtatAssistant } from '@hrp/shared';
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
import {
  TENANT_A,
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Assistant de mise en route (HRP-048).
 *
 * Ce qui s'éprouve ici est la **déduction** : l'avancement suit les données de
 * l'entreprise, et une étape se referme toute seule quand son effet existe —
 * comme elle se rouvre quand il disparaît.
 */
describe('Assistant de mise en route', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieProprietaire: string;
  let cookieSalarie: string;

  const etat = (cookie = cookieProprietaire) =>
    request(app.getHttpServer()).get(url('/assistant')).set('Cookie', cookie);

  const declarer = (etape: string, statut: string, cookie = cookieProprietaire) =>
    request(app.getHttpServer())
      .put(url(`/assistant/etapes/${etape}`))
      .set('Cookie', cookie)
      .send({ statut });

  const creerSite = () =>
    runWithTenant(TENANT_A, () =>
      prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Tunis',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
        },
        select: { id: true },
      }),
    );

  const creerDepartement = () =>
    runWithTenant(TENANT_A, () =>
      prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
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
      await prisma.db.tenantSetupStep.deleteMany({});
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
    const proprietaire = await compte('owner@a.tn');
    const salarie = await compte('salarie@a.tn');

    await runWithTenant(TENANT_A, () => attributions.assignSystemRole(proprietaire, ROLES.OWNER));

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieProprietaire = await cookie(proprietaire);
    cookieSalarie = await cookie(salarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-2 — la reprise
  // -------------------------------------------------------------------------

  describe('CA-2 — l’assistant reprend où il en est', () => {
    it('ouvre sur la première étape d’une entreprise neuve', async () => {
      const reponse = await etat().expect(200);
      const assistant = reponse.body as EtatAssistant;

      expect(assistant.reprendreA).toBe('profil');
      expect(assistant.acheve).toBe(false);
      expect(assistant.terminees).toBe(0);
    });

    it('avance quand une étape est déclarée', async () => {
      const apres = (await declarer('profil', 'TERMINEE').expect(200)).body as EtatAssistant;

      expect(apres.terminees).toBe(1);
      expect(apres.reprendreA).toBe('structure');
    });

    it('saute une étape passée sans la compter comme faite', async () => {
      const apres = (await declarer('structure', 'PASSEE').expect(200)).body as EtatAssistant;

      expect(apres.terminees).toBe(0);
      expect(apres.reprendreA).toBe('profil');
    });
  });

  // -------------------------------------------------------------------------
  // La déduction
  // -------------------------------------------------------------------------

  describe('l’avancement suit les données, pas un drapeau', () => {
    it('ne clôt la structure qu’avec un site **et** un département', async () => {
      await creerSite();
      const partiel = (await etat()).body as EtatAssistant;
      // Un site sans département ne permet pas de créer un dossier.
      expect(partiel.etapes[1]?.statut).toBe('A_FAIRE');

      await creerDepartement();
      const complet = (await etat()).body as EtatAssistant;
      expect(complet.etapes[1]?.statut).toBe('TERMINEE');
    });

    it('refuse de clore une étape déduite sur simple déclaration', async () => {
      await declarer('structure', 'TERMINEE').expect(200);

      // La déclaration est enregistrée, mais elle ne ment pas sur les faits.
      expect(((await etat()).body as EtatAssistant).etapes[1]?.statut).toBe('A_FAIRE');
    });

    it('rouvre l’étape quand son effet disparaît', async () => {
      await creerSite();
      await creerDepartement();
      expect(((await etat()).body as EtatAssistant).etapes[1]?.statut).toBe('TERMINEE');

      await runWithoutTenant('test', () => prisma.db.department.deleteMany({}));

      // Un drapeau stocké aurait laissé l'entreprise se croire prête.
      expect(((await etat()).body as EtatAssistant).etapes[1]?.statut).toBe('A_FAIRE');
    });

    it('clôt l’import dès le premier employé', async () => {
      const site = await creerSite();
      const departement = await creerDepartement();
      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.create({
          data: {
            tenantId: TENANT_A,
            employeeNumber: 'E-001',
            firstName: 'Amina',
            lastName: 'Ben Salah',
            workEmail: 'amina@a.tn',
            jobTitle: 'Développeuse',
            departmentId: departement.id,
            siteId: site.id,
            status: 'ACTIVE',
            hireDate: new Date('2026-03-01T00:00:00.000Z'),
          },
        }),
      );

      expect(((await etat()).body as EtatAssistant).etapes[2]?.statut).toBe('TERMINEE');
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 et CA-5 — l'achèvement
  // -------------------------------------------------------------------------

  describe('CA-4 et CA-5 — l’achèvement', () => {
    it('s’achève quand les étapes livrées sont faites ou passées', async () => {
      await creerSite();
      await creerDepartement();
      await declarer('profil', 'TERMINEE').expect(200);
      await declarer('import', 'PASSEE').expect(200);
      await declarer('conges', 'PASSEE').expect(200);
      const apres = (await declarer('evaluation', 'PASSEE').expect(200)).body as EtatAssistant;

      expect(apres.acheve).toBe(true);
      // `CA-5` — la carte de reprise s'efface alors, et pas avant.
      expect(apres.reprendreA).toBeNull();
    });

    it('consigne l’achèvement une fois, à part des étapes', async () => {
      await creerSite();
      await creerDepartement();
      await declarer('profil', 'TERMINEE').expect(200);
      await declarer('import', 'PASSEE').expect(200);
      await declarer('conges', 'PASSEE').expect(200);
      await declarer('evaluation', 'PASSEE').expect(200);

      const journal = await runWithoutTenant('lecture du journal (test)', () =>
        prisma.db.journalAudit.findMany({
          where: { resourceType: 'assistant_mise_en_route' },
          orderBy: { occurredAt: 'asc' },
        }),
      );

      expect(journal.filter((ligne) => ligne.action === 'terminer')).toHaveLength(1);
      expect(journal.filter((ligne) => ligne.action === 'modifier')).toHaveLength(4);
    });
  });

  // -------------------------------------------------------------------------
  // Permissions
  // -------------------------------------------------------------------------

  it('le réserve au Propriétaire et à l’Administrateur', async () => {
    // Mettre une entreprise en route, c'est décider de sa structure : pas une
    // tâche qu'on délègue à qui peut lire un annuaire.
    await etat(cookieSalarie).expect(403);
    await declarer('profil', 'TERMINEE', cookieSalarie).expect(403);
  });

  it('refuse une étape qui n’existe pas', async () => {
    await declarer('inconnue', 'TERMINEE').expect(422);
  });
});
