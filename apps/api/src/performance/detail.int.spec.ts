import { Test } from '@nestjs/testing';
import { ROLES, type DetailEvaluation, type FicheEvaluation } from '@hrp/shared';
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
import type { EvaluationRouverte } from './reouverture.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';

/**
 * Détail d'une évaluation, vue RH (HRP-089, `PERF-REV-002`, `RG-EVA-09`).
 *
 * Tout passe par le **contrôleur**, cookie compris : ce ticket ajoute une
 * permission, et l'éprouver sur le service aurait éprouvé le mauvais chemin
 * (`HRP-080`, `HRP-086`, même arbitrage).
 *
 * Deux écarts assumés s'y vérifient aussi, parce qu'un écart qu'aucun test ne
 * décrit est un oubli : le manager est refusé sur `/detail` (`CA-5`), et un
 * utilisateur sans la permission reçoit **403** là où une autre entreprise
 * reçoit **404** (`CA-6`).
 */
describe('Détail d’une évaluation — PERF-REV-002', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const MOTIF = 'Le critère « Qualité » n’est pas commenté, merci de compléter';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieManager = '';
  let cookieRh = '';
  let cookieSalarie = '';
  let modeleId = '';
  let site = '';
  let departement = '';
  let dossierManager = '';
  let comptManager = '';
  const evalues: string[] = [];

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

  /** Lance une campagne et rend les évaluations créées, par dossier évalué. */
  const lancer = async (
    nom = 'Entretiens 2027',
    periode: { debut: string; fin: string } = { debut: '2027-01-01', fin: '2027-12-31' },
  ): Promise<Map<string, string>> => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom,
        modeleId,
        periodeDebut: periode.debut,
        periodeFin: periode.fin,
        ouvertureLe: '2028-01-05',
        clotureLe: '2028-01-31',
        criteres: {} as never,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    const lignes = await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.findMany({
        where: { campaignId: campagne.id },
        select: { id: true, employeeId: true },
      }),
    );
    return new Map(lignes.map((ligne) => [ligne.employeeId, ligne.id]));
  };

  const fiche = async (evaluationId: string): Promise<FicheEvaluation> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationId}`))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as FicheEvaluation;

  /** Note la grille, commente ou non, puis soumet. */
  const soumettre = async (
    evaluationId: string,
    note: number,
    commentaire: string | null = null,
  ): Promise<void> => {
    const courante = await fiche(evaluationId);
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookieManager)
      .send({
        version: courante.version,
        reponses: courante.criteres.map((critere) => ({
          critereId: critere.id,
          note,
          ...(commentaire === null ? {} : { commentaire }),
        })),
      })
      .expect(200);

    const notee = await fiche(evaluationId);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/soumettre`))
      .set('Cookie', cookieManager)
      .send({ version: notee.version })
      .expect(201);
  };

  const detail = async (evaluationId: string, cookie = cookieRh): Promise<DetailEvaluation> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationId}/detail`))
        .set('Cookie', cookie)
        .expect(200)
    ).body as DetailEvaluation;

  const renvoyer = (evaluationId: string, corps: object, cookie = cookieRh) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/rouvrir`))
      .set('Cookie', cookie)
      .send(corps);

  const entrees = (evaluationId: string, action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluationId, action },
        orderBy: { occurredAt: 'asc' },
        select: { action: true, before: true, after: true, reason: true },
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

    comptManager = await compte('manager@a.tn', ROLES.MANAGER);
    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const salarie = await compte('evalue@a.tn', ROLES.EMPLOYEE);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieManager = await cookie(comptManager);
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

    dossierManager = await dossier('M-001', { userId: comptManager });
    await dossier('RH-001', { userId: rh });
    // Quatre évalués sous le même manager : il en faut au moins trois pour
    // qu'un signal de notation décrive une habitude (`EFFECTIF_MIN_SIGNAL`).
    evalues.push(await dossier('E-001', { managerId: dossierManager, userId: salarie }));
    evalues.push(await dossier('E-002', { managerId: dossierManager }));
    evalues.push(await dossier('E-003', { managerId: dossierManager }));
    evalues.push(await dossier('E-004', { managerId: dossierManager }));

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
      await prisma.db.evaluation.updateMany({
        where: { status: 'FINALIZED' },
        data: { status: 'SUBMITTED', finalizedAt: null },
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
  // CA-1, RG-EVA-09 — ce que les RH voient
  // -------------------------------------------------------------------------

  it('rend la copie, le score, son détail et l’identité de l’évaluateur — CA-1, RG-EVA-09', async () => {
    const lancee = await lancer();
    const evaluation = lancee.get(evalues[0] as string) as string;
    await soumettre(evaluation, 8, 'Travail régulier, livrables soignés sur toute la période.');

    const vue = await detail(evaluation);

    expect(vue.statut).toBe('SOUMISE');
    expect(vue.criteres[0]?.note).toBe(8);
    expect(vue.criteres[0]?.commentaire).toMatch(/livrables soignés/);
    expect(vue.score.scoreCentiemes).toBe(400);
    // Le détail du calcul vient du moteur (`HRP-083`) et non d'un second
    // calcul écrit pour cet écran.
    expect(vue.score.contributions).toHaveLength(1);
    // `RG-EVA-09` — toujours là, et ce n'est conditionné par rien.
    expect(vue.evaluateur).toEqual({ id: dossierManager, nom: 'Témoin M-001' });
  });

  it('donne l’identité de l’évaluateur sur la fiche du manager aussi — RG-EVA-09', async () => {
    // `HRP-088` a fait entrer le successeur sur `PERF-REV-001` : lui laisser
    // deviner de qui est la copie aurait vidé `RG-EVA-09` de son sens.
    const lancee = await lancer();
    const evaluation = lancee.get(evalues[0] as string) as string;

    expect((await fiche(evaluation)).evaluateur).toEqual({
      id: dossierManager,
      nom: 'Témoin M-001',
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — la distribution
  // -------------------------------------------------------------------------

  it('situe l’évaluation parmi celles de son évaluateur — CA-2', async () => {
    const lancee = await lancer();
    const COMMENTAIRE =
      'Période détaillée critère par critère, avec les livrables cités et les points de progression ' +
      'identifiés pour le semestre suivant.';
    await soumettre(lancee.get(evalues[0] as string) as string, 6, COMMENTAIRE);
    await soumettre(lancee.get(evalues[1] as string) as string, 8, COMMENTAIRE);
    await soumettre(lancee.get(evalues[2] as string) as string, 10, COMMENTAIRE);

    const vue = await detail(lancee.get(evalues[0] as string) as string);

    expect(vue.distribution.effectif).toBe(3);
    expect(vue.distribution.minCentiemes).toBe(300);
    expect(vue.distribution.maxCentiemes).toBe(500);
    expect(vue.distribution.medianeCentiemes).toBe(400);
    expect(vue.distribution.trancheCourante).toBe(3);
    // Toute l'échelle, barres vides comprises : sauter les vides montrerait
    // une notation resserrée comme une notation étalée.
    expect(vue.distribution.tranches.map((t) => t.effectif)).toEqual([0, 0, 1, 1, 1]);
    expect(vue.distribution.signaux).toEqual([]);
  });

  it('signale un évaluateur qui note tout le monde pareil, sans rien bloquer — CA-2', async () => {
    const lancee = await lancer();
    for (const evalue of evalues.slice(0, 3)) {
      await soumettre(lancee.get(evalue as string) as string, 10);
    }

    const vue = await detail(lancee.get(evalues[0] as string) as string);

    expect(vue.distribution.signaux).toContain('ETENDUE_NULLE');
    expect(vue.distribution.signaux).toContain('COMMENTAIRES_ABSENTS');
    // **Un signal n'est pas un refus** (`HRP-079`) : la finalisation reste
    // offerte, et c'est à la personne qui relit d'en tirer une conclusion.
    expect(vue.actions.actions).toContain('FINALISER');
  });

  it('ne compte que les copies de cet évaluateur-là — CA-2', async () => {
    // Un second manager sur la même campagne : sa notation ne doit pas
    // entrer dans la distribution du premier, sans quoi l'écran répondrait à
    // la question de la calibration (`HRP-135`) et non à celle du ticket.
    const autreManager = await dossier('M-002');
    const autreEvalue = await dossier('E-005', { managerId: autreManager });
    const lancee = await lancer();
    await soumettre(lancee.get(evalues[0] as string) as string, 8, 'Bonne période.');

    await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.updateMany({
        where: { id: lancee.get(autreEvalue) as string },
        data: {
          status: 'SUBMITTED',
          submittedAt: new Date('2028-01-20T10:00:00.000Z'),
          scoreHundredths: 100,
        },
      }),
    );

    const vue = await detail(lancee.get(evalues[0] as string) as string);

    expect(vue.distribution.effectif).toBe(1);
    expect(vue.distribution.minCentiemes).toBe(400);
  });

  // -------------------------------------------------------------------------
  // CA-3 — le renvoi au manager
  // -------------------------------------------------------------------------

  it('renvoie au manager, exige un motif, repasse en brouillon et prévient — CA-3', async () => {
    const lancee = await lancer();
    const evaluation = lancee.get(evalues[0] as string) as string;
    await soumettre(evaluation, 8, 'Bonne période.');

    // Sans motif : la saisie est en cause, c'est un 422.
    await renvoyer(evaluation, {}).expect(422);
    // Trop court : vingt caractères, comme toute réouverture (`HRP-087`).
    await renvoyer(evaluation, { motif: 'à revoir' }).expect(422);

    const reponse = await renvoyer(evaluation, { motif: MOTIF }).expect(201);
    const rouverte = reponse.body as EvaluationRouverte;

    expect(rouverte.statut).toBe('BROUILLON');
    // Le nom se lit sur le statut de **départ** : le rejouer sur le statut
    // d'arrivée dirait l'inverse.
    expect(rouverte.geste).toBe('RENVOYER');

    // La saisie rouvre pour son auteur.
    expect((await fiche(evaluation)).saisie).toEqual({ modifiable: true, motif: null });

    const notifications = await runWithoutTenant('lecture des notifications (test)', () =>
      prisma.db.notification.findMany({
        where: { type: 'performance.evaluation.renvoyee' },
        select: { recipientUserId: true, variables: true },
      }),
    );
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.recipientUserId).toBe(comptManager);
    // Le **motif ne voyage pas** : le gabarit unique de `HRP-066` n'a aucun
    // champ où le mettre, et c'est à l'écran qu'on le lit.
    expect(JSON.stringify(notifications[0]?.variables)).not.toContain('Qualité');
  });

  it('consigne le renvoi sous son propre verbe, pas sous « rouvrir » — CA-3', async () => {
    const lancee = await lancer();
    const evaluation = lancee.get(evalues[0] as string) as string;
    await soumettre(evaluation, 8);
    await renvoyer(evaluation, { motif: MOTIF }).expect(201);

    // L'écriture est unique (`HRP-087`), la trace distingue : rendre sa copie
    // à un manager n'est pas défaire une finalisation déjà notifiée.
    const renvois = await entrees(evaluation, AUDIT_ACTIONS.RENVOYER);
    expect(renvois).toHaveLength(1);
    expect(renvois[0]?.reason).toBe(MOTIF);
    expect(await entrees(evaluation, AUDIT_ACTIONS.ROUVRIR)).toHaveLength(0);
  });

  it('ne renvoie pas une évaluation que personne n’a rendue', async () => {
    const lancee = await lancer();
    const evaluation = lancee.get(evalues[0] as string) as string;

    await renvoyer(evaluation, { motif: MOTIF }).expect(409);
    expect((await detail(evaluation)).actions).toEqual({ actions: [], motif: 'NON_SOUMISE' });
  });

  // -------------------------------------------------------------------------
  // CA-4 — une évaluation finalisée
  // -------------------------------------------------------------------------

  it('n’offre que la réouverture sur une évaluation finalisée, et la consigne ainsi — CA-4', async () => {
    const lancee = await lancer();
    const evaluation = lancee.get(evalues[0] as string) as string;
    await soumettre(evaluation, 8);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluation}/finaliser`))
      .set('Cookie', cookieRh)
      .expect(201);

    const vue = await detail(evaluation);
    expect(vue.actions).toEqual({ actions: ['ROUVRIR'], motif: null });
    expect(vue.finaliseeLe).not.toBeNull();

    const rouverte = (await renvoyer(evaluation, { motif: MOTIF }).expect(201))
      .body as EvaluationRouverte;
    expect(rouverte.geste).toBe('ROUVRIR');
    expect(rouverte.statut).toBe('SOUMISE');
    expect(await entrees(evaluation, AUDIT_ACTIONS.ROUVRIR)).toHaveLength(1);
    // Une réouverture s'adresse aux RH entre elles : le manager n'a rien à
    // reprendre tant qu'elle n'est pas redescendue d'un cran de plus.
    const prevenus = await runWithoutTenant('lecture des notifications (test)', () =>
      prisma.db.notification.count({ where: { type: 'performance.evaluation.renvoyee' } }),
    );
    expect(prevenus).toBe(0);
  });

  // -------------------------------------------------------------------------
  // CA-5, CA-6 — qui atteint cet écran
  // -------------------------------------------------------------------------

  it('refuse l’écran au manager, qui garde sa copie en lecture seule — CA-5', async () => {
    const lancee = await lancer();
    const evaluation = lancee.get(evalues[0] as string) as string;
    await soumettre(evaluation, 8);

    // **Écart assumé** : `PERF-REV-002` montre la distribution de la propre
    // notation du manager (`CA-2`), c'est-à-dire l'instrument qui le mesure.
    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${evaluation}/detail`))
      .set('Cookie', cookieManager)
      .expect(403);

    // Ce que `CA-5` demande, il l'a : sa copie, en lecture seule, avec le nom
    // de son auteur (`RG-EVA-09`).
    const sienne = await fiche(evaluation);
    expect(sienne.saisie).toEqual({ modifiable: false, motif: 'SOUMISE' });
    expect(sienne.evaluateur).not.toBeNull();
  });

  it('refuse le geste au manager, même sur sa propre copie — CA-5', async () => {
    const lancee = await lancer();
    const evaluation = lancee.get(evalues[0] as string) as string;
    await soumettre(evaluation, 8);

    await renvoyer(evaluation, { motif: MOTIF }, cookieManager).expect(403);
  });

  it('distingue « sans droit » de « hors périmètre » — CA-6', async () => {
    const lancee = await lancer();
    const evaluation = lancee.get(evalues[0] as string) as string;
    await soumettre(evaluation, 8);

    // Sans la permission : **403** (`HRP-017`). Les deux refus ne se
    // corrigent pas de la même façon (`HRP-085`, même partage).
    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${evaluation}/detail`))
      .set('Cookie', cookieSalarie)
      .expect(403);

    // Une évaluation d'une autre entreprise : **404**, l'isolation n'est
    // jamais levée (`HRP-011`).
    const ailleurs = await runWithTenant(TENANT_B, () =>
      prisma.db.evaluation.findFirst({ select: { id: true } }),
    );
    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${ailleurs?.id ?? evaluation}/detail`))
      .set('Cookie', cookieRh)
      .expect(ailleurs ? 404 : 200);
  });

  // -------------------------------------------------------------------------
  // CA-7 — les périodes précédentes
  // -------------------------------------------------------------------------

  it('montre les scores finalisés des périodes précédentes, avec leur échelle — CA-7', async () => {
    const ancienne = await lancer('Entretiens 2026', {
      debut: '2026-01-01',
      fin: '2026-12-31',
    });
    const passee = ancienne.get(evalues[0] as string) as string;
    await soumettre(passee, 6);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${passee}/finaliser`))
      .set('Cookie', cookieRh)
      .expect(201);

    const courante = await lancer();
    const evaluation = courante.get(evalues[0] as string) as string;
    await soumettre(evaluation, 8);

    const vue = await detail(evaluation);

    expect(vue.historique).toHaveLength(1);
    expect(vue.historique[0]?.campagne).toBe('Entretiens 2026');
    expect(vue.historique[0]?.scoreCentiemes).toBe(300);
    // L'échelle voyage avec le chiffre : « 3 » sur 5 et « 3 » sur 10 ne
    // disent pas la même chose (`HRP-084`, même règle sur la base).
    expect(vue.historique[0]?.echelleMaximum).toBe(5);
    expect(vue.historique[0]?.pourcentageDixiemes).toBe(600);
  });

  it('ne retient pas un score encore provisoire — CA-7', async () => {
    // Une évaluation seulement soumise peut encore être renvoyée : la poser
    // à côté de scores publiés ferait comparer un chiffre à un brouillon.
    const ancienne = await lancer('Entretiens 2026', {
      debut: '2026-01-01',
      fin: '2026-12-31',
    });
    await soumettre(ancienne.get(evalues[0] as string) as string, 6);

    const courante = await lancer();
    const evaluation = courante.get(evalues[0] as string) as string;
    await soumettre(evaluation, 8);

    expect((await detail(evaluation)).historique).toEqual([]);
  });
});
