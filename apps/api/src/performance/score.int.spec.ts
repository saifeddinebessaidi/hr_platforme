import { Test } from '@nestjs/testing';
import { CONTRIBUTION_PAR_POINT, ROLES, type ScoreEvaluation } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { CampagneService } from './campagne.service';
import { ModeleEvaluationService } from './modele.service';
import { ScoreService } from './score.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Moteur de score — bout en bout (HRP-083, `RG-EVA-04`, `CA-EVA-02`).
 *
 * Le calcul s'éprouve en fonction pure (`score.test.ts`) ; ce qui s'éprouve
 * ici est ce que la base et les couches y ajoutent, et qui ne se raisonne
 * pas : que la grille lue soit bien la **version figée** sur l'évaluation, et
 * qu'une seconde version de la grille ne déplace pas un score déjà posé
 * (`CA-3`).
 */
describe('Score d’une évaluation', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;
  let scores: ScoreService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieManager = '';
  let cookieAutreManager = '';
  let cookieSalarie = '';
  let modeleId = '';
  let criteres: { id: string; libelle: string }[] = [];
  let site = '';
  let departement = '';
  let dossierManager = '';
  let evalueId = '';

  /** Les quatre pondérations du cas de référence : 40 / 25 / 20 / 15. */
  const PONDERATIONS = [
    { libelle: 'Qualité', ponderation: 4_000, ordre: 0, obligatoire: true },
    { libelle: 'Autonomie', ponderation: 2_500, ordre: 1, obligatoire: true },
    { libelle: 'Collaboration', ponderation: 2_000, ordre: 2, obligatoire: true },
    { libelle: 'Initiative', ponderation: 1_500, ordre: 3, obligatoire: true },
  ];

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

  /** L'évaluation du collaborateur, dans la campagne qu'on vient de lancer. */
  const lancerEtRecuperer = async (): Promise<string> => {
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
            where: { employeeId: evalueId },
            select: { id: true },
          })
        ).id,
    );
  };

  /** Pose les notes, en **demi-points** : 4,5 s'écrit `9`. */
  const noter = async (evaluationId: string, demiPoints: (number | null)[]): Promise<void> => {
    await runWithTenant(TENANT_A, async () => {
      for (const [rang, note] of demiPoints.entries()) {
        const critere = criteres[rang];
        if (!critere) continue;
        await prisma.db.evaluationAnswer.create({
          data: {
            tenantId: TENANT_A,
            evaluationId,
            criterionId: critere.id,
            ratingHalfPoints: note,
          },
        });
      }
    });
  };

  const score = async (cookie: string, evaluationId: string): Promise<ScoreEvaluation> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationId}/score`))
        .set('Cookie', cookie)
        .expect((reponse) => {
          if (reponse.status !== 200) throw new Error(JSON.stringify(reponse.body));
        })
    ).body as ScoreEvaluation;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    campagnes = module.get(CampagneService);
    modeles = module.get(ModeleEvaluationService);
    scores = module.get(ScoreService);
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
    await dossier('M-002', { userId: autreManager });
    await dossier('S-001', { userId: salarie, managerId: dossierManager });
    evalueId = await dossier('E-001', { managerId: dossierManager });

    const grille = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille 2027',
        echelle: { minimum: 1, maximum: 5, pas: 'DEMI_POINT' },
        criteres: PONDERATIONS,
      }),
    );
    const publie = await runWithTenant(TENANT_A, () => modeles.publier(grille.id));
    modeleId = publie.id;
    criteres = publie.criteres.map((critere) => ({ id: critere.id, libelle: critere.libelle }));
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // Le journal d'audit ne se vide pas — il est en **ajout seul** (`HRP-026`) :
  // les lectures ci-dessous filtrent donc par ressource.
  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.evaluationAnswer.deleteMany({});
      await prisma.db.evaluation.deleteMany({});
      await prisma.db.evaluationCampaign.deleteMany({});
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 et CA-2 — le score, et de quoi l'expliquer
  // -------------------------------------------------------------------------

  it('rend le score pondéré et le pourcentage de l’échelle — CA-1', async () => {
    const evaluation = await lancerEtRecuperer();
    // 4,5 / 4,0 / 4,5 / 3,5 sur 40 / 25 / 20 / 15.
    //   1,800 + 1,000 + 0,900 + 0,525 = 4,225  →  4,23  (82,5 % serait faux :
    //   le pourcentage suit le score publié, 4,23 ÷ 5 = 84,6 %).
    await noter(evaluation, [9, 8, 9, 7]);

    const resultat = await score(cookieManager, evaluation);

    expect(resultat.scoreCentiemes).toBe(423);
    expect(resultat.pourcentageDixiemes).toBe(846);
    expect(resultat.provisoire).toBe(false);
    expect(resultat.echelleMaximum).toBe(5);
  });

  it('porte la version de la grille qui l’a produit — CA-1', async () => {
    const evaluation = await lancerEtRecuperer();
    await noter(evaluation, [9, 8, 9, 7]);

    const resultat = await score(cookieManager, evaluation);

    expect(resultat.modele).toEqual({ id: modeleId, nom: 'Grille 2027', version: 1 });
  });

  it('conserve la contribution de chaque critère — CA-2', async () => {
    const evaluation = await lancerEtRecuperer();
    await noter(evaluation, [9, 8, 9, 7]);

    const resultat = await score(cookieManager, evaluation);

    expect(
      resultat.contributions.map((part) => [
        part.libelle,
        part.contributionMillioniemes / CONTRIBUTION_PAR_POINT,
      ]),
    ).toEqual([
      ['Qualité', 1.8],
      ['Autonomie', 1],
      ['Collaboration', 0.9],
      ['Initiative', 0.525],
    ]);
  });

  // -------------------------------------------------------------------------
  // CA-3 — la reproductibilité
  // -------------------------------------------------------------------------

  it('ne bouge pas quand la grille est versionnée ensuite — CA-3', async () => {
    const evaluation = await lancerEtRecuperer();
    await noter(evaluation, [9, 8, 9, 7]);
    const avant = await score(cookieManager, evaluation);

    /*
     * La grille sert une campagne lancée : elle ne se **modifie** plus
     * (`HRP-080`). Ce qui arrive dans la vraie vie est qu'on en crée une
     * **nouvelle version**, aux pondérations différentes — et c'est
     * exactement le cas que `CA-3` décrit. L'évaluation pointe la version 1 ;
     * elle doit l'ignorer.
     */
    const v2 = await runWithTenant(TENANT_A, () => modeles.nouvelleVersion(modeleId));
    await runWithTenant(TENANT_A, () =>
      modeles.modifier(v2.id, {
        criteres: [
          { libelle: 'Qualité', ponderation: 1_000, ordre: 0, obligatoire: true },
          { libelle: 'Autonomie', ponderation: 1_000, ordre: 1, obligatoire: true },
          { libelle: 'Collaboration', ponderation: 1_000, ordre: 2, obligatoire: true },
          { libelle: 'Initiative', ponderation: 7_000, ordre: 3, obligatoire: true },
        ],
      }),
    );
    await runWithTenant(TENANT_A, () => modeles.publier(v2.id));

    const apres = await score(cookieManager, evaluation);

    expect(apres.scoreCentiemes).toBe(avant.scoreCentiemes);
    expect(apres.modele.version).toBe(1);
  });

  // -------------------------------------------------------------------------
  // CA-6 — le provisoire
  // -------------------------------------------------------------------------

  it('marque un score incomplet et nomme ce qui manque — CA-6', async () => {
    const evaluation = await lancerEtRecuperer();
    await noter(evaluation, [9, 8]);

    const resultat = await score(cookieManager, evaluation);

    expect(resultat.provisoire).toBe(true);
    expect(resultat.ponderationNoteeCentiemes).toBe(6_500);
    expect(resultat.criteresManquants.map((critere) => critere.libelle)).toEqual([
      'Collaboration',
      'Initiative',
    ]);
  });

  it('rend null plutôt que zéro sur une évaluation vierge — CA-6', async () => {
    const evaluation = await lancerEtRecuperer();

    const resultat = await score(cookieManager, evaluation);

    expect(resultat.scoreCentiemes).toBeNull();
    expect(resultat.provisoire).toBe(true);
  });

  // -------------------------------------------------------------------------
  // L'enregistrement — traçabilité
  // -------------------------------------------------------------------------

  it('fige le score, son détail et sa date, et consigne le calcul', async () => {
    const evaluation = await lancerEtRecuperer();
    await noter(evaluation, [9, 8, 9, 7]);
    // La colonne `score_hundredths` n'est admise qu'à partir de la soumission
    // (contrainte de `HRP-078`) : c'est `HRP-082` qui fera la transition, le
    // test la pose comme une donnée de départ.
    await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.update({
        where: { id: evaluation },
        data: { status: 'SUBMITTED', submittedAt: new Date() },
      }),
    );

    await runWithTenant(TENANT_A, () =>
      prisma.db.$transaction((tx) => scores.enregistrerDans(tx, evaluation)),
    );

    const ligne = await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.findFirstOrThrow({
        where: { id: evaluation },
        select: { scoreHundredths: true, scoreDetail: true, scoreComputedAt: true },
      }),
    );

    expect(ligne.scoreHundredths).toBe(423);
    expect(ligne.scoreComputedAt).not.toBeNull();
    // Le détail se lit **seul** : libellés et pondérations y sont recopiés,
    // et non désignés (`HRP-043`, même règle).
    expect(ligne.scoreDetail).toMatchObject({
      scoreCentiemes: 423,
      pourcentageDixiemes: 846,
      modele: { nom: 'Grille 2027', version: 1 },
    });

    const audit = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluation, action: AUDIT_ACTIONS.SCORE_CALCULE },
      }),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.resourceType).toBe(AUDIT_RESOURCES.EVALUATION);
    expect(audit[0]?.before).toBeNull();
  });

  it('n’écrit rien à la lecture', async () => {
    const evaluation = await lancerEtRecuperer();
    await noter(evaluation, [9, 8, 9, 7]);

    await score(cookieManager, evaluation);

    const ligne = await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.findFirstOrThrow({
        where: { id: evaluation },
        select: { scoreHundredths: true, scoreComputedAt: true },
      }),
    );
    // Un `GET` qui enregistrerait figerait un score provisoire au premier
    // coup d'œil, et daterait le calcul d'une consultation.
    expect(ligne.scoreHundredths).toBeNull();
    expect(ligne.scoreComputedAt).toBeNull();
  });

  // -------------------------------------------------------------------------
  // Autorisation
  // -------------------------------------------------------------------------

  it('le score d’une évaluation qui n’est pas la mienne n’existe pas — 404', async () => {
    const evaluation = await lancerEtRecuperer();
    await noter(evaluation, [9, 8, 9, 7]);

    // 404 et jamais 403 : un 403 confirmerait qu'elle existe, et pour qui
    // (`HRP-081`, même règle).
    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${evaluation}/score`))
      .set('Cookie', cookieAutreManager)
      .expect(404);
  });

  it('un salarié sans le droit de saisir est refusé — 403', async () => {
    const evaluation = await lancerEtRecuperer();

    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${evaluation}/score`))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });
});
