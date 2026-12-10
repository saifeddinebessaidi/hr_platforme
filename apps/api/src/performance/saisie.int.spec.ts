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
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Espace d'évaluation du manager — endpoints (HRP-082, `PERF-REV-001`).
 *
 * Tout passe par le **contrôleur**, cookie de session compris : ce que le
 * ticket promet — qu'une sauvegarde partielle n'efface rien, qu'une écriture
 * concurrente soit refusée plutôt que perdue, qu'une note hors échelle
 * n'entre pas par un appel direct — ne vaut que sur le chemin réel
 * (`HRP-080`, même arbitrage).
 */
describe('Saisie d’une évaluation', () => {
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
  let evalueId = '';

  /** Les quatre pondérations du cas de référence : 40 / 25 / 20 / 15. */
  const PONDERATIONS = [
    { libelle: 'Qualité', ponderation: 4_000, ordre: 0, obligatoire: true },
    { libelle: 'Autonomie', ponderation: 2_500, ordre: 1, obligatoire: true },
    // `HRP-084` — le seul critère que la grille autorise à écarter.
    {
      libelle: 'Collaboration',
      ponderation: 2_000,
      ordre: 2,
      obligatoire: true,
      exclusionAutorisee: true,
    },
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
  const lancerEtRecuperer = async (grille = modeleId): Promise<string> => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom: 'Entretiens 2027',
        modeleId: grille,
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

  const fiche = async (cookie: string, evaluationId: string): Promise<FicheEvaluation> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationId}`))
        .set('Cookie', cookie)
        .expect((reponse) => {
          if (reponse.status !== 200) throw new Error(JSON.stringify(reponse.body));
        })
    ).body as FicheEvaluation;

  const enregistrer = (cookie: string, evaluationId: string, corps: unknown) =>
    request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookie)
      .send(corps as object);

  const soumettre = (cookie: string, evaluationId: string, version: number) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/soumettre`))
      .set('Cookie', cookie)
      .send({ version });

  /** Note les quatre critères, en partant de la version courante. */
  const noterTout = async (evaluationId: string, demiPoints: (number | null)[]): Promise<void> => {
    const courante = await fiche(cookieManager, evaluationId);
    await enregistrer(cookieManager, evaluationId, {
      version: courante.version,
      reponses: courante.criteres.map((critere, rang) => ({
        critereId: critere.id,
        note: demiPoints[rang] ?? null,
      })),
    }).expect(200);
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
  // CA-1, CA-2 — la saisie et le score en direct
  // -------------------------------------------------------------------------

  it('rend la grille, la période et la saisie vierge — CA-1', async () => {
    const evaluation = await lancerEtRecuperer();

    const vue = await fiche(cookieManager, evaluation);

    expect(vue.employe.nom).toBe('Témoin E-001');
    expect(vue.campagne).toMatchObject({ periodeDebut: '2027-01-01', clotureLe: '2028-01-31' });
    expect(vue.criteres.map((critere) => critere.libelle)).toEqual([
      'Qualité',
      'Autonomie',
      'Collaboration',
      'Initiative',
    ]);
    expect(vue.statut).toBe('A_FAIRE');
    expect(vue.saisie).toEqual({ modifiable: true, motif: null });
    expect(vue.score.scoreCentiemes).toBeNull();
  });

  it('le premier enregistrement passe l’évaluation en brouillon — CA-2', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);

    const apres = (
      await enregistrer(cookieManager, evaluation, {
        version: vue.version,
        reponses: [{ critereId: vue.criteres[0]?.id, note: 9 }],
      }).expect(200)
    ).body as FicheEvaluation;

    expect(apres.statut).toBe('BROUILLON');
    expect(apres.version).toBe(vue.version + 1);
    expect(apres.criteres[0]?.note).toBe(9);
  });

  it('rend le score pondéré en direct, provisoire tant que la grille n’est pas remplie — CA-1', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [9, 8, 9, 7]);

    const vue = await fiche(cookieManager, evaluation);

    // 4,5 / 4,0 / 4,5 / 3,5 sur 40 / 25 / 20 / 15 → 4,225 → 4,23 (84,6 %).
    expect(vue.score).toMatchObject({
      scoreCentiemes: 423,
      pourcentageDixiemes: 846,
      provisoire: false,
    });
    // Le détail accompagne le chiffre : l'écran explique sans recalculer.
    expect(vue.score.contributions).toHaveLength(4);
  });

  it('fusionne les réponses au lieu de les réécrire — CA-2', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [9, 8, 9, 7]);
    const vue = await fiche(cookieManager, evaluation);

    // L'enregistrement part aussi à la **perte de focus d'un champ** : il
    // n'envoie alors que ce champ. S'il réécrivait tout, les trois autres
    // notes disparaîtraient — c'est la perte que `CA-2` cherche à éviter.
    const apres = (
      await enregistrer(cookieManager, evaluation, {
        version: vue.version,
        reponses: [{ critereId: vue.criteres[1]?.id, commentaire: 'Progrès nets au S2.' }],
      }).expect(200)
    ).body as FicheEvaluation;

    expect(apres.criteres.map((critere) => critere.note)).toEqual([9, 8, 9, 7]);
    expect(apres.criteres[1]?.commentaire).toBe('Progrès nets au S2.');
  });

  it('enregistre les points forts et les axes d’amélioration', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);

    const apres = (
      await enregistrer(cookieManager, evaluation, {
        version: vue.version,
        pointsForts: 'Rigueur, sens du collectif.',
        axesAmelioration: 'Prendre la parole plus tôt.',
      }).expect(200)
    ).body as FicheEvaluation;

    expect(apres.pointsForts).toBe('Rigueur, sens du collectif.');
    expect(apres.axesAmelioration).toBe('Prendre la parole plus tôt.');
  });

  // -------------------------------------------------------------------------
  // CA-7 — ce qui entre par un appel direct
  // -------------------------------------------------------------------------

  it('refuse une note hors de l’échelle — CA-7', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);

    // L'échelle va de 1 à 5 par demi-points, soit 2 à 10 en demi-points : 12
    // n'y est pas. Fermer le choix à l'écran ne protège rien.
    const refus = await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [{ critereId: vue.criteres[0]?.id, note: 12 }],
    }).expect(422);

    expect(refus.body).toMatchObject({
      details: [{ rule: 'note-hors-echelle', params: { critere: 'Qualité' } }],
    });
  });

  it('refuse une note qui n’est pas un demi-point', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);

    await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [{ critereId: vue.criteres[0]?.id, note: 7.4 }],
    }).expect(422);
  });

  it('refuse un critère qui n’appartient pas à cette grille', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);

    const refus = await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [{ critereId: '0194d2c0-0000-7000-8000-00000000dead', note: 8 }],
    }).expect(422);

    expect(refus.body).toMatchObject({
      details: [{ rule: 'evaluation-critere-inconnu' }],
    });
  });

  // -------------------------------------------------------------------------
  // CA-8 — deux onglets
  // -------------------------------------------------------------------------

  it('refuse la seconde écriture concurrente au lieu de la perdre — CA-8', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);

    // Les deux onglets ont lu la même version.
    await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      pointsForts: 'Premier onglet.',
    }).expect(200);

    const refus = await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      pointsForts: 'Second onglet.',
    }).expect(409);

    expect(refus.body).toMatchObject({ details: [{ rule: 'evaluation-conflit' }] });
    // **Rien n'est perdu en silence** : le premier texte est intact, et c'est
    // l'auteur du second qui décide quoi en faire.
    expect((await fiche(cookieManager, evaluation)).pointsForts).toBe('Premier onglet.');
  });

  // -------------------------------------------------------------------------
  // CA-3, CA-4 — la soumission
  // -------------------------------------------------------------------------

  it('refuse la soumission en nommant les critères non notés — CA-3', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [9, 8]);
    const vue = await fiche(cookieManager, evaluation);

    const refus = await soumettre(cookieManager, evaluation, vue.version).expect(422);

    expect(refus.body).toMatchObject({
      details: [
        {
          rule: 'evaluation-critere-manquant',
          params: { criteres: 'Collaboration, Initiative', nombre: 2 },
        },
      ],
    });
  });

  it('soumet, fige le score et consigne le geste — CA-4', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [9, 8, 9, 7]);
    const vue = await fiche(cookieManager, evaluation);

    const apres = (await soumettre(cookieManager, evaluation, vue.version).expect(201))
      .body as FicheEvaluation;

    expect(apres.statut).toBe('SOUMISE');
    expect(apres.soumiseLe).not.toBeNull();

    const ligne = await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.findFirstOrThrow({
        where: { id: evaluation },
        select: { scoreHundredths: true, scoreComputedAt: true },
      }),
    );
    // Le score est **figé dans la transaction de la soumission** (`HRP-083`) :
    // sans cela, les RH liraient un chiffre qui se recalcule à chaque lecture.
    expect(ligne.scoreHundredths).toBe(423);
    expect(ligne.scoreComputedAt).not.toBeNull();

    const audit = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluation, action: AUDIT_ACTIONS.SOUMETTRE },
      }),
    );
    expect(audit).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // CA-5 — la lecture seule
  // -------------------------------------------------------------------------

  it('ferme la saisie après la soumission, et dit pourquoi — CA-5', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [9, 8, 9, 7]);
    const vue = await fiche(cookieManager, evaluation);
    await soumettre(cookieManager, evaluation, vue.version).expect(201);

    const relue = await fiche(cookieManager, evaluation);
    expect(relue.saisie).toEqual({ modifiable: false, motif: 'SOUMISE' });

    // L'écran ferme les champs ; le serveur refuse l'écriture. Fermer à
    // l'écran seulement ne protège rien (`HRP-035`, même règle).
    const refus = await enregistrer(cookieManager, evaluation, {
      version: relue.version,
      pointsForts: 'Après coup.',
    }).expect(409);
    expect(refus.body).toMatchObject({ details: [{ rule: 'evaluation-verrouillee' }] });
  });

  // -------------------------------------------------------------------------
  // CA-6 — la campagne close, et sa prolongation
  // -------------------------------------------------------------------------

  it('refuse la soumission après la clôture, et l’accepte après prolongation — CA-6', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [9, 8, 9, 7]);

    // La clôture passe dans le passé : c'est exactement ce que vit une
    // campagne dont l'échéance est dépassée.
    await runWithTenant(TENANT_A, () =>
      prisma.db.evaluationCampaign.updateMany({
        where: { evaluations: { some: { id: evaluation } } },
        // L'ouverture suit : la contrainte de période veut `closesOn >=
        // opensOn`, et une campagne close l'est des deux bouts.
        data: {
          opensOn: new Date('2020-01-05T00:00:00.000Z'),
          closesOn: new Date('2020-01-31T00:00:00.000Z'),
        },
      }),
    );

    const close = await fiche(cookieManager, evaluation);
    expect(close.saisie).toEqual({ modifiable: false, motif: 'CAMPAGNE_CLOSE' });
    const refus = await soumettre(cookieManager, evaluation, close.version).expect(409);
    expect(refus.body).toMatchObject({ details: [{ rule: 'evaluation-campagne-close' }] });

    /*
     * **La prolongation accordée par les RH n'est pas un mécanisme de plus** :
     * c'est la date de clôture de la campagne, que `HRP-078` laisse
     * modifiable sur une campagne lancée précisément pour cela.
     */
    await runWithTenant(TENANT_A, () =>
      prisma.db.evaluationCampaign.updateMany({
        where: { evaluations: { some: { id: evaluation } } },
        data: { closesOn: new Date('2099-01-31T00:00:00.000Z') },
      }),
    );

    const prolongee = await fiche(cookieManager, evaluation);
    expect(prolongee.saisie.modifiable).toBe(true);
    await soumettre(cookieManager, evaluation, prolongee.version).expect(201);
  });

  // -------------------------------------------------------------------------
  // L'audit
  // -------------------------------------------------------------------------

  it('ne consigne rien quand rien n’a changé', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [9, 8, 9, 7]);

    const avant = await fiche(cookieManager, evaluation);
    // Même note, renvoyée : un enregistrement automatique toutes les trente
    // secondes en produirait quatre-vingts par heure de rédaction, et une
    // ligne « modifié » sans différence ferait croire à un geste (`HRP-039`).
    await enregistrer(cookieManager, evaluation, {
      version: avant.version,
      reponses: [{ critereId: avant.criteres[0]?.id, note: 9 }],
    }).expect(200);

    const audit = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluation, action: AUDIT_ACTIONS.MODIFIER },
      }),
    );
    // Une seule entrée : celle de `noterTout`, pas celle du renvoi à
    // l'identique.
    expect(audit).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // Autorisation
  // -------------------------------------------------------------------------

  it('refuse l’évaluation d’un autre évaluateur — 404', async () => {
    const evaluation = await lancerEtRecuperer();

    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${evaluation}`))
      .set('Cookie', cookieAutreManager)
      .expect(404);
    await enregistrer(cookieAutreManager, evaluation, { version: 0 }).expect(404);
    await soumettre(cookieAutreManager, evaluation, 0).expect(404);
  });

  it('refuse la saisie à qui n’a pas le droit — 403', async () => {
    const evaluation = await lancerEtRecuperer();

    await enregistrer(cookieSalarie, evaluation, { version: 0 }).expect(403);
    await soumettre(cookieSalarie, evaluation, 0).expect(403);
  });

  // -------------------------------------------------------------------------
  // HRP-084 — le critère non applicable
  // -------------------------------------------------------------------------

  it('écarte un critère et redistribue les poids restants — CA-1, CA-6', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [8, 8, null, 8]);
    const vue = await fiche(cookieManager, evaluation);

    const apres = (
      await enregistrer(cookieManager, evaluation, {
        version: vue.version,
        reponses: [
          {
            critereId: vue.criteres[2]?.id,
            nonApplicable: true,
            justification: 'Poste sans dimension collective cette année.',
          },
        ],
      }).expect(200)
    ).body as FicheEvaluation;

    expect(apres.criteres[2]).toMatchObject({ nonApplicable: true, note: null });
    // 40 / 25 / 15 ramenés à 100 % : 50 / 31,25 / 18,75 (`CA-1`), et les
    // pondérations effectives figurent dans le détail (`CA-6`).
    expect(apres.score.contributions.map((part) => part.ponderationEffectiveCentiemes)).toEqual([
      5_000, 3_125, 1_875,
    ]);
    expect(apres.score.scoreCentiemes).toBe(400);
  });

  it('dit que la base de calcul diffère — CA-5', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);
    await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [
        {
          critereId: vue.criteres[2]?.id,
          nonApplicable: true,
          justification: 'Poste sans dimension collective cette année.',
        },
      ],
    }).expect(200);

    const apres = await fiche(cookieManager, evaluation);
    expect(apres.score).toMatchObject({ redistribue: true, baseCentiemes: 8_000 });
    expect(apres.score.criteresExclus.map((critere) => critere.libelle)).toEqual(['Collaboration']);
  });

  it('refuse d’écarter sans justification — CA-2', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);

    const refus = await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [{ critereId: vue.criteres[2]?.id, nonApplicable: true }],
    }).expect(422);

    expect(refus.body).toMatchObject({
      details: [{ rule: 'evaluation-justification-requise', params: { critere: 'Collaboration' } }],
    });
  });

  it('refuse une justification qui n’explique rien', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);

    // « n/a » n'est pas une justification (`HRP-021`, `HRP-062`, même seuil).
    await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [{ critereId: vue.criteres[2]?.id, nonApplicable: true, justification: 'n/a' }],
    }).expect(422);
  });

  it('refuse d’écarter un critère que la grille ne laisse pas écarter — CA-3', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);

    expect(vue.criteres[0]?.exclusionAutorisee).toBe(false);
    const refus = await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [
        {
          critereId: vue.criteres[0]?.id,
          nonApplicable: true,
          justification: 'Je préfère ne pas le noter.',
        },
      ],
    }).expect(422);

    expect(refus.body).toMatchObject({
      details: [{ rule: 'evaluation-exclusion-non-autorisee', params: { critere: 'Qualité' } }],
    });
  });

  it('consigne l’exclusion avec sa justification', async () => {
    const evaluation = await lancerEtRecuperer();
    const vue = await fiche(cookieManager, evaluation);
    await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [
        {
          critereId: vue.criteres[2]?.id,
          nonApplicable: true,
          justification: 'Poste sans dimension collective cette année.',
        },
      ],
    }).expect(200);

    const audit = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluation, action: AUDIT_ACTIONS.EXCLURE_CRITERE },
      }),
    );
    // « Pourquoi ce critère a-t-il été écarté ? » ne doit pas se chercher
    // parmi quatre-vingts enregistrements automatiques.
    expect(audit).toHaveLength(1);
    expect(audit[0]?.after).toMatchObject({
      critere: 'Collaboration',
      justification: 'Poste sans dimension collective cette année.',
    });
  });

  it('soumet une évaluation dont un critère est écarté — CA-1', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [9, 8, null, 7]);
    const vue = await fiche(cookieManager, evaluation);
    await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [
        {
          critereId: vue.criteres[2]?.id,
          nonApplicable: true,
          justification: 'Poste sans dimension collective cette année.',
        },
      ],
    }).expect(200);

    // Un critère écarté n'est pas un critère oublié : la soumission passe.
    const prete = await fiche(cookieManager, evaluation);
    await soumettre(cookieManager, evaluation, prete.version).expect(201);

    const ligne = await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.findFirstOrThrow({
        where: { id: evaluation },
        select: { scoreHundredths: true },
      }),
    );
    // 4,5 / 4,0 / 3,5 sur une base de 80 % : (1,8 + 1,0 + 0,525) ÷ 0,8 = 4,16.
    expect(ligne.scoreHundredths).toBe(416);
  });

  it('refuse la soumission quand plus de la moitié de la grille est écartée — CA-4', async () => {
    // Une grille à part : celle du reste des tests n'autorise à écarter que
    // 20 %, et il en faut plus de la moitié pour éprouver le seuil.
    const large = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille large',
        echelle: { minimum: 1, maximum: 5, pas: 'DEMI_POINT' },
        criteres: [
          { libelle: 'Socle', ponderation: 3_000, ordre: 0, obligatoire: true },
          {
            libelle: 'Encadrement',
            ponderation: 4_000,
            ordre: 1,
            obligatoire: true,
            exclusionAutorisee: true,
          },
          {
            libelle: 'Expertise',
            ponderation: 3_000,
            ordre: 2,
            obligatoire: true,
            exclusionAutorisee: true,
          },
        ],
      }),
    );
    const publiee = await runWithTenant(TENANT_A, () => modeles.publier(large.id));
    const evaluation = await lancerEtRecuperer(publiee.id);

    const vue = await fiche(cookieManager, evaluation);
    await enregistrer(cookieManager, evaluation, {
      version: vue.version,
      reponses: [
        { critereId: vue.criteres[0]?.id, note: 8 },
        {
          critereId: vue.criteres[1]?.id,
          nonApplicable: true,
          justification: 'Aucune équipe rattachée sur la période.',
        },
        {
          critereId: vue.criteres[2]?.id,
          nonApplicable: true,
          justification: 'Mission hors de son domaine d’expertise.',
        },
      ],
    }).expect(200);

    const prete = await fiche(cookieManager, evaluation);
    expect(prete.score.baseCentiemes).toBe(3_000);

    // Un score calculé sur 30 % de la grille ne mesure plus grand-chose, et
    // le comparer à un autre serait trompeur.
    const refus = await soumettre(cookieManager, evaluation, prete.version).expect(422);
    expect(refus.body).toMatchObject({
      details: [{ rule: 'evaluation-base-non-significative', params: { base: 30, minimum: 50 } }],
    });
  });

  it('la base refuse elle aussi d’écarter un critère non excluable — CA-3', async () => {
    const evaluation = await lancerEtRecuperer();
    await noterTout(evaluation, [9, 8, 9, 7]);

    // L'écran n'est pas le seul chemin d'écriture (`HRP-035`, `HRP-063`) :
    // un déclencheur répète en base ce que le service dit déjà.
    await expect(
      runWithTenant(TENANT_A, () =>
        prisma.db.evaluationAnswer.updateMany({
          where: { evaluationId: evaluation },
          data: { notApplicable: true, justification: 'Contournement du service.' },
        }),
      ),
    ).rejects.toThrow(/exclusion-non-autorisee/);
  });
});
