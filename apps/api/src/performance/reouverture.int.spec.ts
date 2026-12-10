import { Test } from '@nestjs/testing';
import { ROLES, type FicheEvaluation } from '@hrp/shared';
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
import type { ApercuReouverture, EvaluationRouverte } from './reouverture.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Réouverture d'une évaluation arrêtée (HRP-087, `RG-EVA-06`, `CA-EVA-04`,
 * `TST-016`).
 *
 * Tout passe par le **contrôleur**, cookie de session compris : `CA-6` parle
 * de la permission, et l'éprouver sur le service aurait éprouvé le mauvais
 * chemin (`HRP-080`, même arbitrage que le verrou de `HRP-086`).
 *
 * Le pas en arrière est en outre éprouvé **en base**, par un `update` Prisma
 * qui ne passe par aucun service : la porte que `RG-EVA-06` laisse ouverte
 * n'en est une que si elle ne mène qu'à un seul endroit.
 */
describe('Réouverture d’une évaluation', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const MOTIF = 'Note du critère « Qualité » saisie à l’envers';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieManager = '';
  let cookieRh = '';
  let cookieSalarie = '';
  let modeleId = '';
  let site = '';
  let departement = '';
  let dossierManager = '';
  let managerUserId = '';
  let evalueId = '';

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

  const lancer = async (politique: { visibleParEmploye?: boolean } = {}): Promise<string> => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom: 'Entretiens 2027',
        modeleId,
        periodeDebut: '2027-01-01',
        periodeFin: '2027-12-31',
        ouvertureLe: '2028-01-05',
        clotureLe: '2028-01-31',
        criteres: {} as never,
        ...politique,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    return runWithTenant(
      TENANT_A,
      async () =>
        (
          await prisma.db.evaluation.findFirstOrThrow({
            where: { employeeId: evalueId },
            select: { id: true },
          })
        ).id,
    );
  };

  const fiche = async (evaluationId: string): Promise<FicheEvaluation> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationId}`))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as FicheEvaluation;

  /** Note la grille puis soumet : l'état de départ de tout ce fichier. */
  const soumettre = async (evaluationId: string, note = 8): Promise<void> => {
    const courante = await fiche(evaluationId);
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookieManager)
      .send({
        version: courante.version,
        reponses: courante.criteres.map((critere) => ({ critereId: critere.id, note })),
      })
      .expect(200);

    const notee = await fiche(evaluationId);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/soumettre`))
      .set('Cookie', cookieManager)
      .send({ version: notee.version })
      .expect(201);
  };

  const finaliser = (evaluationId: string) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/finaliser`))
      .set('Cookie', cookieRh);

  const rouvrir = (cookie: string, evaluationId: string, corps: object) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/rouvrir`))
      .set('Cookie', cookie)
      .send(corps);

  const apercu = async (evaluationId: string): Promise<ApercuReouverture> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationId}/reouverture`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as ApercuReouverture;

  const enBase = (evaluationId: string) =>
    runWithoutTenant('lecture d’état (test)', () =>
      prisma.db.evaluation.findFirstOrThrow({
        where: { id: evaluationId },
        select: {
          status: true,
          finalizedAt: true,
          submittedAt: true,
          scoreHundredths: true,
          version: true,
        },
      }),
    );

  const entrees = (evaluationId: string, action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluationId, action },
        orderBy: { occurredAt: 'asc' },
        select: { action: true, before: true, after: true, reason: true, actorUserId: true },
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
    managerUserId = manager;
    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const salarie = await compte('evalue@a.tn', ROLES.EMPLOYEE);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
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

    dossierManager = await dossier('M-001', { userId: manager });
    await dossier('RH-001', { userId: rh });
    evalueId = await dossier('E-001', { managerId: dossierManager, userId: salarie });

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
      await prisma.db.notification.deleteMany({});
      // Le journal, lui, ne se vide pas : il est en **ajout seul** (`HRP-026`),
      // et chaque test lance sa propre campagne — les entrées portent donc des
      // identifiants d'évaluation distincts.
      // Le retour se fait **pas à pas** : la base ne laisse une évaluation
      // arrêtée revenir que d'un cran, et c'est exactement ce que ce ticket
      // lui demande. Un réamorçage qui sauterait la marche aurait dû
      // désactiver le déclencheur, c'est-à-dire éprouver la suite sans la
      // garde qu'elle vérifie.
      await prisma.db.evaluation.updateMany({
        where: { status: 'FINALIZED' },
        data: { status: 'SUBMITTED', finalizedAt: null },
      });
      await prisma.db.evaluation.updateMany({
        where: { status: 'NOT_COMPLETED' },
        data: { status: 'TODO' },
      });
      await prisma.db.evaluation.updateMany({
        data: { status: 'DRAFT', submittedAt: null, finalizedAt: null, scoreHundredths: null },
      });
      await prisma.db.evaluationAnswer.deleteMany({});
      await prisma.db.evaluation.deleteMany({});
      await prisma.db.evaluationCampaign.deleteMany({});
    });
  });

  // -------------------------------------------------------------------------
  // CA-1, TST-016 — la modification est bloquée, la réouverture est tracée
  // -------------------------------------------------------------------------

  it('bloque la modification puis trace la réouverture avec son motif — CA-1, TST-016', async () => {
    const evaluation = await lancer();
    await soumettre(evaluation);
    const avant = await fiche(evaluation);
    await finaliser(evaluation).expect(201);

    const refus = await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluation}`))
      .set('Cookie', cookieManager)
      .send({
        version: avant.version + 1,
        reponses: [{ critereId: avant.criteres[0]?.id ?? '', note: 10 }],
      })
      .expect(409);
    expect(JSON.stringify(refus.body)).toContain('evaluation-verrouillee');

    const corps = (await rouvrir(cookieRh, evaluation, { motif: MOTIF }).expect(201))
      .body as EvaluationRouverte;
    expect(corps).toMatchObject({ statut: 'SOUMISE', scoreCentiemesAvant: 400 });

    const [trace] = await entrees(evaluation, AUDIT_ACTIONS.ROUVRIR);
    expect(trace?.reason).toBe(MOTIF);
    expect(trace?.actorUserId).not.toBeNull();
    // `CA-4` — l'état d'avant **en entier** : le score et le détail du calcul.
    expect(trace?.before).toMatchObject({ statut: 'FINALISEE', scoreCentiemes: 400 });
    expect((trace?.before as { detail?: unknown } | null)?.detail).toBeTruthy();
    expect(trace?.after).toMatchObject({ statut: 'SOUMISE' });
  });

  // -------------------------------------------------------------------------
  // CA-2 — le motif
  // -------------------------------------------------------------------------

  it.each([
    ['absent', {}],
    ['trop court', { motif: 'erreur' }],
    ['fait d’espaces', { motif: ' '.repeat(40) }],
  ])('refuse une réouverture dont le motif est %s — CA-2', async (_cas, corps) => {
    const evaluation = await lancer();
    await soumettre(evaluation);
    await finaliser(evaluation).expect(201);

    await rouvrir(cookieRh, evaluation, corps).expect(422);
    expect((await enBase(evaluation)).status).toBe('FINALIZED');
  });

  it('refuse un statut d’arrivée choisi par l’appelant — CA-3', async () => {
    const evaluation = await lancer();
    await soumettre(evaluation);
    await finaliser(evaluation).expect(201);

    // La destination est une table, pas un paramètre : le schéma `.strict()`
    // refuse le champ plutôt que de l'ignorer (`HRP-068`, `HRP-072`).
    await rouvrir(cookieRh, evaluation, { motif: MOTIF, statut: 'BROUILLON' }).expect(422);
  });

  // -------------------------------------------------------------------------
  // CA-3 — l'état après réouverture
  // -------------------------------------------------------------------------

  it('repasse en soumise, efface l’horodatage et garde le score — CA-3', async () => {
    const evaluation = await lancer();
    await soumettre(evaluation);
    await finaliser(evaluation).expect(201);

    await rouvrir(cookieRh, evaluation, { motif: MOTIF }).expect(201);

    const etat = await enBase(evaluation);
    expect(etat.status).toBe('SUBMITTED');
    // « finalisée ⇔ datée » est tenu en base (`HRP-086`) : rouvrir efface la
    // date, sans quoi un rapport lirait « finalisée le 3 mars » sur une
    // évaluation qui ne l'est plus.
    expect(etat.finalizedAt).toBeNull();
    // La copie du manager reste rendue : c'est l'acte des RH qu'on défait.
    expect(etat.submittedAt).not.toBeNull();
    expect(etat.scoreHundredths).toBe(400);
  });

  it('retire la visibilité de l’évalué sans qu’aucun drapeau ne change — CA-3', async () => {
    const evaluation = await lancer();
    await soumettre(evaluation);
    await finaliser(evaluation).expect(201);

    expect((await apercu(evaluation)).impact.visibiliteRetiree).toBe(true);
    await rouvrir(cookieRh, evaluation, { motif: MOTIF }).expect(201);
    // Plus finalisée, donc plus visible : la visibilité est une forme.
    expect((await apercu(evaluation)).impact.visibiliteRetiree).toBe(false);
  });

  it('fait bouger la version : un onglet resté ouvert n’écrit pas par-dessus', async () => {
    const evaluation = await lancer();
    await soumettre(evaluation);
    const version = (await enBase(evaluation)).version;
    await finaliser(evaluation).expect(201);

    await rouvrir(cookieRh, evaluation, { motif: MOTIF }).expect(201);
    expect((await enBase(evaluation)).version).toBeGreaterThan(version);
  });

  it('refuse de rouvrir ce que personne n’a arrêté — CA-3', async () => {
    const evaluation = await lancer();

    const refus = await rouvrir(cookieRh, evaluation, { motif: MOTIF }).expect(409);
    expect(JSON.stringify(refus.body)).toContain('evaluation-reouverture-sans-objet');
  });

  it('répond 404 sur une évaluation inexistante', async () => {
    await rouvrir(cookieRh, '00000000-0000-7000-8000-000000000000', { motif: MOTIF }).expect(404);
  });

  // -------------------------------------------------------------------------
  // CA-4, CA-5 — le cycle complet, et les cycles successifs
  // -------------------------------------------------------------------------

  it('reconstitue le score avant, le motif, le score après et les deux acteurs — CA-4', async () => {
    const evaluation = await lancer();
    await soumettre(evaluation);
    await finaliser(evaluation).expect(201);

    // Rouvrir l'acte des RH, puis la copie du manager : deux gestes, parce
    // que corriger une note est autre chose que défaire une finalisation.
    await rouvrir(cookieRh, evaluation, { motif: MOTIF }).expect(201);
    await rouvrir(cookieRh, evaluation, {
      motif: 'Le manager corrige la note du critère Qualité',
    }).expect(201);

    const courante = await fiche(evaluation);
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluation}`))
      .set('Cookie', cookieManager)
      .send({
        version: courante.version,
        reponses: courante.criteres.map((critere) => ({ critereId: critere.id, note: 10 })),
      })
      .expect(200);
    const notee = await fiche(evaluation);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluation}/soumettre`))
      .set('Cookie', cookieManager)
      .send({ version: notee.version })
      .expect(201);
    await finaliser(evaluation).expect(201);

    const { cycles } = await apercu(evaluation);
    expect(cycles.map((cycle) => cycle.rang)).toEqual([1, 2, 3]);
    expect(cycles[0]).toMatchObject({ scoreCentiemes: 400, motif: MOTIF, statutApres: 'SOUMISE' });
    expect(cycles[0]?.finaliseePar).not.toBeNull();
    expect(cycles[0]?.rouvertePar).not.toBeNull();
    // Le deuxième cycle n'a pas de finalisation : c'est la copie du manager
    // qu'on a rouverte, pas une décision des RH.
    expect(cycles[1]).toMatchObject({ finaliseeLe: null, statutApres: 'BROUILLON' });
    expect(cycles[2]).toMatchObject({ scoreCentiemes: 500, rouverteLe: null });
  });

  it('n’annonce aucun cycle sur une évaluation que personne n’a arrêtée — CA-5', async () => {
    const evaluation = await lancer();
    const vue = await apercu(evaluation);
    expect(vue.cycles).toEqual([]);
    expect(vue.impact).toMatchObject({ statut: 'A_FAIRE', statutApres: null });
  });

  // -------------------------------------------------------------------------
  // CA-6 — la permission
  // -------------------------------------------------------------------------

  it('refuse la réouverture au manager et au salarié — CA-6', async () => {
    const evaluation = await lancer();
    await soumettre(evaluation);
    await finaliser(evaluation).expect(201);

    await rouvrir(cookieManager, evaluation, { motif: MOTIF }).expect(403);
    await rouvrir(cookieSalarie, evaluation, { motif: MOTIF }).expect(403);
    expect((await enBase(evaluation)).status).toBe('FINALIZED');
  });

  it('ferme aussi l’historique des corrections au manager — CA-6', async () => {
    const evaluation = await lancer();
    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${evaluation}/reouverture`))
      .set('Cookie', cookieManager)
      .expect(403);
  });

  // -------------------------------------------------------------------------
  // CA-7 — l'impact sur les recommandations de prime
  // -------------------------------------------------------------------------

  describe('L’impact d’une prime — CA-7', () => {
    /*
     * **La table existe depuis `HRP-120`** : le test la fabriquait tant
     * qu'elle n'était qu'une description (`HRP-075`, même technique), et il
     * la **droppait** ensuite — ce qui, le jour où elle est arrivée, a vidé
     * la base du travailleur sous les suites suivantes. Elle est désormais
     * remplie par le chemin ordinaire, celui qu'emprunte une vraie
     * recommandation : un faux schéma aurait continué de dire « ça marche »
     * là où le vrai refuse (son déclencheur de cohérence l'a d'ailleurs
     * refusé aussitôt).
     */
    const lier = async (evaluationId: string): Promise<void> => {
      const evaluation = await runWithoutTenant('lien de prime (test)', () =>
        prisma.db.evaluation.findUniqueOrThrow({
          where: { id: evaluationId },
          select: { campaignId: true, employeeId: true },
        }),
      );

      await runWithoutTenant('lien de prime (test)', () =>
        prisma.db.bonusRecommendation.create({
          data: {
            tenantId: TENANT_A,
            campaignId: evaluation.campaignId,
            employeeId: evaluation.employeeId,
            evaluationId,
            departmentId: departement,
            recommenderUserId: managerUserId,
          },
          select: { id: true },
        }),
      );
    };

    it('signale l’impact et refuse tant qu’il n’est pas confirmé — CA-7', async () => {
      const evaluation = await lancer();
      await soumettre(evaluation);
      await finaliser(evaluation).expect(201);
      await lier(evaluation);

      const vue = await apercu(evaluation);
      expect(vue.impact).toMatchObject({ recommandationsPrime: 1, confirmationRequise: true });

      const refus = await rouvrir(cookieRh, evaluation, { motif: MOTIF }).expect(409);
      expect(JSON.stringify(refus.body)).toContain('evaluation-impact-non-confirme');
      expect((await enBase(evaluation)).status).toBe('FINALIZED');

      await rouvrir(cookieRh, evaluation, { motif: MOTIF, confirmeImpact: true }).expect(201);
      expect((await enBase(evaluation)).status).toBe('SUBMITTED');
      // L'impact assumé est **consigné** : « savait-on, en rouvrant, qu'une
      // prime en dépendait ? » est la question qui se posera.
      const [trace] = await entrees(evaluation, AUDIT_ACTIONS.ROUVRIR);
      expect(trace?.after).toMatchObject({ recommandationsPrime: 1 });
    });

    it('n’exige aucune confirmation quand rien n’en dépend — CA-7', async () => {
      const evaluation = await lancer();
      await soumettre(evaluation);
      await finaliser(evaluation).expect(201);

      expect((await apercu(evaluation)).impact).toMatchObject({
        recommandationsPrime: 0,
        confirmationRequise: false,
      });
      await rouvrir(cookieRh, evaluation, { motif: MOTIF }).expect(201);
    });
  });

  // -------------------------------------------------------------------------
  // En base — la porte ne mène qu'à un seul endroit
  // -------------------------------------------------------------------------

  it('refuse en base un retour qui sauterait une marche — RG-EVA-06', async () => {
    const evaluation = await lancer();
    await soumettre(evaluation);
    await finaliser(evaluation).expect(201);

    // Aucun service ici : le déclencheur est la seule garde. `HRP-086`
    // laissait passer n'importe quel statut faute de destination décidée ;
    // elle l'est désormais.
    await expect(
      runWithoutTenant('écriture directe (test)', () =>
        prisma.db.evaluation.update({
          where: { id: evaluation },
          data: { status: 'DRAFT', finalizedAt: null },
        }),
      ),
    ).rejects.toThrow();

    expect((await enBase(evaluation)).status).toBe('FINALIZED');
  });
});
