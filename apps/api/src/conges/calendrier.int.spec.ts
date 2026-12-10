import { Test } from '@nestjs/testing';
import {
  ROLES,
  SEUIL_TENSION_POURCENT,
  type CalendrierEquipe,
  type CalendrierPresences,
  type DemandeEnAttente,
} from '@hrp/shared';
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
 * Tableau de bord des congés — `LEA-DSH-001` (HRP-065).
 *
 * Cinq choses s'y vérifient :
 *
 *  • la file est triée **par ancienneté** et signale les retards (`CA-1`) ;
 *  • le manager voit le **type** de chaque absence de son équipe (`CA-2`,
 *    `EXI-CON-05`) — ce que le calendrier des collègues ne montrera jamais ;
 *  • les RH voient leur périmètre et le resserrent par département (`CA-3`) ;
 *  • les jours tendus et les chevauchements sont signalés (`CA-4`) ;
 *  • un département hors du périmètre répond **404**, pas un calendrier vide
 *    (`CA-5`), et un salarié n'atteint pas l'écran du tout.
 */
describe('Tableau de bord des congés — LEA-DSH-001', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  /** Juin 2027 : un mois entier, loin devant, aux dates stables. */
  const MOIS = '2027-06';

  let cookieManager = '';
  let cookieRh = '';
  let cookieSalarie = '';
  let cookieAdmin = '';
  let compteManager = '';
  let compteSalarie = '';
  let dossierManager = '';
  let dossierA = '';
  let dossierB = '';
  let dossierAutreEquipe = '';
  let typeCp = '';
  let typeMaladie = '';
  let departementProduit = '';
  let departementVente = '';
  let siteTunis = '';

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
      await prisma.db.leaveRequest.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.holiday.deleteMany({});
      await prisma.db.site.updateMany({ where: {}, data: { holidayCalendarId: null } });
      await prisma.db.holidayCalendar.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    const creer = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    compteManager = await creer('manager@a.tn');
    compteSalarie = await creer('salarie@a.tn');
    const compteRh = await creer('rh@a.tn');
    const compteAdmin = await creer('admin@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteRh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(compteAdmin, ROLES.TENANT_ADMIN);

      const type = async (code: string, nom: string, couleur: string) =>
        (
          await prisma.db.leaveType.create({
            data: { tenantId: TENANT_A, code, name: nom, color: couleur },
            select: { id: true },
          })
        ).id;

      typeCp = await type('CP', 'Congé payé', '#2e7d32');
      typeMaladie = await type('MAL', 'Congé maladie', '#c62828');

      const calendrier = await prisma.db.holidayCalendar.create({
        data: { tenantId: TENANT_A, code: 'TN', name: 'Tunisie', country: 'TN' },
        select: { id: true },
      });
      await prisma.db.holiday.create({
        data: {
          tenantId: TENANT_A,
          calendarId: calendrier.id,
          date: new Date('2027-06-15T00:00:00.000Z'),
          label: 'Fête de la République',
        },
      });

      siteTunis = (
        await prisma.db.site.create({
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
        })
      ).id;

      const departement = async (code: string, nom: string) =>
        (
          await prisma.db.department.create({
            data: { tenantId: TENANT_A, code, name: nom },
            select: { id: true },
          })
        ).id;

      departementProduit = await departement('PROD', 'Produit');
      departementVente = await departement('VENTE', 'Vente');

      const dossier = async (matricule: string, departementId: string, userId?: string) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: siteTunis,
              departmentId: departementId,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(userId ? { userId } : {}),
            },
            select: { id: true },
          })
        ).id;

      dossierManager = await dossier('A-000', departementProduit, compteManager);
      dossierA = await dossier('A-001', departementProduit, compteSalarie);
      dossierB = await dossier('A-002', departementProduit);
      await dossier('A-003', departementProduit);
      dossierAutreEquipe = await dossier('A-100', departementVente);

      await prisma.db.employee.updateMany({
        where: { id: { in: [dossierA, dossierB] } },
        data: { managerId: dossierManager },
      });
      await prisma.db.employee.update({
        where: { id: dossierAutreEquipe },
        data: { departmentId: departementVente },
      });
    });

    cookieManager = await cookie(compteManager);
    cookieSalarie = await cookie(compteSalarie);
    cookieRh = await cookie(compteRh);
    cookieAdmin = await cookie(compteAdmin);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Outillage
  // -------------------------------------------------------------------------

  /** Pose une absence directement en base : le circuit de demande est ailleurs. */
  const absence = async (
    employeId: string,
    debut: string,
    fin: string,
    options: {
      statut?: 'APPROVED' | 'PENDING';
      typeCongeId?: string;
      soumiseLe?: string;
    } = {},
  ): Promise<string> => {
    const statut = options.statut ?? 'APPROVED';
    return runWithTenant(
      TENANT_A,
      async () =>
        (
          await prisma.db.leaveRequest.create({
            data: {
              tenantId: TENANT_A,
              employeeId: employeId,
              leaveTypeId: options.typeCongeId ?? typeCp,
              startDate: new Date(`${debut}T00:00:00.000Z`),
              endDate: new Date(`${fin}T00:00:00.000Z`),
              halfDays: 2,
              status: statut,
              approverUserId: compteManager,
              approverSource: 'MANAGER',
              ...(options.soumiseLe ? { submittedAt: new Date(options.soumiseLe) } : {}),
              ...(statut === 'APPROVED'
                ? { decidedAt: new Date(), decidedByUserId: compteManager }
                : {}),
            },
            select: { id: true },
          })
        ).id,
    );
  };

  const calendrier = async (cookieAppelant: string, parametres = `mois=${MOIS}`, attendu = 200) =>
    (
      await request(app.getHttpServer())
        .get(url(`/conges/calendrier?${parametres}`))
        .set('Cookie', cookieAppelant)
        .expect(attendu)
    ).body as CalendrierEquipe;

  const jourDe = (grille: CalendrierEquipe, date: string) =>
    grille.jours.find((jour) => jour.date === date);

  // -------------------------------------------------------------------------
  // CA-2 — le manager voit le type
  // -------------------------------------------------------------------------

  it('rend le type de chaque absence de l’équipe — CA-2, EXI-CON-05', async () => {
    await absence(dossierA, '2027-06-07', '2027-06-09');
    await absence(dossierB, '2027-06-20', '2027-06-21', { typeCongeId: typeMaladie });

    const grille = await calendrier(cookieManager);

    expect(grille.mois).toBe(MOIS);
    expect(grille.debut).toBe('2027-06-01');
    expect(grille.fin).toBe('2027-06-30');
    expect(grille.absences.map((absence) => absence.typeLibelle).sort()).toEqual([
      'Congé maladie',
      'Congé payé',
    ]);
    // Le nom y est, le motif jamais : il reste sur la demande.
    expect(grille.absences[0]?.nom).toContain('Témoin');
    expect(JSON.stringify(grille)).not.toContain('motif');
  });

  it('montre une demande en attente sans la compter comme absence', async () => {
    await absence(dossierA, '2027-06-07', '2027-06-07', { statut: 'PENDING' });

    const grille = await calendrier(cookieManager);

    // Un manager gère la couverture à venir : la demande est visible…
    expect(grille.absences).toHaveLength(1);
    expect(grille.absences[0]?.statut).toBe('EN_ATTENTE');
    // …mais elle ne pèse pas sur le seuil, qu'il peut encore refuser.
    expect(jourDe(grille, '2027-06-07')?.absents).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // CA-4 — tension et chevauchement
  // -------------------------------------------------------------------------

  it('signale les jours où plus de 30 % de l’équipe est absente — CA-4', async () => {
    // L'équipe directe du manager compte deux dossiers : un absent en fait
    // déjà 50 %.
    await absence(dossierA, '2027-06-07', '2027-06-08');

    const grille = await calendrier(cookieManager);

    expect(SEUIL_TENSION_POURCENT).toBe(30);
    expect(grille.effectif).toBe(2);
    expect(jourDe(grille, '2027-06-07')?.tendu).toBe(true);
    expect(jourDe(grille, '2027-06-09')?.tendu).toBe(false);
  });

  it('rend identifiable le jour où deux absences se chevauchent — CA-4', async () => {
    await absence(dossierA, '2027-06-07', '2027-06-08');
    await absence(dossierB, '2027-06-08', '2027-06-09');

    const grille = await calendrier(cookieManager);

    expect(jourDe(grille, '2027-06-08')?.absents).toHaveLength(2);
    expect(jourDe(grille, '2027-06-07')?.absents).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // CA-7 — les jours fériés
  // -------------------------------------------------------------------------

  it('distingue le jour férié du site sans effacer l’absence — CA-7', async () => {
    await absence(dossierA, '2027-06-14', '2027-06-16');

    const grille = await calendrier(cookieManager);

    expect(jourDe(grille, '2027-06-15')?.ferie).toBe('Fête de la République');
    // Le férié est rendu **à côté** de l'absence, pas à sa place.
    expect(jourDe(grille, '2027-06-15')?.absents).toHaveLength(1);
    expect(jourDe(grille, '2027-06-14')?.ferie).toBeNull();
  });

  // -------------------------------------------------------------------------
  // CA-3, CA-5 — le périmètre
  // -------------------------------------------------------------------------

  it('ouvre aux RH tout leur périmètre et le resserre par département — CA-3', async () => {
    await absence(dossierA, '2027-06-07', '2027-06-08');
    await absence(dossierAutreEquipe, '2027-06-07', '2027-06-08');

    const tout = await calendrier(cookieRh);
    expect(tout.absences).toHaveLength(2);
    expect(tout.effectif).toBe(5);

    const produit = await calendrier(cookieRh, `mois=${MOIS}&departementId=${departementProduit}`);
    expect(produit.absences).toHaveLength(1);
    expect(produit.effectif).toBe(4);

    const site = await calendrier(cookieRh, `mois=${MOIS}&siteId=${siteTunis}`);
    expect(site.effectif).toBe(5);
  });

  it('répond 404 au manager qui vise une autre équipe — CA-5', async () => {
    await absence(dossierAutreEquipe, '2027-06-07', '2027-06-08');

    // Un calendrier vide aurait laissé croire que l'équipe d'en face ne prend
    // jamais de congés : c'est une information, et elle serait fausse.
    await calendrier(cookieManager, `mois=${MOIS}&departementId=${departementVente}`, 404);
  });

  it('ne laisse voir au manager que son équipe directe, sans filtre', async () => {
    await absence(dossierA, '2027-06-07', '2027-06-08');
    await absence(dossierAutreEquipe, '2027-06-07', '2027-06-08');

    const grille = await calendrier(cookieManager);

    expect(grille.absences).toHaveLength(1);
    expect(grille.absences[0]?.employeId).toBe(dossierA);
  });

  it('refuse 403 au salarié : ce calendrier porte le type', async () => {
    // `RG-CON-05` — le calendrier des collègues est un autre endpoint, avec
    // une autre projection et une autre permission (`HRP-072`).
    await calendrier(cookieSalarie, `mois=${MOIS}`, 403);
  });

  // -------------------------------------------------------------------------
  // Le calendrier de l'administration — qui est absent, sans la demande
  // -------------------------------------------------------------------------

  const presences = async (cookieAppelant: string, parametres = `mois=${MOIS}`, attendu = 200) =>
    (
      await request(app.getHttpServer())
        .get(url(`/conges/calendrier/presences?${parametres}`))
        .set('Cookie', cookieAppelant)
        .expect(attendu)
    ).body as CalendrierPresences;

  it('montre à l’administration les absences accordées de toute l’entreprise, sans le type', async () => {
    await absence(dossierA, '2027-06-07', '2027-06-08', { typeCongeId: typeMaladie });
    await absence(dossierAutreEquipe, '2027-06-14', '2027-06-14');
    await absence(dossierB, '2027-06-21', '2027-06-21', { statut: 'PENDING' });

    const grille = await presences(cookieAdmin);

    // Les deux absences accordées, et pas la demande encore refusable.
    expect(grille.absences.map((a) => a.employeId).sort()).toEqual(
      [dossierA, dossierAutreEquipe].sort(),
    );
    expect(grille.effectif).toBe(5);
    // Une forme sans type, sans statut, sans demande : rien ne s'en échappe.
    expect(Object.keys(grille.absences[0] ?? {}).sort()).toEqual([
      'debut',
      'employeId',
      'fin',
      'nom',
    ]);
    expect(JSON.stringify(grille)).not.toContain('maladie');
  });

  it('resserre la vue de l’administration à un département', async () => {
    await absence(dossierA, '2027-06-07', '2027-06-08');
    await absence(dossierAutreEquipe, '2027-06-07', '2027-06-08');

    const vente = await presences(cookieAdmin, `mois=${MOIS}&departementId=${departementVente}`);
    expect(vente.absences.map((a) => a.employeId)).toEqual([dossierAutreEquipe]);
  });

  it('réunit plusieurs départements en une grille, sans rien de plus', async () => {
    await absence(dossierA, '2027-06-07', '2027-06-08');
    await absence(dossierAutreEquipe, '2027-06-07', '2027-06-08');

    const deux = await presences(
      cookieAdmin,
      `mois=${MOIS}&departementId=${departementVente}&departementId=${departementProduit}`,
    );
    expect(deux.absences.map((a) => a.employeId).sort()).toEqual(
      [dossierA, dossierAutreEquipe].sort(),
    );
    expect(deux.effectif).toBe(5);

    const rh = await calendrier(
      cookieRh,
      `mois=${MOIS}&departementId=${departementVente}&departementId=${departementProduit}`,
    );
    expect(rh.absences).toHaveLength(2);
  });

  it('refuse 403 au manager et au salarié : ils ont leur propre calendrier', async () => {
    await presences(cookieManager, `mois=${MOIS}`, 403);
    await presences(cookieSalarie, `mois=${MOIS}`, 403);
  });

  it('ne donne pas à l’administration le calendrier qui porte le type', async () => {
    await calendrier(cookieAdmin, `mois=${MOIS}`, 403);
  });

  // -------------------------------------------------------------------------
  // CA-1 — la file des demandes à traiter
  // -------------------------------------------------------------------------

  it('trie la file par ancienneté et signale les retards — CA-1', async () => {
    const jour = (decalage: number) => new Date(Date.now() + decalage * 86_400_000).toISOString();

    const recente = await absence(dossierA, '2027-06-07', '2027-06-08', {
      statut: 'PENDING',
      soumiseLe: jour(0),
    });
    const ancienne = await absence(dossierB, '2027-06-20', '2027-06-21', {
      statut: 'PENDING',
      soumiseLe: jour(-6),
    });

    const file = (
      await request(app.getHttpServer())
        .get(url('/conges/demandes/a-valider'))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as DemandeEnAttente[];

    // La plus ancienne en tête, même si son congé commence plus tard : une
    // file de validation se dépile par le bas.
    expect(file.map((demande) => demande.id)).toEqual([ancienne, recente]);
    expect(file[0]?.joursDAttente).toBe(6);
    expect(file[0]?.retard).toBe('ESCALADE');
    expect(file[1]?.retard).toBe('AUCUN');
    // Le nom du demandeur est dans la file : un tableau de bord existe pour
    // éviter d'ouvrir chaque ligne.
    expect(file[0]?.nom).toContain('Témoin');
  });
});
