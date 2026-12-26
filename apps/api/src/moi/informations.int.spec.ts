import { Test } from '@nestjs/testing';
import { PERMISSIONS, ROLES, SCOPES, type EmployeFiche, type MesInformations } from '@hrp/shared';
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
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Mes informations — `EMP-ESP-002` (HRP-070, `EXI-ESP-02`, `RG-EMP-04`,
 * `TST-002`).
 *
 * Le test central est `TST-002` : l'employé consulte son dossier et ne peut
 * rien y écrire, par aucune route.
 */
describe('Mes informations — EMP-ESP-002', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie = '';
  let cookieRh = '';
  let cookieAise = '';
  let compteSalarie = '';
  let dossierSalarie = '';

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

    const creer = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    compteSalarie = await creer('salarie@a.tn');
    const compteRh = await creer('rh@a.tn');
    const compteAise = await creer('aise@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteRh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(compteAise, ROLES.EMPLOYEE);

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
        data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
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
              jobTitle: 'Ingénieure',
              siteId: site.id,
              departmentId: departement.id,
              status: 'ACTIVE' as never,
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              userId,
            },
            select: { id: true },
          })
        ).id;

      dossierSalarie = await dossier('A-001', compteSalarie);
      const dossierAise = await dossier('A-002', compteAise);

      await prisma.db.employeeSalary.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierAise,
          amount: '4200.00',
          currency: 'TND',
          effectiveFrom: new Date('2020-01-01T00:00:00.000Z'),
        },
      });

      /*
       * `CA-7` — « si la politique de l'entreprise l'autorise ».
       *
       * Aucun rôle système ne porte `employes.salaire.consulter` (`HRP-018`,
       * moindre privilège) : la politique qui l'autorise est donc, par
       * construction, un **rôle personnalisé** (`HRP-098`). C'est lui qu'il
       * faut éprouver, et non une permission que personne ne détient.
       */
      const role = await prisma.db.role.create({
        data: {
          tenantId: TENANT_A,
          code: 'salaire-visible',
          label: 'Salarié voyant son salaire',
          isSystem: false,
          allowedScopes: [SCOPES.PROPRE],
          defaultScope: SCOPES.PROPRE,
        },
        select: { id: true },
      });
      await prisma.db.rolePermission.create({
        data: {
          tenantId: TENANT_A,
          roleId: role.id,
          permissionCode: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
        },
      });
      await attributions.assign({ userId: compteAise, roleId: role.id, scope: SCOPES.PROPRE });
    });

    cookieSalarie = await cookie(compteSalarie);
    cookieRh = await cookie(compteRh);
    cookieAise = await cookie(compteAise);
  });

  afterAll(async () => {
    await viderLeJournalDAudit(prisma);
    await resetDatabase(prisma);
    await app.close();
  });

  const lire = async (cookieAppelant = cookieSalarie): Promise<MesInformations<EmployeFiche>> =>
    (
      await request(app.getHttpServer())
        .get(url('/moi/informations'))
        .set('Cookie', cookieAppelant)
        .expect(200)
    ).body as MesInformations<EmployeFiche>;

  it('n’ouvre aucun champ à l’employé, coordonnées comprises', async () => {
    const { sections } = await lire();
    const champs = sections.flatMap((section) => section.champs);

    expect(champs.length).toBeGreaterThan(0);
    expect(champs.filter((champ) => champ.modifiable)).toEqual([]);
  });

  it('montre l’ensemble du dossier, coordonnées comprises — EXI-ESP-02', async () => {
    const { employe, rattachements } = await lire();

    // Les rattachements arrivent en **libellés** : un identifiant affiché à
    // son titulaire ne lui apprendrait rien.
    expect(rattachements).toEqual({
      departement: 'Produit',
      equipe: null,
      site: 'Tunis',
      grade: null,
      manager: null,
    });

    // Sur **son propre** dossier, l'employé lit ses coordonnées : c'est la
    // relation qui autorise, pas `employes.coordonnees.consulter`, qui règle
    // la lecture du dossier d'autrui (`HRP-040`).
    expect(employe.coordonneesLisibles).toBe(true);
    expect(employe.matricule).toBe('A-001');
    expect(employe.poste).toBe('Ingénieure');
  });

  // -------------------------------------------------------------------------
  // CA-2 — TST-002, le cœur du ticket
  // -------------------------------------------------------------------------

  it('refuse à l’employé toute écriture sur son dossier — CA-2, TST-002', async () => {
    const corps = { poste: 'Directeur général', telephone: '+216 20 123 456' };

    // Aucune route d'écriture dans Mon espace…
    await request(app.getHttpServer())
      .patch(url('/moi/informations'))
      .set('Cookie', cookieSalarie)
      .send(corps)
      .expect(404);

    // … et la route des RH lui est fermée, sur son propre dossier compris.
    await request(app.getHttpServer())
      .patch(url(`/employes/${dossierSalarie}`))
      .set('Cookie', cookieSalarie)
      .send(corps)
      .expect(403);

    const { employe } = await lire();
    expect(employe.poste).toBe('Ingénieure');
    expect(employe.telephone).toBeNull();
  });

  it('rend visible à l’employé ce que les RH corrigent', async () => {
    await request(app.getHttpServer())
      .patch(url(`/employes/${dossierSalarie}`))
      .set('Cookie', cookieRh)
      .send({ telephone: '+216 20 123 456' })
      .expect(200);

    expect((await lire()).employe.telephone).toBe('+216 20 123 456');
  });

  // -------------------------------------------------------------------------
  // CA-7 — le salaire
  // -------------------------------------------------------------------------

  it('ne fait jamais voyager le salaire avec la fiche — CA-7', async () => {
    const { employe } = await lire();
    expect(employe).not.toHaveProperty('salaire');

    const aise = await lire(cookieAise);
    // Même pour qui a le droit de le lire : il se demande, il ne s'obtient
    // pas par un appel écrit pour autre chose (`HRP-039`).
    expect(aise.employe).not.toHaveProperty('salaire');
  });

  it('refuse `/moi/salaire` à qui la politique ne l’autorise pas — CA-7', async () => {
    await request(app.getHttpServer())
      .get(url('/moi/salaire'))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  it('le rend à qui la politique l’autorise — CA-7', async () => {
    const reponse = await request(app.getHttpServer())
      .get(url('/moi/salaire'))
      .set('Cookie', cookieAise)
      .expect(200);

    expect((reponse.body as { salaire: { montant: string } | null }).salaire?.montant).toBe(
      '4200.00',
    );
  });
});
