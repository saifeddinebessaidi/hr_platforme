import { Test } from '@nestjs/testing';
import { REFUS_EVALUATION, ROLES, type FileEvaluations } from '@hrp/shared';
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
 * `RG-EVA-02` — personne ne saisit l'évaluation qui le concerne (HRP-085,
 * `CA-EVA-01` : aucun écran de saisie n'est proposé à l'évalué, et l'accès
 * direct est refusé).
 *
 * `TST-013` est reproduit ici **par le contrôleur**, cookie de session
 * compris : une règle vérifiée en appelant le service aurait vérifié le
 * mauvais chemin (`HRP-080`, `HRP-073`, même arbitrage).
 *
 * Trois refus distincts s'y éprouvent, et ce sont trois faits différents :
 *
 * - le **salarié** n'a pas la permission : **403**, posé par la garde
 *   globale avant tout chargement — c'est le cas courant de `CA-1` ;
 * - le **manager évalué** l'a, mais pas sur son propre dossier : **403**
 *   consigné au journal d'audit (`CA-2`) ;
 * - **tout autre porteur du droit**, responsable RH compris, reçoit un
 *   **404** : l'évaluation d'autrui n'est pas lue (`CA-3`).
 */
describe('Auto-évaluation et feedback ascendant', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieManager = '';
  let cookiePatron = '';
  let cookieRh = '';
  let cookieSalarie = '';
  let modeleId = '';
  let site = '';
  let departement = '';
  let dossierPatron = '';
  let dossierManager = '';
  let dossierSalarie = '';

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

  /** Lance une campagne sur toute l'entreprise et rend l'évaluation de `qui`. */
  const evaluationDe = async (qui: string): Promise<string> => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom: 'Entretiens 2027',
        modeleId,
        periodeDebut: '2027-01-01',
        periodeFin: '2027-12-31',
        ouvertureLe: '2028-01-05',
        clotureLe: '2028-01-31',
        criteres: {} as never,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    return runWithTenant(
      TENANT_A,
      async () =>
        (
          await prisma.db.evaluation.findFirstOrThrow({
            where: { employeeId: qui },
            select: { id: true },
          })
        ).id,
    );
  };

  const lire = (cookie: string, id: string) =>
    request(app.getHttpServer())
      .get(url(`/performance/evaluations/${id}`))
      .set('Cookie', cookie);

  const score = (cookie: string, id: string) =>
    request(app.getHttpServer())
      .get(url(`/performance/evaluations/${id}/score`))
      .set('Cookie', cookie);

  const enregistrer = (cookie: string, id: string, corps: unknown) =>
    request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${id}`))
      .set('Cookie', cookie)
      .send(corps as object);

  const soumettre = (cookie: string, id: string, version: number) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${id}/soumettre`))
      .set('Cookie', cookie)
      .send({ version });

  const entreesDAudit = (id: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: id, action: AUDIT_ACTIONS.SAISIE_REFUSEE },
      }),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    campagnes = module.get(CampagneService);
    const modeles = module.get(ModeleEvaluationService);
    const attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const compte = async (email: string, ...roles: string[]) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      for (const role of roles) {
        await runWithTenant(TENANT_A, () => attributions.assignSystemRole(id, role));
      }
      return id;
    };

    const patron = await compte('patron@a.tn', ROLES.MANAGER);
    const manager = await compte('manager@a.tn', ROLES.MANAGER);
    /*
     * Le responsable RH est **aussi** manager, et ce n'est pas un artifice :
     * le rôle RH seul ne porte pas `performance.evaluation.saisir` (il rouvre
     * et consulte, il ne saisit pas), si bien qu'il serait refusé plus tôt
     * encore, par la garde. Le cas que `CA-3` vise est celui qui **détient**
     * le droit : c'est alors le `where` qui refuse, et il répond 404.
     */
    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER, ROLES.MANAGER);
    const salarie = await compte('salarie@a.tn', ROLES.EMPLOYEE);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookiePatron = await cookie(patron);
    cookieManager = await cookie(manager);
    cookieRh = await cookie(rh);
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

    // La chaîne : le patron évalue le manager, le manager évalue le salarié.
    dossierPatron = await dossier('P-001', { userId: patron });
    dossierManager = await dossier('M-001', { userId: manager, managerId: dossierPatron });
    dossierSalarie = await dossier('S-001', { userId: salarie, managerId: dossierManager });
    await dossier('R-001', { userId: rh, managerId: dossierPatron });

    const grille = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille 2027',
        echelle: { minimum: 1, maximum: 5, pas: 'DEMI_POINT' },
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
      await prisma.db.evaluationAnswer.deleteMany({});
      await prisma.db.evaluation.deleteMany({});
      await prisma.db.evaluationCampaign.deleteMany({});
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 — aucun écran de saisie n'est proposé à l'évalué
  // -------------------------------------------------------------------------

  it('ne propose aucun formulaire au salarié, et refuse l’URL — CA-1, TST-013', async () => {
    const mienne = await evaluationDe(dossierSalarie);

    // La file est la source de l'écran : rien à y ouvrir, et la route
    // elle-même est fermée — « masquer n'est jamais protéger » (`HRP-031`).
    await request(app.getHttpServer())
      .get(url('/performance/evaluations'))
      .set('Cookie', cookieSalarie)
      .expect(403);

    await lire(cookieSalarie, mienne).expect(403);
    await enregistrer(cookieSalarie, mienne, { version: 0 }).expect(403);
    await soumettre(cookieSalarie, mienne, 0).expect(403);
  });

  it('ne fait jamais figurer ma propre évaluation dans ma file — CA-1', async () => {
    await evaluationDe(dossierManager);

    const file = (
      await request(app.getHttpServer())
        .get(url('/performance/evaluations'))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as FileEvaluations;

    // Le manager a bien une évaluation dans cette campagne — la sienne, celle
    // que le patron doit remplir. Elle n'est pas dans sa file : la file est
    // celle de l'**évaluateur**, déduit de la session (`HRP-081`).
    expect(file.evaluations.map((ligne) => ligne.employeId)).toEqual([dossierSalarie]);
  });

  // -------------------------------------------------------------------------
  // CA-2 — l'évalué qui tente l'appel direct : 403 et audit
  // -------------------------------------------------------------------------

  it('refuse 403 à l’évalué qui détient pourtant le droit de saisie — CA-2', async () => {
    const mienne = await evaluationDe(dossierManager);

    const reponse = await enregistrer(cookieManager, mienne, { version: 0 }).expect(403);

    // Le refus **se nomme** : « permission refusée » enverrait demander un
    // droit qui n'existe pas (`HRP-070`, deux motifs et non un).
    expect(JSON.stringify(reponse.body)).toContain(REFUS_EVALUATION.AUTO_EVALUATION);
  });

  it('refuse les quatre gestes, lecture comprise — CA-2', async () => {
    const mienne = await evaluationDe(dossierManager);

    // La lecture est refusée elle aussi : cet endpoint **est** l'écran de
    // saisie. Consulter son évaluation finalisée est un autre écran, une
    // autre permission et un autre ticket (`PERF-ME-001`, `HRP-090`).
    await lire(cookieManager, mienne).expect(403);
    await score(cookieManager, mienne).expect(403);
    await enregistrer(cookieManager, mienne, { version: 0 }).expect(403);
    await soumettre(cookieManager, mienne, 0).expect(403);
  });

  it('consigne la tentative au journal d’audit — CA-2', async () => {
    const mienne = await evaluationDe(dossierManager);
    expect(await entreesDAudit(mienne)).toHaveLength(0);

    await soumettre(cookieManager, mienne, 0).expect(403);

    const entrees = await entreesDAudit(mienne);
    expect(entrees).toHaveLength(1);
    // `before` nul : rien n'a été remplacé, rien n'a eu lieu (`HRP-080`).
    expect(entrees[0]?.before).toBeNull();
    expect(entrees[0]?.after).toMatchObject({
      refus: REFUS_EVALUATION.AUTO_EVALUATION,
      evalueId: dossierManager,
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — un tiers, responsable RH compris : 404
  // -------------------------------------------------------------------------

  it('répond 404 à un tiers porteur du droit, responsable RH compris — CA-3', async () => {
    const celleDuSalarie = await evaluationDe(dossierSalarie);

    for (const cookie of [cookieRh, cookiePatron]) {
      await lire(cookie, celleDuSalarie).expect(404);
      await enregistrer(cookie, celleDuSalarie, { version: 0 }).expect(404);
      await soumettre(cookie, celleDuSalarie, 0).expect(404);
    }
  });

  it('ne consigne rien pour un tiers : un 404 n’est pas un fait opposable — CA-3', async () => {
    const celleDuSalarie = await evaluationDe(dossierSalarie);

    await enregistrer(cookieRh, celleDuSalarie, { version: 0 }).expect(404);

    // Consigner les 404 remplirait le journal des erreurs de frappe de tout
    // le monde ; un refus ordinaire reste un incident (`HRP-061`).
    expect(await entreesDAudit(celleDuSalarie)).toHaveLength(0);
  });

  it('laisse l’évaluateur désigné travailler — le refus ne déborde pas', async () => {
    const celleDuSalarie = await evaluationDe(dossierSalarie);

    await lire(cookieManager, celleDuSalarie).expect(200);
    await score(cookieManager, celleDuSalarie).expect(200);
  });

  // -------------------------------------------------------------------------
  // La règle est posée deux fois — service et base
  // -------------------------------------------------------------------------

  it('la base refuse une évaluation dont l’évaluateur est l’évalué', async () => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom: 'Entretiens 2027',
        modeleId,
        periodeDebut: '2027-01-01',
        periodeFin: '2027-12-31',
        ouvertureLe: '2028-01-05',
        clotureLe: '2028-01-31',
        criteres: {} as never,
      }),
    );

    // Écriture **directe**, sans passer par le service : l'écran n'est pas le
    // seul chemin d'écriture, et une séparation des rôles qui ne tient que
    // dans une couche applicative n'en est pas une (`HRP-063`, `HRP-035`).
    await expect(
      runWithTenant(TENANT_A, () =>
        prisma.db.evaluation.create({
          data: {
            tenantId: TENANT_A,
            campaignId: campagne.id,
            employeeId: dossierManager,
            evaluatorId: dossierManager,
            templateId: modeleId,
          },
        }),
      ),
    ).rejects.toThrow(/evaluation_evaluateur_distinct_check/);
  });
});
