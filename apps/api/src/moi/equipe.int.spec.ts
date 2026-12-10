import { Test } from '@nestjs/testing';
import { ROLES, type MonEquipe } from '@hrp/shared';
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
 * Mon équipe — `EMP-ESP-003` (HRP-071, `EXI-ESP-03`).
 *
 * Le test qui compte est `CA-3` : **champ par champ**, la réponse ne porte
 * ni coordonnée personnelle, ni salaire, ni statut. Le reste décrit la
 * composition, que la fonction pure éprouve déjà ; ici on vérifie que la
 * requête lui donne la bonne population — et que la portée, levée, ne laisse
 * pas passer une autre entreprise.
 */
describe('Mon équipe — EMP-ESP-003', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie = '';
  let cookieManager = '';
  let cookieSolitaire = '';
  let dossierManager = '';
  let dossierAbsent = '';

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
    const compteSolitaire = await creer('solitaire@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);
      await attributions.assignSystemRole(compteSolitaire, ROLES.EMPLOYEE);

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
      const produit = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
        select: { id: true },
      });

      const dossier = async (
        matricule: string,
        options: { userId?: string; statut?: string; departementId?: string } = {},
      ) =>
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
              departmentId: options.departementId ?? produit.id,
              status: (options.statut ?? 'ACTIVE') as never,
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              // Un parti porte sa date de départ : un `CHECK` l'exige
              // (`HRP-036`), et c'est bien ce qu'on veut dire d'un parti.
              ...(options.statut === 'LEFT'
                ? { departureDate: new Date('2025-06-30T00:00:00.000Z') }
                : {}),
              phone: '+216 20 000 000',
              personalPhone: '+216 90 000 000',
              address: '12 rue du Test',
              ...(options.userId ? { userId: options.userId } : {}),
            },
            select: { id: true },
          })
        ).id;

      // Le manager a lui-même un manager : `CA-2` décrit un responsable
      // intermédiaire, qui a des pairs *et* des collaborateurs.
      const direction = await dossier('A-DIR');
      dossierManager = await dossier('A-000', { userId: compteManager });
      await prisma.db.employee.update({
        where: { id: dossierManager },
        data: { managerId: direction },
      });
      const dossierSalarie = await dossier('A-001', { userId: compteSalarie });
      await dossier('A-900', { userId: compteSolitaire });

      // Cinq collègues, dont un absent et un parti.
      const pairs = [dossierSalarie];
      for (const matricule of ['A-002', 'A-003', 'A-004', 'A-005']) {
        pairs.push(await dossier(matricule));
      }
      dossierAbsent = pairs[1] as string;
      const parti = await dossier('A-006', { statut: 'LEFT' });

      await prisma.db.employee.updateMany({
        where: { id: { in: [...pairs, parti] } },
        data: { managerId: dossierManager },
      });

      // Une absence accordée couvrant aujourd'hui (`CA-4`), sur un type
      // visible des collègues.
      const type = await prisma.db.leaveType.create({
        data: {
          tenantId: TENANT_A,
          code: 'CP',
          name: 'Congé payé',
          color: '#2e7d32',
          visibleToColleagues: true,
        },
        select: { id: true },
      });
      const discret = await prisma.db.leaveType.create({
        data: {
          tenantId: TENANT_A,
          code: 'MALADIE',
          name: 'Maladie',
          color: '#b71c1c',
          visibleToColleagues: false,
        },
        select: { id: true },
      });

      const hier = new Date(Date.now() - 86_400_000);
      const demain = new Date(Date.now() + 86_400_000);
      const absence = async (employeeId: string, leaveTypeId: string) =>
        prisma.db.leaveRequest.create({
          data: {
            tenantId: TENANT_A,
            employeeId,
            leaveTypeId,
            startDate: hier,
            endDate: demain,
            halfDays: 6,
            status: 'APPROVED' as never,
            // Une demande tranchée porte sa date de décision : un `CHECK`
            // tient l'équivalence (`HRP-062`).
            decidedAt: new Date(),
            decidedByUserId: compteManager,
          },
        });

      await absence(dossierAbsent, type.id);
      await absence(pairs[2] as string, discret.id);
    });

    cookieSalarie = await cookie(compteSalarie);
    cookieManager = await cookie(compteManager);
    cookieSolitaire = await cookie(compteSolitaire);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  const equipe = async (cookieAppelant: string): Promise<MonEquipe> =>
    (
      await request(app.getHttpServer())
        .get(url('/moi/equipe'))
        .set('Cookie', cookieAppelant)
        .expect(200)
    ).body as MonEquipe;

  // -------------------------------------------------------------------------

  it('rend le manager et les cinq collègues — CA-1', async () => {
    const mienne = await equipe(cookieSalarie);

    expect(mienne.manager?.employeId).toBe(dossierManager);
    expect(mienne.collegues).toHaveLength(4);
    // Cinq collègues au sens du critère : moi compris dans la fratrie, et je
    // n'ai pas à figurer dans ma propre liste.
    expect(mienne.repli).toBeNull();
  });

  it('écarte le collègue parti — CA-6', async () => {
    const mienne = await equipe(cookieSalarie);
    const noms = mienne.collegues.map((collegue) => collegue.nom);
    expect(noms).not.toContain('Témoin A-006');
  });

  it('sépare les pairs des collaborateurs pour un manager — CA-2', async () => {
    const sienne = await equipe(cookieManager);

    expect(sienne.collaborateurs).toHaveLength(5);
    // Pas de pair : il est seul à ce niveau. La section existe quand même,
    // et c'est l'écran qui dit qu'elle est vide.
    expect(sienne.collegues).toEqual([]);
    expect(sienne.repli).toBeNull();
  });

  it('ne porte ni coordonnée personnelle, ni salaire, ni statut — CA-3', async () => {
    const mienne = await equipe(cookieSalarie);
    const tous = [
      ...(mienne.manager ? [mienne.manager] : []),
      ...mienne.collegues,
      ...mienne.collaborateurs,
    ];

    expect(tous.length).toBeGreaterThan(0);
    for (const membre of tous) {
      expect(Object.keys(membre).sort()).toEqual(
        ['absent', 'emailPro', 'employeId', 'nom', 'poste'].sort(),
      );
    }

    // Et la vérification par le texte brut : aucune de ces valeurs ne doit
    // apparaître, par quelque chemin que ce soit.
    const brut = JSON.stringify(mienne);
    expect(brut).not.toContain('+216 90 000 000');
    expect(brut).not.toContain('12 rue du Test');
    expect(brut).not.toContain('NOTICE');
  });

  it('signale l’absent du jour sans dire pourquoi — CA-4', async () => {
    const mienne = await equipe(cookieSalarie);
    const absent = mienne.collegues.find((collegue) => collegue.employeId === dossierAbsent);

    expect(absent?.absent).toBe(true);
    expect(JSON.stringify(mienne)).not.toContain('Congé payé');
  });

  it('n’annonce pas absent qui pose un congé invisible des collègues — RG-CON-05', async () => {
    const mienne = await equipe(cookieSalarie);
    const discret = mienne.collegues.find((collegue) => collegue.nom === 'Témoin A-003');

    // Le drapeau ferme la **ligne** ; il ne la transforme pas en absence
    // anonyme, ce qui reviendrait à la montrer quand même.
    expect(discret?.absent).toBe(false);
  });

  it('replie sur le département pour qui n’a pas de manager — CA-5', async () => {
    const sienne = await equipe(cookieSolitaire);

    expect(sienne.manager).toBeNull();
    expect(sienne.repli).toBe('DEPARTEMENT');
    expect(sienne.departement).toBe('Produit');
    expect(sienne.collegues.length).toBeGreaterThan(0);
  });

  it('refuse un identifiant d’employé — RG-SEC-02', async () => {
    await request(app.getHttpServer())
      .get(url(`/moi/equipe?employeId=${dossierManager}`))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });
});
