import { Test } from '@nestjs/testing';
import {
  NOTIFICATION_TYPES,
  ROLES,
  type EvaluationArretee,
  type FicheEvaluation,
} from '@hrp/shared';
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
 * Finalisation et verrouillage d'une évaluation (HRP-086, `RG-EVA-06`,
 * `RG-EVA-08`, `CA-EVA-04`, `TST-019`).
 *
 * Tout passe par le **contrôleur**, cookie de session compris. `CA-2` dit
 * « y compris par appel direct à l'API » : l'éprouver sur le service aurait
 * éprouvé le mauvais chemin, et c'est exactement le chemin que le critère
 * nomme (`HRP-080`, même arbitrage).
 *
 * Le verrou est en outre éprouvé **en base**, par un `update` Prisma qui ne
 * passe par aucun service : « sans exception de rôle » ne veut rien dire si
 * la seule garde est une couche applicative.
 */
describe('Finalisation d’une évaluation', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieManager = '';
  let cookieRh = '';
  let cookieSalarie = '';
  let modeleId = '';
  let site = '';
  let departement = '';
  let dossierManager = '';
  let compteEvalue = '';
  let evalueId = '';
  let secondEvalueId = '';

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

  /** Une campagne lancée, et les évaluations de ses deux évalués. */
  const lancer = async (
    politique: { finalisationAutomatique?: boolean; visibleParEmploye?: boolean } = {},
  ): Promise<{ campagneId: string; evaluation: string; seconde: string }> => {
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

    const identifiant = async (employeId: string) =>
      runWithTenant(
        TENANT_A,
        async () =>
          (
            await prisma.db.evaluation.findFirstOrThrow({
              where: { employeeId: employeId },
              select: { id: true },
            })
          ).id,
      );

    return {
      campagneId: campagne.id,
      evaluation: await identifiant(evalueId),
      seconde: await identifiant(secondEvalueId),
    };
  };

  const fiche = async (evaluationId: string): Promise<FicheEvaluation> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationId}`))
        .set('Cookie', cookieManager)
        .expect((reponse) => {
          if (reponse.status !== 200) throw new Error(JSON.stringify(reponse.body));
        })
    ).body as FicheEvaluation;

  /** Note la grille puis soumet : l'état de départ de tout ce fichier. */
  const soumettre = async (evaluationId: string): Promise<void> => {
    const courante = await fiche(evaluationId);
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookieManager)
      .send({
        version: courante.version,
        reponses: courante.criteres.map((critere) => ({ critereId: critere.id, note: 8 })),
      })
      .expect(200);

    const notee = await fiche(evaluationId);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/soumettre`))
      .set('Cookie', cookieManager)
      .send({ version: notee.version })
      .expect(201);
  };

  const finaliser = (cookie: string, evaluationId: string) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/finaliser`))
      .set('Cookie', cookie);

  const statutEnBase = async (evaluationId: string) =>
    runWithoutTenant('lecture d’état (test)', () =>
      prisma.db.evaluation.findFirstOrThrow({
        where: { id: evaluationId },
        select: { status: true, finalizedAt: true, scoreHundredths: true },
      }),
    );

  const entrees = async (evaluationId: string, action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluationId, action },
        select: { action: true, before: true, after: true, actorUserId: true },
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
    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    compteEvalue = await compte('evalue@a.tn', ROLES.EMPLOYEE);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieManager = await cookie(manager);
    cookieRh = await cookie(rh);
    cookieSalarie = await cookie(compteEvalue);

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
    evalueId = await dossier('E-001', { managerId: dossierManager, userId: compteEvalue });
    secondEvalueId = await dossier('E-002', { managerId: dossierManager });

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
      // Les notes d'une évaluation arrêtée sont verrouillées en base : le
      // réamorçage lève le verrou avant d'effacer, ce qu'aucun chemin
      // applicatif ne fait (`HRP-026`, même précaution pour l'audit).
      //
      // **Le retour se fait pas à pas** (`HRP-087`) : la base ne laisse une
      // évaluation arrêtée revenir que d'un cran, et c'est exactement ce
      // qu'on lui demande. Un réamorçage qui sauterait la marche aurait dû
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
        data: {
          status: 'DRAFT',
          submittedAt: null,
          finalizedAt: null,
          scoreHundredths: null,
        },
      });
      await prisma.db.evaluationAnswer.deleteMany({});
      await prisma.db.evaluation.deleteMany({});
      await prisma.db.evaluationCampaign.deleteMany({});
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 — finaliser une évaluation soumise
  // -------------------------------------------------------------------------

  it('passe en finalisée, fige le score et horodate — CA-1', async () => {
    const { evaluation } = await lancer();
    await soumettre(evaluation);

    const corps = (await finaliser(cookieRh, evaluation).expect(201)).body as EvaluationArretee;

    expect(corps).toMatchObject({ id: evaluation, statut: 'FINALISEE', scoreCentiemes: 400 });
    expect(corps.finaliseeLe).not.toBeNull();

    const enBase = await statutEnBase(evaluation);
    expect(enBase.status).toBe('FINALIZED');
    expect(enBase.finalizedAt).not.toBeNull();
    expect(enBase.scoreHundredths).toBe(400);
  });

  it('consigne la finalisation avec son acteur et le score figé — DoD', async () => {
    const { evaluation } = await lancer();
    await soumettre(evaluation);
    await finaliser(cookieRh, evaluation).expect(201);

    const [entree] = await entrees(evaluation, AUDIT_ACTIONS.FINALISER);
    expect(entree?.actorUserId).not.toBeNull();
    expect(entree?.after).toMatchObject({ statut: 'FINALISEE', scoreCentiemes: 400 });
  });

  // -------------------------------------------------------------------------
  // CA-2 — le verrou, RG-EVA-06
  // -------------------------------------------------------------------------

  it('refuse toute modification par le manager, par appel direct à l’API — CA-2', async () => {
    const { evaluation } = await lancer();
    await soumettre(evaluation);
    const avant = await fiche(evaluation);
    await finaliser(cookieRh, evaluation).expect(201);

    const refus = await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluation}`))
      .set('Cookie', cookieManager)
      .send({
        version: avant.version + 1,
        reponses: [{ critereId: avant.criteres[0]?.id ?? '', note: 10 }],
        pointsForts: 'Une correction après coup',
      })
      .expect(409);

    expect(JSON.stringify(refus.body)).toContain('evaluation-verrouillee');
    expect((await statutEnBase(evaluation)).scoreHundredths).toBe(400);
  });

  it('refuse l’écriture jusqu’en base, sans exception de rôle — CA-2', async () => {
    const { evaluation } = await lancer();
    await soumettre(evaluation);
    await finaliser(cookieRh, evaluation).expect(201);

    // Aucun service ici : le déclencheur est la seule garde, et c'est tout
    // l'objet de la vérification.
    await expect(
      runWithoutTenant('écriture directe (test)', () =>
        prisma.db.evaluation.update({
          where: { id: evaluation },
          data: { strengths: 'écrit sous le verrou' },
        }),
      ),
    ).rejects.toThrow();

    await expect(
      runWithoutTenant('écriture directe d’une note (test)', () =>
        prisma.db.evaluationAnswer.updateMany({
          where: { evaluationId: evaluation },
          data: { ratingHalfPoints: 10 },
        }),
      ),
    ).rejects.toThrow();
  });

  it('refuse une seconde finalisation — CA-1', async () => {
    const { evaluation } = await lancer();
    await soumettre(evaluation);
    await finaliser(cookieRh, evaluation).expect(201);

    const refus = await finaliser(cookieRh, evaluation).expect(409);
    expect(JSON.stringify(refus.body)).toContain('evaluation-deja-arretee');
  });

  // -------------------------------------------------------------------------
  // CA-3 — on ne finalise que ce qui a été rendu
  // -------------------------------------------------------------------------

  it('refuse de finaliser une évaluation non soumise — CA-3', async () => {
    const { evaluation } = await lancer();

    const refus = await finaliser(cookieRh, evaluation).expect(409);
    expect(JSON.stringify(refus.body)).toContain('evaluation-non-soumise');
    expect((await statutEnBase(evaluation)).status).toBe('TODO');
  });

  // -------------------------------------------------------------------------
  // Autorisation — DoD
  // -------------------------------------------------------------------------

  it('refuse la finalisation au manager et au salarié — DoD', async () => {
    const { evaluation } = await lancer();
    await soumettre(evaluation);

    // L'évaluateur rend sa copie, il ne l'arrête pas : `finaliser` n'est pas
    // dans ses droits, et le refus est celui de la garde (**403**).
    await finaliser(cookieManager, evaluation).expect(403);
    await finaliser(cookieSalarie, evaluation).expect(403);
    expect((await statutEnBase(evaluation)).status).toBe('SUBMITTED');
  });

  it('répond 404 sur une évaluation inexistante', async () => {
    await finaliser(cookieRh, '00000000-0000-7000-8000-000000000000').expect(404);
  });

  // -------------------------------------------------------------------------
  // CA-4 — la notification à l'évalué, RG-EVA-08
  // -------------------------------------------------------------------------

  it('prévient l’évalué que son évaluation est consultable — CA-4', async () => {
    const { evaluation } = await lancer();
    await soumettre(evaluation);
    await finaliser(cookieRh, evaluation).expect(201);

    const notifications = await runWithoutTenant('lecture des notifications (test)', () =>
      prisma.db.notification.findMany({
        where: { recipientUserId: compteEvalue },
        select: { type: true, resourceId: true },
      }),
    );
    expect(notifications).toEqual([
      { type: NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_DISPONIBLE, resourceId: evaluation },
    ]);
  });

  it('ne prévient personne si la politique de campagne ne l’autorise pas — CA-4', async () => {
    const { evaluation } = await lancer({ visibleParEmploye: false });
    await soumettre(evaluation);
    await finaliser(cookieRh, evaluation).expect(201);

    const notifications = await runWithoutTenant('lecture des notifications (test)', () =>
      prisma.db.notification.count({ where: { recipientUserId: compteEvalue } }),
    );
    // L'évaluation est bien finalisée : c'est la **visibilité** qui est
    // fermée, pas le geste (`RG-EVA-08`).
    expect(notifications).toBe(0);
    expect((await statutEnBase(evaluation)).status).toBe('FINALIZED');
  });

  // -------------------------------------------------------------------------
  // CA-5, CA-6 — la clôture de campagne
  // -------------------------------------------------------------------------

  it('finalise toutes les soumises à la clôture, en une opération — CA-5', async () => {
    const { campagneId, evaluation, seconde } = await lancer();
    await soumettre(evaluation);
    await soumettre(seconde);

    await runWithTenant(TENANT_A, () => campagnes.cloturer(campagneId));

    expect((await statutEnBase(evaluation)).status).toBe('FINALIZED');
    expect((await statutEnBase(seconde)).status).toBe('FINALIZED');
    expect((await entrees(seconde, AUDIT_ACTIONS.FINALISER)).length).toBe(1);
  });

  it('laisse les soumises aux RH quand la campagne ne finalise pas d’office — CA-5', async () => {
    const { campagneId, evaluation } = await lancer({ finalisationAutomatique: false });
    await soumettre(evaluation);

    await runWithTenant(TENANT_A, () => campagnes.cloturer(campagneId));

    expect((await statutEnBase(evaluation)).status).toBe('SUBMITTED');
  });

  it('marque non réalisées celles qui n’ont pas été rendues — CA-6', async () => {
    const { campagneId, evaluation, seconde } = await lancer();
    await soumettre(evaluation);

    await runWithTenant(TENANT_A, () => campagnes.cloturer(campagneId));

    expect((await statutEnBase(seconde)).status).toBe('NOT_COMPLETED');
    // Aucune date de finalisation : il n'y a rien eu à arrêter.
    expect((await statutEnBase(seconde)).finalizedAt).toBeNull();
    const [trace] = await entrees(seconde, AUDIT_ACTIONS.MARQUER_NON_REALISEE);
    expect(trace?.after).toMatchObject({ statut: 'NON_REALISEE' });
  });

  it('marque non réalisée même sans finalisation automatique — CA-6', async () => {
    // `CA-6` ne dépend d'aucun réglage : non faite est non faite.
    const { campagneId, seconde } = await lancer({ finalisationAutomatique: false });

    await runWithTenant(TENANT_A, () => campagnes.cloturer(campagneId));

    expect((await statutEnBase(seconde)).status).toBe('NOT_COMPLETED');
  });

  it('compte les non réalisées dans l’avancement du manager — CA-6', async () => {
    const { campagneId, evaluation } = await lancer();
    await soumettre(evaluation);
    await runWithTenant(TENANT_A, () => campagnes.cloturer(campagneId));

    const file = (
      await request(app.getHttpServer())
        .get(url('/performance/evaluations'))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as { progression: { finalisees: number; nonRealisees: number; total: number } };

    expect(file.progression).toMatchObject({ finalisees: 1, nonRealisees: 1, total: 2 });
  });

  // -------------------------------------------------------------------------
  // CA-7 — le détail du calcul reste lisible
  // -------------------------------------------------------------------------

  it('laisse le détail du calcul accessible après finalisation — CA-7', async () => {
    const { evaluation } = await lancer();
    await soumettre(evaluation);
    await finaliser(cookieRh, evaluation).expect(201);

    const score = (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluation}/score`))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as {
      scoreCentiemes: number;
      modele: { version: number };
      contributions: unknown[];
    };

    // Recalculé sur la **version figée** de la grille (`HRP-083`, `CA-3`) :
    // le chiffre est celui qu'on vient d'arrêter.
    expect(score.scoreCentiemes).toBe(400);
    expect(score.modele.version).toBe(1);
    expect(score.contributions).toHaveLength(1);
  });
});
