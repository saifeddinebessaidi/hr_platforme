import { Test } from '@nestjs/testing';
import { ROLES, type FileEvaluations } from '@hrp/shared';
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
import { CampagneService } from './campagne.service';
import { ModeleEvaluationService } from './modele.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Écran `PERF-TEAM-001` — la file du manager (HRP-081, `CA-EVA-05`,
 * `TST-017`).
 *
 * Tout passe par le **contrôleur**, cookie de session compris : la règle du
 * ticket est que l'évaluateur vienne de la session et jamais d'un paramètre,
 * et l'éprouver sur le service aurait éprouvé le mauvais chemin (`HRP-080`,
 * même arbitrage).
 */
describe('Évaluations du manager — endpoints', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieManager = '';
  let cookieAutreManager = '';
  let cookieSalarie = '';
  let modeleId = '';
  let site = '';
  let departement = '';
  let dossierManager = '';
  let dossierAutreManager = '';

  const dossier = async (
    matricule: string,
    options: { managerId?: string; userId?: string } = {},
  ): Promise<string> =>
    runWithTenant(
      TENANT_A,
      async () =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: site,
              departmentId: departement,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(options.managerId ? { managerId: options.managerId } : {}),
              ...(options.userId ? { userId: options.userId } : {}),
            },
            select: { id: true },
          })
        ).id,
    );

  const file = async (cookie: string, requete = ''): Promise<FileEvaluations> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations${requete}`))
        .set('Cookie', cookie)
        // Le corps est repris dans l'échec : un « expected 200, got 403 » nu
        // ne dit pas *lequel* des refus a joué.
        .expect((reponse) => {
          if (reponse.status !== 200) throw new Error(JSON.stringify(reponse.body));
        })
    ).body as FileEvaluations;

  const lancerCampagne = async (nom: string): Promise<string> => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom,
        modeleId,
        periodeDebut: '2027-01-01',
        periodeFin: '2027-12-31',
        ouvertureLe: '2028-01-05',
        clotureLe: '2028-01-31',
        criteres: {} as never,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));
    return campagne.id;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    campagnes = module.get(CampagneService);
    modeles = module.get(ModeleEvaluationService);
    const attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const compte = async (email: string, role: string) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      await runWithTenant(TENANT_A, () => attributions.assignSystemRole(id, role));
      return id;
    };

    const manager = await compte('manager@a.tn', ROLES.MANAGER);
    const autreManager = await compte('manager2@a.tn', ROLES.MANAGER);
    const salarie = await compte('salarie@a.tn', ROLES.EMPLOYEE);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieManager = await cookie(manager);
    cookieAutreManager = await cookie(autreManager);
    cookieSalarie = await cookie(salarie);

    await runWithTenant(TENANT_A, async () => {
      site = (
        await prisma.db.site.create({
          data: {
            tenantId: TENANT_A,
            code: 'TUNIS',
            name: 'Tunis',
            country: 'TN',
            city: 'Tunis',
            timeZone: 'Africa/Tunis',
          },
          select: { id: true },
        })
      ).id;
      departement = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
          select: { id: true },
        })
      ).id;
    });

    dossierManager = await dossier('M-001', { userId: manager });
    dossierAutreManager = await dossier('M-002', { userId: autreManager });
    await dossier('S-001', { userId: salarie, managerId: dossierManager });

    // `CA-1` — quatre collaborateurs directs, et une cinquième personne
    // rattachée ailleurs qui ne doit rien changer pour lui.
    for (const matricule of ['E-001', 'E-002', 'E-003']) {
      await dossier(matricule, { managerId: dossierManager });
    }
    await dossier('E-005', { managerId: dossierAutreManager });

    const grille = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille 2027',
        echelle: { minimum: 1, maximum: 5, pas: 'ENTIER' },
        criteres: [{ libelle: 'Qualité', ponderation: 10_000, ordre: 0, obligatoire: true }],
      }),
    );
    modeleId = (await runWithTenant(TENANT_A, () => modeles.publier(grille.id))).id;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.evaluation.deleteMany({});
      await prisma.db.evaluationCampaign.deleteMany({});
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 — CA-EVA-05
  // -------------------------------------------------------------------------

  it('un manager à quatre directs voit exactement quatre évaluations — CA-1', async () => {
    await lancerCampagne('Entretiens 2027');

    const resultat = await file(cookieManager);

    expect(resultat.evaluations).toHaveLength(4);
    expect(resultat.evaluations.map((ligne) => ligne.nom).sort()).toEqual([
      'Témoin E-001',
      'Témoin E-002',
      'Témoin E-003',
      'Témoin S-001',
    ]);
  });

  it('porte le collaborateur, son poste, le statut et l’échéance — CA-2', async () => {
    await lancerCampagne('Entretiens 2027');

    const [ligne] = (await file(cookieManager)).evaluations;

    expect(ligne).toMatchObject({
      poste: 'Ingénieure',
      statut: 'A_FAIRE',
      echeanceLe: '2028-01-31',
      soumiseLe: null,
      scoreCentiemes: null,
    });
  });

  it('signale le retard quand l’échéance est passée — CA-3', async () => {
    const campagneId = await lancerCampagne('Entretiens 2026');
    await runWithoutTenant('échéance passée (test)', () =>
      prisma.db.evaluationCampaign.update({
        where: { id: campagneId },
        data: { opensOn: new Date('2026-01-05'), closesOn: new Date('2026-01-31') },
      }),
    );

    const resultat = await file(cookieManager);
    expect(resultat.evaluations.every((ligne) => ligne.enRetard)).toBe(true);
  });

  it('ne signale pas en retard une évaluation déjà soumise — CA-3', async () => {
    const campagneId = await lancerCampagne('Entretiens 2026');
    await runWithoutTenant('échéance passée et soumission (test)', async () => {
      await prisma.db.evaluationCampaign.update({
        where: { id: campagneId },
        data: { opensOn: new Date('2026-01-05'), closesOn: new Date('2026-01-31') },
      });
      await prisma.db.evaluation.updateMany({
        where: { campaignId: campagneId },
        data: { status: 'SUBMITTED', submittedAt: new Date('2026-01-20') },
      });
    });

    const resultat = await file(cookieManager);
    expect(resultat.evaluations.every((ligne) => ligne.enRetard)).toBe(false);
    expect(resultat.evaluations[0]?.soumiseLe).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // CA-4 — ce qui n'est pas à moi n'existe pas
  // -------------------------------------------------------------------------

  it('refuse par 404 l’évaluation d’un autre évaluateur — CA-4', async () => {
    await lancerCampagne('Entretiens 2027');
    const [mienne] = (await file(cookieManager)).evaluations;

    // L'autre manager existe, a ses propres évaluations, et ne voit pas
    // celle-ci : **404 et non 403** — un 403 confirmerait qu'elle existe.
    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${mienne?.id ?? ''}`))
      .set('Cookie', cookieAutreManager)
      .expect(404);

    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${mienne?.id ?? ''}`))
      .set('Cookie', cookieManager)
      .expect(200);
  });

  it('refuse l’écran à qui n’est pas évaluateur — HRP-031', async () => {
    // « Masquer n'est jamais protéger » : le salarié ne voit pas l'entrée de
    // menu, et l'URL lui répond 403.
    await request(app.getHttpServer())
      .get(url('/performance/evaluations'))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  it('refuse un sélecteur de population plutôt que de l’ignorer', async () => {
    await lancerCampagne('Entretiens 2027');

    // `?evaluateurId=` et `?role=` n'existent pas : le schéma est `.strict()`,
    // et les ignorer laisserait croire au client qu'ils servent (`HRP-068`).
    await request(app.getHttpServer())
      .get(url(`/performance/evaluations?evaluateurId=${dossierAutreManager}`))
      .set('Cookie', cookieManager)
      .expect(422);

    await request(app.getHttpServer())
      .get(url('/performance/evaluations?role=evaluateur'))
      .set('Cookie', cookieManager)
      .expect(422);
  });

  // -------------------------------------------------------------------------
  // CA-5, CA-6, CA-7
  // -------------------------------------------------------------------------

  it('ouvre la campagne en cours et garde les précédentes accessibles — CA-5', async () => {
    const ancienne = await lancerCampagne('Entretiens 2026');
    await runWithTenant(TENANT_A, () => campagnes.cloturer(ancienne));
    const courante = await lancerCampagne('Entretiens 2027');

    const resultat = await file(cookieManager);

    expect(resultat.campagne?.id).toBe(courante);
    expect(resultat.campagnes.map((campagne) => campagne.nom).sort()).toEqual([
      'Entretiens 2026',
      'Entretiens 2027',
    ]);

    const relue = await file(cookieManager, `?campagneId=${ancienne}`);
    expect(relue.campagne?.statut).toBe('CLOTUREE');
    expect(relue.evaluations).toHaveLength(4);
  });

  it('répond 404 sur une campagne où ce manager n’a rien — CA-4', async () => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom: 'Brouillon 2028',
        modeleId,
        periodeDebut: '2028-01-01',
        periodeFin: '2028-12-31',
        ouvertureLe: '2029-01-05',
        clotureLe: '2029-01-31',
        criteres: {} as never,
      }),
    );

    await request(app.getHttpServer())
      .get(url(`/performance/evaluations?campagneId=${campagne.id}`))
      .set('Cookie', cookieManager)
      .expect(404);
  });

  it('rend un état vide explicite sans campagne — CA-6', async () => {
    const resultat = await file(cookieManager);

    expect(resultat).toEqual({
      campagnes: [],
      campagne: null,
      evaluations: [],
      progression: {
        finalisees: 0,
        nonRealisees: 0,
        annulees: 0,
        total: 0,
        pourcentageCentiemes: 0,
      },
    });
  });

  it('rend l’avancement, finalisées sur total — CA-7', async () => {
    const campagneId = await lancerCampagne('Entretiens 2027');
    const [premiere] = (await file(cookieManager)).evaluations;

    await runWithoutTenant('finalisation (test)', () =>
      prisma.db.evaluation.update({
        where: { id: premiere?.id ?? '' },
        // Une évaluation finalisée a nécessairement été soumise : la
        // contrainte de `HRP-082` le dit en base.
        data: { status: 'FINALIZED', submittedAt: new Date(), finalizedAt: new Date() },
      }),
    );

    expect((await file(cookieManager, `?campagneId=${campagneId}`)).progression).toEqual({
      finalisees: 1,
      nonRealisees: 0,
      annulees: 0,
      total: 4,
      pourcentageCentiemes: 2500,
    });
  });
});
