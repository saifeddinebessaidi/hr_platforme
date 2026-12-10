import { Test } from '@nestjs/testing';
import { ROLES, type CalendrierEquipe, type MonCalendrier } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Mon calendrier — `CA-ESP-03`, `RG-CON-05`, `TST-004` (HRP-072).
 *
 * `TST-004` est vérifié **des deux côtés et sur la charge utile brute** : le
 * collègue ne reçoit pas le type, le manager le reçoit. C'est le seul test
 * qui compte ici — le reste décrit la composition du mois.
 */
describe('Mon calendrier — CA-ESP-03', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie = '';
  let cookieManager = '';
  let dossierSalarie = '';
  let dossierCollegue = '';

  /** Le mois du jeu d'essai : fixé, pour que le test ne dépende pas du jour. */
  const MOIS = '2027-06';

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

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

    const creer = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    const compteSalarie = await creer('salarie@a.tn');
    const compteManager = await creer('manager@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);

      const calendrier = await prisma.db.holidayCalendar.create({
        data: { tenantId: TENANT_A, code: 'TN', name: 'Tunisie', country: 'TN' },
        select: { id: true },
      });
      await prisma.db.holiday.create({
        data: {
          tenantId: TENANT_A,
          calendarId: calendrier.id,
          date: new Date(`${MOIS}-15T00:00:00.000Z`),
          label: 'Fête de la République',
        },
      });

      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Tunis',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
          holidayCalendarId: calendrier.id,
        },
        select: { id: true },
      });
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
        select: { id: true },
      });

      const dossier = async (matricule: string, userId?: string) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: site.id,
              departmentId: departement.id,
              status: 'ACTIVE' as never,
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(userId ? { userId } : {}),
            },
            select: { id: true },
          })
        ).id;

      const dossierManager = await dossier('A-000', compteManager);
      dossierSalarie = await dossier('A-001', compteSalarie);
      dossierCollegue = await dossier('A-002');
      const discret = await dossier('A-003');

      await prisma.db.employee.updateMany({
        where: { id: { in: [dossierSalarie, dossierCollegue, discret] } },
        data: { managerId: dossierManager },
      });

      const maladie = await prisma.db.leaveType.create({
        data: {
          tenantId: TENANT_A,
          code: 'MALADIE',
          name: 'Congé maladie',
          color: '#b71c1c',
          visibleToColleagues: true,
        },
        select: { id: true },
      });
      const confidentiel = await prisma.db.leaveType.create({
        data: {
          tenantId: TENANT_A,
          code: 'FAMILLE',
          name: 'Événement familial',
          color: '#6a1b9a',
          visibleToColleagues: false,
        },
        select: { id: true },
      });

      const demande = async (
        employeeId: string,
        leaveTypeId: string,
        debut: string,
        fin: string,
        statut: 'APPROVED' | 'PENDING',
      ) =>
        prisma.db.leaveRequest.create({
          data: {
            tenantId: TENANT_A,
            employeeId,
            leaveTypeId,
            startDate: new Date(`${debut}T00:00:00.000Z`),
            endDate: new Date(`${fin}T00:00:00.000Z`),
            halfDays: 4,
            status: statut as never,
            ...(statut === 'APPROVED'
              ? { decidedAt: new Date(), decidedByUserId: compteManager }
              : {}),
          },
        });

      // `CA-1` — un collègue en congé **maladie** validé.
      await demande(dossierCollegue, maladie.id, `${MOIS}-07`, `${MOIS}-09`, 'APPROVED');
      // `CA-4` — une demande d'un collègue encore en attente.
      await demande(dossierCollegue, maladie.id, `${MOIS}-20`, `${MOIS}-21`, 'PENDING');
      // Un type que l'entreprise ne montre pas aux collègues.
      await demande(discret, confidentiel.id, `${MOIS}-07`, `${MOIS}-08`, 'APPROVED');
      // `CA-3` — mes congés : un validé, un en attente.
      await demande(dossierSalarie, maladie.id, `${MOIS}-02`, `${MOIS}-03`, 'APPROVED');
      await demande(dossierSalarie, confidentiel.id, `${MOIS}-25`, `${MOIS}-26`, 'PENDING');
    });

    cookieSalarie = await cookie(compteSalarie);
    cookieManager = await cookie(compteManager);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  const mien = async (cookieAppelant = cookieSalarie) =>
    request(app.getHttpServer())
      .get(url(`/moi/calendrier?mois=${MOIS}`))
      .set('Cookie', cookieAppelant)
      .expect(200);

  // -------------------------------------------------------------------------
  // CA-1 et CA-2 — TST-004, des deux côtés
  // -------------------------------------------------------------------------

  it('ne livre aucun type au collègue — CA-1, TST-004, RG-CON-05', async () => {
    const reponse = await mien();
    const calendrier = reponse.body as MonCalendrier;

    const absence = calendrier.collegues.find((a) => a.employeId === dossierCollegue);
    expect(absence).toBeDefined();
    expect(absence?.nom).toBe('Témoin A-002');
    expect(Object.keys(absence ?? {}).sort()).toEqual(['debut', 'employeId', 'fin', 'nom']);

    // La charge utile **brute** : le type ne doit s'y trouver par aucun
    // chemin — ni dans les absences, ni dans la grille, ni ailleurs.
    const brut = JSON.stringify({ collegues: calendrier.collegues, jours: calendrier.jours });
    expect(brut).not.toContain('MALADIE');
    expect(brut).not.toContain('Congé maladie');
  });

  it('livre le type au manager sur son propre calendrier — CA-2, TST-004', async () => {
    const reponse = await request(app.getHttpServer())
      .get(url(`/conges/calendrier?mois=${MOIS}`))
      .set('Cookie', cookieManager)
      .expect(200);

    const equipe = reponse.body as CalendrierEquipe;
    const absence = equipe.absences.find((a) => a.employeId === dossierCollegue);

    expect(absence?.typeLibelle).toBe('Congé maladie');
  });

  it('ferme le calendrier du manager au salarié — EXI-CON-05', async () => {
    await request(app.getHttpServer())
      .get(url(`/conges/calendrier?mois=${MOIS}`))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  // -------------------------------------------------------------------------
  // CA-3, CA-4, CA-5
  // -------------------------------------------------------------------------

  it('rend mes congés avec leur type et leur statut — CA-3', async () => {
    const calendrier = (await mien()).body as MonCalendrier;

    expect(calendrier.miennes).toHaveLength(2);
    expect(calendrier.miennes.map((a) => a.statut).sort()).toEqual(['EN_ATTENTE', 'VALIDEE']);
    expect(calendrier.miennes.map((a) => a.typeCode).sort()).toEqual(['FAMILLE', 'MALADIE']);
  });

  it('écarte la demande non validée d’un collègue — CA-4', async () => {
    const calendrier = (await mien()).body as MonCalendrier;

    const jour20 = calendrier.jours.find((j) => j.date === `${MOIS}-20`);
    expect(jour20?.collegues).toEqual([]);
  });

  it('écarte un type que l’entreprise ne montre pas aux collègues — RG-CON-05', async () => {
    const calendrier = (await mien()).body as MonCalendrier;

    // Fermé, il n'entre pas « sous forme abrégée » : la ligne n'existe pas.
    const jour7 = calendrier.jours.find((j) => j.date === `${MOIS}-07`);
    expect(jour7?.collegues).toEqual([dossierCollegue]);
  });

  it('distingue les jours fériés des absences — CA-5', async () => {
    const calendrier = (await mien()).body as MonCalendrier;

    expect(calendrier.joursFeries).toEqual([
      { date: `${MOIS}-15`, libelle: 'Fête de la République' },
    ]);
    const quinze = calendrier.jours.find((j) => j.date === `${MOIS}-15`);
    expect(quinze?.ferie).toBe('Fête de la République');
    expect(quinze?.collegues).toEqual([]);
  });

  it('rend le mois entier, jour par jour — CA-6', async () => {
    const calendrier = (await mien()).body as MonCalendrier;

    expect(calendrier.mois).toBe(MOIS);
    expect(calendrier.jours).toHaveLength(30);
  });

  // -------------------------------------------------------------------------
  // CA-7 — le périmètre ne se demande pas
  // -------------------------------------------------------------------------

  it('refuse un identifiant d’employé — CA-7, RG-SEC-02', async () => {
    await request(app.getHttpServer())
      .get(url(`/moi/calendrier?employeId=${dossierCollegue}`))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  it('refuse un autre sélecteur de population plutôt que de l’ignorer', async () => {
    await request(app.getHttpServer())
      .get(url('/moi/calendrier?departementId=11111111-1111-4111-8111-111111111111'))
      .set('Cookie', cookieSalarie)
      .expect(422);
  });
});
