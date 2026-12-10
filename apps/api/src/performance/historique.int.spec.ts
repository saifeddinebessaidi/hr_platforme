import { Test } from '@nestjs/testing';
import { ROLES, type FicheEvaluation, type HistoriquePerformance } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS } from '../common/audit/audit-entry';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { CampagneService } from './campagne.service';
import { ModeleEvaluationService } from './modele.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Historique de performance — `PERF-HIS-001` (HRP-094, `EXI-PER-09`).
 *
 * Tout passe par le **contrôleur**, cookie compris : `CA-4`, `CA-5` et
 * `CA-7` parlent de populations et de refus, et les éprouver sur le service
 * aurait éprouvé le mauvais chemin (`HRP-080`, `HRP-086`, `HRP-091`).
 */
describe('Historique de performance — PERF-HIS-001', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh = '';
  let cookieManager = '';
  let cookieAutreManager = '';
  let cookieSalarie = '';
  let site = '';
  let departement = '';
  let dossierManager = '';
  let dossierSalarie = '';
  let modeleV1 = '';
  let modeleV2 = '';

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

  /**
   * Une campagne menée jusqu'à la finalisation, par le chemin ordinaire :
   * saisie du manager, soumission, finalisation des RH. Une évaluation
   * fabriquée à la main n'aurait pas de score figé, qui est précisément ce
   * que l'historique relit (`HRP-083`).
   */
  const campagneFinalisee = async (
    nom: string,
    modeleId: string,
    annee: number,
    options: { note?: number; publie?: boolean } = {},
  ): Promise<string> => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom,
        modeleId,
        periodeDebut: `${String(annee)}-01-01`,
        periodeFin: `${String(annee)}-12-31`,
        ouvertureLe: `${String(annee + 1)}-01-05`,
        clotureLe: `${String(annee + 1)}-01-31`,
        criteres: {} as never,
        visibleParEmploye: options.publie ?? true,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    const evaluation = await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.findFirst({
        where: { campaignId: campagne.id, employeeId: dossierSalarie },
        select: { id: true },
      }),
    );
    const evaluationId = evaluation?.id ?? '';

    const lire = async (): Promise<FicheEvaluation> =>
      (
        await request(app.getHttpServer())
          .get(url(`/performance/evaluations/${evaluationId}`))
          .set('Cookie', cookieManager)
          .expect(200)
      ).body as FicheEvaluation;

    const courante = await lire();
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookieManager)
      .send({
        version: courante.version,
        reponses: courante.criteres.map((critere) => ({
          critereId: critere.id,
          note: options.note ?? 6,
          commentaire: 'Un commentaire qui ne doit sortir nulle part.',
        })),
      })
      .expect(200);

    const notee = await lire();
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/soumettre`))
      .set('Cookie', cookieManager)
      .send({ version: notee.version })
      .expect(201);

    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/finaliser`))
      .set('Cookie', cookieRh)
      .expect(201);

    return evaluationId;
  };

  const historique = async (cookie: string, employeId: string, attendu = 200) =>
    request(app.getHttpServer())
      .get(url(`/performance/historique/${employeId}`))
      .set('Cookie', cookie)
      .expect(attendu);

  const monHistorique = async (cookie: string) =>
    (
      await request(app.getHttpServer())
        .get(url('/moi/performance/historique'))
        .set('Cookie', cookie)
        .expect(200)
    ).body as HistoriquePerformance;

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

    const compte = async (email: string, role: string, portee?: { scope: string; ref: string }) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      await runWithTenant(TENANT_A, () =>
        attributions.assignSystemRole(id, role, portee?.scope as never, portee?.ref ?? null),
      );
      return id;
    };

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

    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const manager = await compte('manager@a.tn', ROLES.MANAGER);
    const autreManager = await compte('autre@a.tn', ROLES.MANAGER);
    const salarie = await compte('salarie@a.tn', ROLES.EMPLOYEE);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieManager = await cookie(manager);
    cookieAutreManager = await cookie(autreManager);
    cookieSalarie = await cookie(salarie);

    dossierManager = await dossier('M-001', { userId: manager });
    await dossier('M-002', { userId: autreManager });
    await dossier('RH-001', { userId: rh });
    dossierSalarie = await dossier('E-001', { managerId: dossierManager, userId: salarie });

    const grille = async (nom: string, criteres: string[]) => {
      const brouillon = await runWithTenant(TENANT_A, () =>
        modeles.creer({
          nom,
          echelle: { minimum: 1, maximum: 5, pas: 'DEMI_POINT' },
          criteres: criteres.map((libelle, index) => ({
            libelle,
            ponderation:
              Math.round(10_000 / criteres.length) + (index === 0 ? 10_000 % criteres.length : 0),
            ordre: index,
            obligatoire: true,
          })),
        }),
      );
      return (await runWithTenant(TENANT_A, () => modeles.publier(brouillon.id))).id;
    };

    modeleV1 = await grille('Grille 2026', ['Qualité du travail', 'Autonomie']);
    // Une **autre** grille, qui partage un libellé : c'est l'appariement de
    // `CA-3` qu'on veut éprouver, pas une coïncidence d'identifiants.
    modeleV2 = await grille('Grille 2027', ['Qualité du travail', 'Esprit d’équipe']);

    await campagneFinalisee('Entretiens 2026', modeleV1, 2026, { note: 6 });
    await campagneFinalisee('Entretiens 2027', modeleV2, 2027, { note: 8 });
  }, 60_000);

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1, CA-3 — ce que les RH lisent
  // -------------------------------------------------------------------------

  it('rend chaque évaluation finalisée avec sa période et son évaluateur — CA-1', async () => {
    const corps = (await historique(cookieRh, dossierSalarie)).body as HistoriquePerformance;

    expect(corps.periodes).toHaveLength(2);
    // Ordre chronologique : un parcours se lit de gauche à droite.
    expect(corps.periodes.map((periode) => periode.periodeFin)).toEqual([
      '2026-12-31',
      '2027-12-31',
    ]);
    expect(corps.periodes[0]).toMatchObject({
      campagne: 'Entretiens 2026',
      echelleMaximum: 5,
      scoreCentiemes: 300,
      // `RG-EVA-09` — l'évaluateur est toujours nommé.
      evaluateur: 'Témoin M-001',
    });
  });

  it('signale la période dont la grille a changé — CA-3', async () => {
    const corps = (await historique(cookieRh, dossierSalarie)).body as HistoriquePerformance;

    expect(corps.ruptures).toEqual([corps.periodes[1]?.evaluationId]);
    expect(corps.periodes[0]?.modeleId).not.toBe(corps.periodes[1]?.modeleId);
  });

  it('relit le détail figé, avec les libellés de l’époque — HRP-083', async () => {
    const corps = (await historique(cookieRh, dossierSalarie)).body as HistoriquePerformance;

    expect(corps.periodes[0]?.criteres.map((critere) => critere.libelle).sort()).toEqual([
      'Autonomie',
      'Qualité du travail',
    ]);
  });

  it('ne fait voyager aucun commentaire — CA-5', async () => {
    const corps = (await historique(cookieRh, dossierSalarie)).body as HistoriquePerformance;

    // Le type n'a aucun champ où en mettre : le filet porte sur la réponse
    // entière, parce que c'est elle qui part sur le réseau.
    expect(JSON.stringify(corps)).not.toMatch(/commentaire qui ne doit sortir/);
  });

  it('consigne la consultation de l’historique d’un tiers', async () => {
    await historique(cookieRh, dossierSalarie);

    const entrees = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: dossierSalarie, action: AUDIT_ACTIONS.CONSULTER },
        select: { after: true },
      }),
    );
    expect(entrees.length).toBeGreaterThan(0);
    expect(entrees.at(-1)?.after).toMatchObject({ historiquePerformance: 2 });
  });

  // -------------------------------------------------------------------------
  // CA-4, CA-5, CA-7 — les autres populations
  // -------------------------------------------------------------------------

  it('ouvre au manager l’historique de son collaborateur direct — CA-4', async () => {
    const corps = (await historique(cookieManager, dossierSalarie)).body as HistoriquePerformance;

    expect(corps.periodes).toHaveLength(2);
  });

  it('refuse 404 à un manager hors périmètre — CA-7', async () => {
    await historique(cookieAutreManager, dossierSalarie, 404);
  });

  it('rend 404, et non une liste vide, sur un dossier qui n’existe pas', async () => {
    // Un identifiant bien formé et absent, écrit en dur : le dériver d'un
    // existant rendait le cas dépendant de son dernier caractère.
    await historique(cookieRh, '01930000-0000-7000-8000-00000000dead', 404);
  });

  it('rend à l’employé son propre historique sous /moi — CA-5', async () => {
    const corps = await monHistorique(cookieSalarie);

    expect(corps.periodes).toHaveLength(2);
    expect(JSON.stringify(corps)).not.toMatch(/commentaire qui ne doit sortir/);
  });

  it('refuse tout identifiant d’employé sous /moi — RG-SEC-02', async () => {
    await request(app.getHttpServer())
      .get(url(`/moi/performance/historique?employeId=${dossierSalarie}`))
      .set('Cookie', cookieSalarie)
      // La garde de `HRP-068` **refuse** l'identifiant plutôt que de
      // l'ignorer : le client qui l'envoie croit qu'il sert.
      .expect(403);
  });

  // -------------------------------------------------------------------------
  // RG-EVA-08 — la politique de publication
  // -------------------------------------------------------------------------

  it('retire de son propre historique une campagne qui ne publie pas — RG-EVA-08', async () => {
    await campagneFinalisee('Entretiens 2028', modeleV2, 2028, { note: 8, publie: false });

    // Les RH la voient…
    const vueRh = (await historique(cookieRh, dossierSalarie)).body as HistoriquePerformance;
    expect(vueRh.periodes).toHaveLength(3);

    // …l'évalué non, par quelque porte qu'il entre.
    expect((await monHistorique(cookieSalarie)).periodes).toHaveLength(2);
    const parLaRouteGenerique = (await historique(cookieSalarie, dossierSalarie))
      .body as HistoriquePerformance;
    expect(parLaRouteGenerique.periodes).toHaveLength(2);
  }, 30_000);
});
