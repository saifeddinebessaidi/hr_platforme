import { Test } from '@nestjs/testing';
import {
  NOTIFICATION_TYPES,
  ROLES,
  type EvaluationSansEvaluateur,
  type FicheEvaluation,
  type FileEvaluations,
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
import { DepartsWorker } from '../employes/departs.worker';
import { EffetsWorker } from '../employes/effets.worker';
import { EmployesService } from '../employes/employes.service';
import { PrismaService } from '../prisma/prisma.service';
import { CampagneService } from './campagne.service';
import { ModeleEvaluationService } from './modele.service';
import { TENANT_A, resetDatabase, seedTenants, viderLesEvaluations } from '../../test/db';
import { avecApprobation } from '../../test/changements';

/**
 * Réaffectation des évaluations en cas de changement de manager (HRP-088,
 * `RG-EVA-07`, `TST-018`).
 *
 * **Tout part du geste réel**, c'est-à-dire d'un `PATCH /employes/:id` qui
 * change le rattachement : la règle ne vaut que si elle se déclenche depuis
 * l'écran des RH, et l'éprouver en appelant le service de performance aurait
 * éprouvé la règle sans son déclencheur — exactement ce que `HRP-073` a dû
 * corriger après coup sur les documents.
 *
 * Le **second chemin** du lien manager — l'effet différé de `HRP-043`, qui
 * l'applique au jour dit — a son propre test, pour la même raison : une
 * promotion décidée en mars et une promotion datée d'avril ne doivent pas se
 * comporter différemment.
 */
describe('Réaffectation d’une évaluation', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;
  let effets: EffetsWorker;
  let departs: DepartsWorker;
  let employes: EmployesService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const NOTE = 'Arrivé en cours de période, je confirme les constats.';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieAncien = '';
  let cookieNouveau = '';
  let cookieRh = '';
  let cookieApprobateur = '';
  let modeleId = '';
  let site = '';
  let departement = '';
  let ancienManager = '';
  let nouveauManager = '';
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

  /** Lance une campagne et rend l'évaluation de l'évalué. */
  const lancer = async (): Promise<{ campagneId: string; evaluationId: string }> => {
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

    const evaluation = await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.findFirstOrThrow({
        where: { employeeId: evalueId },
        select: { id: true },
      }),
    );
    return { campagneId: campagne.id, evaluationId: evaluation.id };
  };

  const fiche = async (cookie: string, evaluationId: string): Promise<FicheEvaluation> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationId}`))
        .set('Cookie', cookie)
        .expect(200)
    ).body as FicheEvaluation;

  /** Écrit un brouillon au nom de l'ancien manager. */
  const rediger = async (evaluationId: string, note = 8): Promise<void> => {
    const courante = await fiche(cookieAncien, evaluationId);
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookieAncien)
      .send({
        version: courante.version,
        reponses: courante.criteres.map((critere) => ({
          critereId: critere.id,
          note,
          commentaire: 'Observation de l’ancien manager.',
        })),
      })
      .expect(200);
  };

  const soumettre = async (evaluationId: string): Promise<void> => {
    await rediger(evaluationId);
    const notee = await fiche(cookieAncien, evaluationId);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/soumettre`))
      .set('Cookie', cookieAncien)
      .send({ version: notee.version })
      .expect(201);
  };

  /** Le geste réel : les RH changent le rattachement. */
  // Quatre yeux : la mutation demandée par les RH est approuvée par un
  // second compte RH avant d'être appliquée.
  const rattacher = (managerId: string | null, corps: object = {}) =>
    avecApprobation(
      app,
      request(app.getHttpServer())
        .patch(url(`/employes/${evalueId}`))
        .set('Cookie', cookieRh)
        .send({ managerId, ...corps }),
      () => cookieApprobateur,
    );

  const enBase = (evaluationId: string) =>
    runWithoutTenant('lecture d’état (test)', () =>
      prisma.db.evaluation.findFirstOrThrow({
        where: { id: evaluationId },
        select: { status: true, evaluatorId: true, lastEditorId: true, scoreHundredths: true },
      }),
    );

  const entrees = (evaluationId: string, action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluationId, action },
        orderBy: { occurredAt: 'asc' },
        select: { before: true, after: true, reason: true },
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
    effets = module.get(EffetsWorker);
    departs = module.get(DepartsWorker);
    employes = module.get(EmployesService);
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

    const ancien = await compte('ancien@a.tn', ROLES.MANAGER);
    const nouveau = await compte('nouveau@a.tn', ROLES.MANAGER);
    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const approbateur = await compte('rh2@a.tn', ROLES.HR_MANAGER);
    const salarie = await compte('evalue@a.tn', ROLES.EMPLOYEE);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieAncien = await cookie(ancien);
    cookieNouveau = await cookie(nouveau);
    cookieRh = await cookie(rh);
    cookieApprobateur = await cookie(approbateur);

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

    ancienManager = await dossier('M-001', { userId: ancien });
    nouveauManager = await dossier('M-002', { userId: nouveau });
    await dossier('RH-001', { userId: rh });
    evalueId = await dossier('E-001', { managerId: ancienManager, userId: salarie });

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
      // Une évaluation annulée ne revient pas en arrière — c'est précisément
      // ce que ce ticket lui demande —, et ses réponses ne s'effacent donc
      // pas par la porte ordinaire : le réamorçage emprunte celle de la
      // purge, comme pour le journal d'audit.
      await viderLesEvaluations(prisma);
      await prisma.db.evaluationCampaign.deleteMany({});
      // L'historique professionnel est en **ajout seul** (`HRP-043`) : on ne
      // l'efface pas, on sort ses entrées de la sélection de la tâche des
      // effets différés, exactement comme une correction le ferait.
      await prisma.db.employeeHistory.updateMany({
        where: { appliedAt: null, correctedAt: null },
        data: { correctedAt: new Date(), correctionReason: 'réamorçage (test)' },
      });
      await prisma.db.employee.update({
        where: { id: evalueId },
        data: { managerId: ancienManager, status: 'ACTIVE', departureDate: null },
      });
    });
  });

  // -------------------------------------------------------------------------
  // CA-1, TST-018 — l'évaluation non soumise suit le rattachement
  // -------------------------------------------------------------------------

  it('réaffecte une évaluation non soumise au nouveau manager — CA-1, TST-018', async () => {
    const { evaluationId } = await lancer();
    expect((await enBase(evaluationId)).evaluatorId).toBe(ancienManager);

    await rattacher(nouveauManager).expect(200);

    expect((await enBase(evaluationId)).evaluatorId).toBe(nouveauManager);

    // Elle est **dans sa file**, et plus dans celle de l'ancien : c'est la
    // seule vérification qui dise que le geste a servi à quelque chose.
    const sienne = (
      await request(app.getHttpServer())
        .get(url('/performance/evaluations'))
        .set('Cookie', cookieNouveau)
        .expect(200)
    ).body as FileEvaluations;
    expect(sienne.evaluations.map((ligne) => ligne.id)).toEqual([evaluationId]);

    await request(app.getHttpServer())
      .get(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookieAncien)
      .expect(404);
  });

  it('prévient le nouvel évaluateur — CA-1', async () => {
    const { evaluationId } = await lancer();
    await rattacher(nouveauManager).expect(200);

    const envoyees = await runWithoutTenant('lecture des notifications (test)', () =>
      prisma.db.notification.findMany({
        where: { type: NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_REAFFECTEE },
        select: { resourceId: true, recipientUserId: true },
      }),
    );
    expect(envoyees).toHaveLength(1);
    expect(envoyees[0]?.resourceId).toBe(evaluationId);
  });

  it('consigne la réaffectation avec l’ancien et le nouvel évaluateur — DoD', async () => {
    const { evaluationId } = await lancer();
    await rattacher(nouveauManager).expect(200);

    const [entree] = await entrees(evaluationId, AUDIT_ACTIONS.REAFFECTER);
    expect(entree?.before).toMatchObject({ evaluateurId: ancienManager });
    expect(entree?.after).toMatchObject({ evaluateurId: nouveauManager, sansEvaluateur: false });
  });

  /**
   * Le rattachement n'a pas bougé : rien ne doit être écrit. Une entrée
   * « réaffecté » devant une écriture nulle ferait croire à un geste
   * (`HRP-039`, même règle).
   */
  it('n’écrit rien quand le manager ne change pas', async () => {
    const { evaluationId } = await lancer();
    await rattacher(ancienManager).expect(200);

    expect(await entrees(evaluationId, AUDIT_ACTIONS.REAFFECTER)).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // CA-3 — le brouillon est conservé, et son auteur nommé
  // -------------------------------------------------------------------------

  it('conserve le brouillon et nomme son auteur — CA-3', async () => {
    const { evaluationId } = await lancer();
    await rediger(evaluationId, 8);

    await rattacher(nouveauManager).expect(200);

    const reprise = await fiche(cookieNouveau, evaluationId);
    expect(reprise.criteres[0]?.note).toBe(8);
    expect(reprise.criteres[0]?.commentaire).toBe('Observation de l’ancien manager.');
    expect(reprise.statut).toBe('BROUILLON');
    expect(reprise.brouillonDe).toEqual({ id: ancienManager, nom: 'Témoin M-001' });
    expect(reprise.saisie.modifiable).toBe(true);
  });

  /**
   * Sur sa propre saisie, personne n'est nommé : « rédigé par vous »
   * n'apprendrait rien et ferait croire à une reprise.
   */
  it('ne nomme personne sur sa propre saisie — CA-3', async () => {
    const { evaluationId } = await lancer();
    await rediger(evaluationId);

    expect((await fiche(cookieAncien, evaluationId)).brouillonDe).toBeNull();
  });

  // -------------------------------------------------------------------------
  // CA-2, CA-6 — la copie rendue reste celle de son auteur
  // -------------------------------------------------------------------------

  it('laisse une évaluation soumise à son auteur — CA-2, TST-018', async () => {
    const { evaluationId } = await lancer();
    await soumettre(evaluationId);
    const fige = (await enBase(evaluationId)).scoreHundredths;

    await rattacher(nouveauManager).expect(200);

    const apres = await enBase(evaluationId);
    expect(apres.evaluatorId).toBe(ancienManager);
    expect(apres.status).toBe('SUBMITTED');
    // Le score figé à la soumission ne bouge pas : la copie est la même.
    expect(apres.scoreHundredths).toBe(fige);
    expect(await entrees(evaluationId, AUDIT_ACTIONS.REAFFECTER)).toHaveLength(0);
  });

  it('ouvre la note complémentaire au successeur — CA-2, CA-6', async () => {
    const { evaluationId } = await lancer();
    await soumettre(evaluationId);
    await rattacher(nouveauManager).expect(200);

    const vue = await fiche(cookieNouveau, evaluationId);
    expect(vue.peutAnnoter).toBe(true);
    expect(vue.saisie.modifiable).toBe(false);

    const apres = (
      await request(app.getHttpServer())
        .post(url(`/performance/evaluations/${evaluationId}/notes`))
        .set('Cookie', cookieNouveau)
        .send({ contenu: NOTE })
        .expect(201)
    ).body as FicheEvaluation;

    // `CA-6` — distincte de l'évaluation, avec son auteur et sa date.
    expect(apres.notes).toHaveLength(1);
    expect(apres.notes[0]?.contenu).toBe(NOTE);
    expect(apres.notes[0]?.auteur).toEqual({ id: nouveauManager, nom: 'Témoin M-002' });
    expect(Date.parse(apres.notes[0]?.ajouteeLe ?? '')).not.toBeNaN();
    // La copie n'a pas changé : la note s'ajoute à côté.
    expect(apres.criteres[0]?.note).toBe(8);
    expect(apres.statut).toBe('SOUMISE');

    const [trace] = await entrees(evaluationId, AUDIT_ACTIONS.ANNOTER);
    expect(trace?.after).toMatchObject({ statut: 'SOUMISE' });
  });

  /**
   * L'évaluateur d'origine ne continue pas d'écrire par cette porte : la
   * correction d'une copie rendue passe par une réouverture (`HRP-087`), qui
   * laisse un motif.
   */
  it('refuse la note à l’évaluateur d’origine — CA-2', async () => {
    const { evaluationId } = await lancer();
    await soumettre(evaluationId);
    await rattacher(nouveauManager).expect(200);

    const refus = await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/notes`))
      .set('Cookie', cookieAncien)
      .send({ contenu: NOTE })
      .expect(409);
    expect(refus.body.details?.[0]?.rule).toBe('evaluation-note-sans-objet');
  });

  it('refuse la note sur une évaluation qui n’est pas rendue — CA-2', async () => {
    const { evaluationId } = await lancer();
    await rattacher(nouveauManager).expect(200);

    // Elle lui a été **réaffectée** : il la rédige, il ne l'annote pas.
    expect((await fiche(cookieNouveau, evaluationId)).peutAnnoter).toBe(false);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/notes`))
      .set('Cookie', cookieNouveau)
      .send({ contenu: NOTE })
      .expect(409);
  });

  /** `RG-EVA-02` reste absolue : la base la refuse aussi (`HRP-085`). */
  it('refuse en base une note signée par l’évalué — RG-EVA-02', async () => {
    const { evaluationId } = await lancer();
    await soumettre(evaluationId);

    await expect(
      runWithTenant(TENANT_A, () =>
        prisma.db.evaluationNote.create({
          data: {
            tenantId: TENANT_A,
            evaluationId,
            authorId: evalueId,
            content: NOTE,
          },
        }),
      ),
    ).rejects.toThrow();
  });

  /** En ajout seul, comme le journal d'audit (`HRP-026`). */
  it('refuse en base la modification d’une note — CA-6', async () => {
    const { evaluationId } = await lancer();
    await soumettre(evaluationId);
    await rattacher(nouveauManager).expect(200);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/notes`))
      .set('Cookie', cookieNouveau)
      .send({ contenu: NOTE })
      .expect(201);

    await expect(
      runWithoutTenant('écriture refusée (test)', () =>
        prisma.db.evaluationNote.updateMany({ where: { evaluationId }, data: { content: 'x' } }),
      ),
    ).rejects.toThrow();
  });

  // -------------------------------------------------------------------------
  // CA-4 — une évaluation finalisée ne bouge pas
  // -------------------------------------------------------------------------

  it('ne touche pas à une évaluation finalisée — CA-4', async () => {
    const { evaluationId } = await lancer();
    await soumettre(evaluationId);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/finaliser`))
      .set('Cookie', cookieRh)
      .expect(201);

    await rattacher(nouveauManager).expect(200);

    const apres = await enBase(evaluationId);
    expect(apres.status).toBe('FINALIZED');
    expect(apres.evaluatorId).toBe(ancienManager);
    expect(await entrees(evaluationId, AUDIT_ACTIONS.REAFFECTER)).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // CA-5 — l'évaluation sans évaluateur est signalée, jamais supprimée
  // -------------------------------------------------------------------------

  it('signale l’évaluation sans évaluateur plutôt que de la supprimer — CA-5', async () => {
    const { campagneId, evaluationId } = await lancer();
    await rediger(evaluationId);

    await rattacher(null).expect(200);

    const apres = await enBase(evaluationId);
    expect(apres.evaluatorId).toBeNull();
    expect(apres.status).toBe('DRAFT');

    const signalees = (
      await request(app.getHttpServer())
        .get(url(`/performance/campagnes/${campagneId}/sans-evaluateur`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as EvaluationSansEvaluateur[];

    expect(signalees).toHaveLength(1);
    expect(signalees[0]).toMatchObject({
      id: evaluationId,
      employeId: evalueId,
      statut: 'BROUILLON',
      ancienEvaluateur: 'Témoin M-001',
    });

    // Et le brouillon est toujours là : rien n'a été perdu.
    const [entree] = await entrees(evaluationId, AUDIT_ACTIONS.REAFFECTER);
    expect(entree?.after).toMatchObject({ sansEvaluateur: true });
  });

  // -------------------------------------------------------------------------
  // CA-7 — le départ de l'évalué annule son évaluation
  // -------------------------------------------------------------------------

  it('annule l’évaluation d’un employé parti, avec son motif — CA-7', async () => {
    const { evaluationId } = await lancer();
    await rediger(evaluationId);

    // Il n'existe pas d'endpoint de changement de statut (`HRP-036`) : le
    // geste passe par le service, qui est le chemin réel des RH et de
    // l'import CSV.
    await runWithTenant(TENANT_A, () =>
      employes.changerStatut(evalueId, {
        statut: 'LEFT',
        dateSortie: '2028-02-15',
        motif: 'Démission reçue le 3 janvier',
      }),
    );

    expect((await enBase(evaluationId)).status).toBe('CANCELLED');

    const [entree] = await entrees(evaluationId, AUDIT_ACTIONS.ANNULER);
    expect(entree?.before).toMatchObject({ statut: 'BROUILLON' });
    expect(entree?.after).toMatchObject({ statut: 'ANNULEE' });
    expect(entree?.reason).toBe('evaluation-evalue-parti');

    // Rien n'est supprimé : le brouillon reste lisible, la saisie est close
    // et le motif affiché n'invite pas à demander une réouverture.
    const vue = await fiche(cookieAncien, evaluationId);
    expect(vue.criteres[0]?.note).toBe(8);
    expect(vue.saisie).toEqual({ modifiable: false, motif: 'ANNULEE' });
  });

  it('laisse une évaluation finalisée intacte au départ — CA-7', async () => {
    const { evaluationId } = await lancer();
    await soumettre(evaluationId);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/finaliser`))
      .set('Cookie', cookieRh)
      .expect(201);

    await runWithTenant(TENANT_A, () =>
      employes.changerStatut(evalueId, { statut: 'LEFT', dateSortie: '2028-02-15' }),
    );

    expect((await enBase(evaluationId)).status).toBe('FINALIZED');
  });

  /**
   * Le **second chemin** du départ : la tâche quotidienne qui l'applique à sa
   * date (`HRP-038`). Comme pour le lien manager, les deux passent par le
   * même diffuseur — un départ saisi d'avance et un départ enregistré à la
   * main ne doivent pas laisser des évaluations dans des états différents.
   */
  it('annule aussi par la tâche des départs — HRP-038, CA-7', async () => {
    const { evaluationId } = await lancer();

    await runWithTenant(TENANT_A, () =>
      employes.changerStatut(evalueId, { statut: 'NOTICE', dateSortie: '2028-02-15' }),
    );
    // Un préavis n'annule rien : la personne travaille encore.
    expect((await enBase(evaluationId)).status).toBe('TODO');

    await departs.traiterLesDepartsEchus(new Date('2028-02-15T09:00:00.000Z'));

    expect((await enBase(evaluationId)).status).toBe('CANCELLED');
  });

  // -------------------------------------------------------------------------
  // Le second chemin : l'effet différé de HRP-043
  // -------------------------------------------------------------------------

  /**
   * Une mutation datée ne réaffecte **rien le jour de la saisie** et
   * réaffecte **tout le jour dit**. Sans ce test, une promotion décidée en
   * mars et la même datée d'avril se comporteraient différemment, et la
   * différence ne se verrait que des mois plus tard.
   */
  it('réaffecte aussi par l’effet différé — HRP-043, CA-1', async () => {
    const { evaluationId } = await lancer();

    await rattacher(nouveauManager, { dateEffet: '2028-03-01' }).expect(200);
    expect((await enBase(evaluationId)).evaluatorId).toBe(ancienManager);

    await effets.appliquerLesEffetsEchus(new Date('2028-03-01T09:00:00.000Z'));

    expect((await enBase(evaluationId)).evaluatorId).toBe(nouveauManager);
    const [entree] = await entrees(evaluationId, AUDIT_ACTIONS.REAFFECTER);
    expect(entree?.after).toMatchObject({ evaluateurId: nouveauManager });
  });
});
