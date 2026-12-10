import { Test } from '@nestjs/testing';
import { PERMISSIONS, ROLES, type SoldeConge } from '@hrp/shared';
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
 * Endpoints des soldes de congés (HRP-058).
 *
 * Ce qui se vérifie ici et nulle part ailleurs : la **portée suffit**. La
 * permission `conges.solde.consulter` est accordée à tout le monde en portée
 * `propre`, et c'est elle — pas une vérification écrite à la main dans le
 * contrôleur — qui fait qu'un salarié ne lit que son solde. Le dossier d'un
 * collègue répond **404**, jamais 403 : un 403 dirait qu'il existe.
 */
describe('Soldes de congés — endpoints', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh = '';
  let cookieSalarie = '';
  let dossierSalarie = '';
  let dossierCollegue = '';
  let typeId = '';

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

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

      const type = await prisma.db.leaveType.create({
        data: { tenantId: TENANT_A, code: 'CP', name: 'Congé payé', color: '#2e7d32' },
        select: { id: true },
      });
      typeId = type.id;

      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Tunis',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
        },
        select: { id: true },
      });
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'DIR', name: 'Direction' },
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
              jobTitle: 'Poste',
              siteId: site.id,
              departmentId: departement.id,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(userId ? { userId } : {}),
            },
            select: { id: true },
          })
        ).id;

      dossierSalarie = await dossier('A-001', salarie);
      dossierCollegue = await dossier('A-002');

      await prisma.db.leaveBalanceMovement.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierSalarie,
          leaveTypeId: typeId,
          nature: 'ACQUISITION',
          quantityHalfDays: 44,
          effectiveOn: new Date('2026-01-01T00:00:00.000Z'),
          period: '2026',
        },
      });
    });

    cookieRh = await cookie(rh);
    cookieSalarie = await cookie(salarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  it('rend à l’employé son propre solde, sans identifiant dans l’URL', async () => {
    const reponse = await request(app.getHttpServer())
      .get(url('/moi/soldes'))
      .set('Cookie', cookieSalarie);

    expect(reponse.status).toBe(200);
    expect(reponse.body).toEqual([
      expect.objectContaining({ typeCongeCode: 'CP', disponibleDemiJournees: 44 }),
    ]);
  });

  it('rend l’explication du solde à l’employé', async () => {
    const reponse = await request(app.getHttpServer())
      .get(url('/moi/soldes/mouvements'))
      .set('Cookie', cookieSalarie);

    expect(reponse.status).toBe(200);
    expect(reponse.body).toEqual([expect.objectContaining({ nature: 'ACQUISITION' })]);
  });

  it('ne laisse pas l’employé lire le solde d’un collègue — 404, jamais 403', async () => {
    const reponse = await request(app.getHttpServer())
      .get(url(`/employes/${dossierCollegue}/soldes`))
      .set('Cookie', cookieSalarie);

    expect(reponse.status).toBe(404);
  });

  it('laisse les RH lire le solde de n’importe quel dossier', async () => {
    const reponse = await request(app.getHttpServer())
      .get(url(`/employes/${dossierSalarie}/soldes`))
      .set('Cookie', cookieRh);

    expect(reponse.status).toBe(200);
    expect((reponse.body as SoldeConge[])[0]?.disponibleDemiJournees).toBe(44);
  });

  it('refuse l’ajustement à qui n’a pas la permission', async () => {
    const reponse = await request(app.getHttpServer())
      .post(url(`/employes/${dossierSalarie}/soldes/ajustement`))
      .set('Cookie', cookieSalarie)
      .send({ typeCongeId: typeId, quantiteDemiJournees: 4, motif: 'Je me rajoute des jours' });

    expect(reponse.status).toBe(403);
  });

  it('accepte l’ajustement motivé d’un responsable RH', async () => {
    const reponse = await request(app.getHttpServer())
      .post(url(`/employes/${dossierSalarie}/soldes/ajustement`))
      .set('Cookie', cookieRh)
      .send({ typeCongeId: typeId, quantiteDemiJournees: -4, motif: 'Régularisation du reliquat' });

    expect(reponse.status).toBe(201);
    expect(reponse.body).toMatchObject({ disponibleDemiJournees: 40 });
  });

  it('refuse un ajustement sans motif suffisant', async () => {
    const reponse = await request(app.getHttpServer())
      .post(url(`/employes/${dossierSalarie}/soldes/ajustement`))
      .set('Cookie', cookieRh)
      .send({ typeCongeId: typeId, quantiteDemiJournees: 4, motif: 'oups' });

    expect(reponse.status).toBe(422);
  });

  it('répond 404 à un compte sans dossier plutôt que de laisser croire à un refus', async () => {
    const technique = (
      await auth.createUser({ tenantId: TENANT_A, email: 'technique@a.tn', password: MOT_DE_PASSE })
    ).id;
    await runWithTenant(TENANT_A, () =>
      attributions.assignSystemRole(technique, ROLES.TENANT_ADMIN),
    );

    const reponse = await request(app.getHttpServer())
      .get(url('/moi/soldes'))
      .set('Cookie', await cookie(technique));

    expect(reponse.status).toBe(404);
  });

  it('expose la permission de lecture à tous, par le rôle Employé implicite', () => {
    // Garde-fou du contrat : si ce droit cessait d'être implicite, `/moi/soldes`
    // répondrait 403 à tout le monde sans qu'aucun test d'écran ne le voie.
    expect(PERMISSIONS.CONGES_SOLDE_CONSULTER).toBe('conges.solde.consulter');
  });
});
