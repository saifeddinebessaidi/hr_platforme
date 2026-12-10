import { Test } from '@nestjs/testing';
import { ROLES, type Decompte } from '@hrp/shared';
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
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Décompte d'une absence — endpoints (HRP-059, `RG-CON-03`).
 *
 * Ce qui se vérifie ici et nulle part ailleurs, c'est l'**assemblage** : la
 * fonction pure est éprouvée exhaustivement dans `@hrp/shared`, et ce
 * fichier répond à la seule question qu'elle ne peut pas poser — le service
 * va-t-il chercher le bon calendrier, pour le bon site, du bon dossier ?
 * `CA-3` est précisément ce test : deux employés de deux sites, la même
 * période, deux décomptes.
 */
describe('Décompte des congés — endpoints', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh = '';
  let cookieSalarie = '';
  let dossierTunis = '';
  let dossierParis = '';
  let dossierCollegue = '';
  let typeOuvre = '';
  let typeCalendaire = '';

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  /** Semaine du lundi 5 au vendredi 9 janvier 2026. */
  const SEMAINE = { debut: '2026-01-05', fin: '2026-01-09' };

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
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.leaveBalanceMovement.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.holiday.deleteMany({});
      await prisma.db.holidayCalendar.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    const creer = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    const rh = await creer('rh@a.tn');
    const salarie = await creer('salarie@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(salarie, ROLES.EMPLOYEE);

      typeOuvre = (
        await prisma.db.leaveType.create({
          data: { tenantId: TENANT_A, code: 'CP', name: 'Congé payé', color: '#2e7d32' },
          select: { id: true },
        })
      ).id;

      typeCalendaire = (
        await prisma.db.leaveType.create({
          data: {
            tenantId: TENANT_A,
            code: 'SABBATIQUE',
            name: 'Congé sabbatique',
            color: '#6d4c41',
            countingMode: 'CALENDAIRE',
          },
          select: { id: true },
        })
      ).id;

      /** Un calendrier qui chôme le mercredi 7 janvier ; l'autre non. */
      const calendrier = async (code: string, feries: readonly string[]) => {
        const cree = await prisma.db.holidayCalendar.create({
          data: { tenantId: TENANT_A, code, name: code, country: 'TN' },
          select: { id: true },
        });
        for (const date of feries) {
          await prisma.db.holiday.create({
            data: {
              tenantId: TENANT_A,
              calendarId: cree.id,
              date: new Date(`${date}T00:00:00.000Z`),
              label: `Férié ${code}`,
            },
          });
        }
        return cree.id;
      };

      const calendrierTunis = await calendrier('TN-NATIONAL', ['2026-01-07']);
      const calendrierParis = await calendrier('FR-NATIONAL', []);

      const site = async (code: string, calendrierId: string | null) =>
        (
          await prisma.db.site.create({
            data: {
              tenantId: TENANT_A,
              code,
              name: code,
              country: 'TN',
              city: code,
              timeZone: 'Africa/Tunis',
              holidayCalendarId: calendrierId,
            },
            select: { id: true },
          })
        ).id;

      const siteTunis = await site('TUNIS', calendrierTunis);
      const siteParis = await site('PARIS', calendrierParis);
      const siteSansCalendrier = await site('TOZEUR', null);

      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'DIR', name: 'Direction' },
        select: { id: true },
      });

      const dossier = async (
        matricule: string,
        siteId: string,
        options: { userId?: string; rythme?: number[] } = {},
      ) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Poste',
              siteId,
              departmentId: departement.id,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(options.userId ? { userId: options.userId } : {}),
              ...(options.rythme ? { workPattern: options.rythme } : {}),
            },
            select: { id: true },
          })
        ).id;

      dossierTunis = await dossier('A-001', siteTunis, { userId: salarie });
      dossierParis = await dossier('A-002', siteParis);
      // Mercredi chômé (`CA-5`), sur un site sans calendrier de jours fériés.
      dossierCollegue = await dossier('A-003', siteSansCalendrier, {
        rythme: [2, 2, 0, 2, 2, 0, 0],
      });
    });

    cookieRh = await cookie(rh);
    cookieSalarie = await cookie(salarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  const decompter = (chemin: string, cookie: string, query: Record<string, string>): request.Test =>
    request(app.getHttpServer()).get(url(chemin)).set('Cookie', cookie).query(query);

  // -------------------------------------------------------------------------
  // CA-3 — deux sites, deux calendriers
  // -------------------------------------------------------------------------

  it('rend deux décomptes différents pour deux sites aux calendriers différents', async () => {
    const tunis = await decompter(`/employes/${dossierTunis}/decompte`, cookieRh, {
      typeCongeId: typeOuvre,
      ...SEMAINE,
    }).expect(200);

    const paris = await decompter(`/employes/${dossierParis}/decompte`, cookieRh, {
      typeCongeId: typeOuvre,
      ...SEMAINE,
    }).expect(200);

    const corpsTunis = tunis.body as Decompte;
    const corpsParis = paris.body as Decompte;

    expect(corpsTunis.demiJournees).toBe(8);
    expect(corpsParis.demiJournees).toBe(10);

    const mercredi = corpsTunis.jours.find((jour) => jour.date === '2026-01-07');
    expect(mercredi).toMatchObject({ demiJournees: 0, motif: 'FERIE', ferie: 'Férié TN-NATIONAL' });
  });

  it('décompte sans jours fériés pour un site qui n’a pas encore de calendrier', async () => {
    // Un site sans calendrier n'est pas une erreur : l'entreprise n'a pas
    // encore paramétré ses jours fériés, et bloquer la demande en attendant
    // reviendrait à rendre l'assistant de mise en route obligatoire.
    const reponse = await decompter(`/employes/${dossierCollegue}/decompte`, cookieRh, {
      typeCongeId: typeOuvre,
      ...SEMAINE,
    }).expect(200);

    // `CA-5` — le mercredi chômé du rythme, lui, s'applique.
    expect((reponse.body as Decompte).demiJournees).toBe(8);
  });

  it('applique le mode calendaire sans consulter le calendrier du site', async () => {
    const reponse = await decompter(`/employes/${dossierTunis}/decompte`, cookieRh, {
      typeCongeId: typeCalendaire,
      debut: '2026-01-05',
      fin: '2026-01-11',
    }).expect(200);

    expect((reponse.body as Decompte).demiJournees).toBe(14);
  });

  it('impute chaque portion sur son exercice', async () => {
    const reponse = await decompter(`/employes/${dossierParis}/decompte`, cookieRh, {
      typeCongeId: typeOuvre,
      debut: '2026-12-28',
      fin: '2027-01-01',
    }).expect(200);

    expect((reponse.body as Decompte).parExercice).toEqual([
      { annee: 2026, demiJournees: 8 },
      { annee: 2027, demiJournees: 2 },
    ]);
  });

  // -------------------------------------------------------------------------
  // Autorisation
  // -------------------------------------------------------------------------

  it('rend son propre décompte à l’employé, sans identifiant dans l’URL', async () => {
    const reponse = await decompter('/moi/decompte', cookieSalarie, {
      typeCongeId: typeOuvre,
      ...SEMAINE,
    }).expect(200);

    expect((reponse.body as Decompte).demiJournees).toBe(8);
  });

  it('refuse 404 le dossier d’un collègue à un salarié, jamais 403', async () => {
    // La portée suffit (`HRP-058`) : `conges.demande.consulter` est `propre`
    // pour le rôle Employé, et un dossier hors portée n'existe pas.
    await decompter(`/employes/${dossierParis}/decompte`, cookieSalarie, {
      typeCongeId: typeOuvre,
      ...SEMAINE,
    }).expect(404);
  });

  it('refuse 404 un type de congé inconnu', async () => {
    await decompter(`/employes/${dossierTunis}/decompte`, cookieRh, {
      typeCongeId: '01930000-0000-7000-8000-00000000dead',
      ...SEMAINE,
    }).expect(404);
  });

  it('refuse 422 une fin antérieure au début', async () => {
    await decompter(`/employes/${dossierTunis}/decompte`, cookieRh, {
      typeCongeId: typeOuvre,
      debut: '2026-01-09',
      fin: '2026-01-05',
    }).expect(422);
  });

  it('refuse 422 une absence plus longue que la borne', async () => {
    await decompter(`/employes/${dossierTunis}/decompte`, cookieRh, {
      typeCongeId: typeOuvre,
      debut: '2026-01-01',
      fin: '2028-01-01',
    }).expect(422);
  });

  it('refuse 401 sans session', async () => {
    await request(app.getHttpServer())
      .get(url('/moi/decompte'))
      .query({ typeCongeId: typeOuvre, ...SEMAINE })
      .expect(401);
  });
});
