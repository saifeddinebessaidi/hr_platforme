import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import {
  NOTIFICATION_TYPES,
  REFUS_CALIBRATION,
  ROLES,
  type CopieAValider,
  type FicheEvaluation,
  type MesEvaluations,
  type MonEvaluationOuverte,
  type ScoreEvaluation,
  type SessionCalibrationCreee,
  type SessionCalibrationDetail,
  type SessionCalibrationResume,
  type ValidationAttendue,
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
import { flushAuditEvents } from '../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { CampagneService } from './campagne.service';
import { ModeleEvaluationService } from './modele.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Validation N+2 et calibration entre managers (`HRP-135`, `EXI-PER-11`,
 * `RG-EVA-06`, `CA-1` à `CA-9`).
 *
 * Tout passe par le **contrôleur**, cookie de session compris : la relation
 * au N+2 et au participant est dans le `where` (`HRP-081`), et l'éprouver en
 * appelant le service aurait éprouvé le mauvais chemin (`HRP-080`).
 *
 * L'organisation de test :
 *
 * ```
 * N2 ── M ── E1 (compte), E2, RH (le responsable RH est lui-même évalué)
 * M2 ── E3                         (M2 sans manager : repli RH, CA-2)
 * N2b (sans compte) ── M4 ── E4    (N+2 sans compte utilisable : repli RH)
 * M3                               (manager sans aucune relation)
 * RH2                              (responsable RH sans dossier)
 * ```
 *
 * Chaque test lance **sa propre campagne** : l'instantané de la validation
 * N+2 est pris au lancement (`CA-8`), si bien que l'ordre des réglages et des
 * lancements est ce qu'on éprouve.
 */
describe('Validation N+2 et calibration (HRP-135)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const MOTIF = 'La copie doit être reprise sur les objectifs du second semestre.';
  const JUSTIFICATION = 'Sévérité plus forte que la moyenne des managers réunis en séance.';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let modeleId = '';
  let site = '';
  let departement = '';

  const comptes: Record<string, string> = {};
  const cookies: Record<string, string> = {};
  const dossiers: Record<string, string> = {};

  let numeroCampagne = 0;

  const regle = (corps: unknown): string | undefined =>
    (corps as { details?: { rule?: string }[] }).details?.[0]?.rule;

  const dossier = async (
    matricule: string,
    options: { managerId?: string | undefined; userId?: string | undefined } = {},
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

  /** Règle les deux drapeaux d'entreprise par l'API (`CA-8`). */
  const regler = async (validationN2: boolean, calibration: boolean): Promise<void> => {
    await request(app.getHttpServer())
      .put(url('/performance/parametres'))
      .set('Cookie', cookies.rh ?? '')
      .send({ validationN2, calibration })
      .expect(200);
  };

  /** Lance une campagne neuve et rend l'identifiant de l'évaluation de chaque dossier. */
  const lancer = async (): Promise<{ campagneId: string; ev: (cle: string) => string }> => {
    numeroCampagne += 1;
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom: `Entretiens ${numeroCampagne}`,
        modeleId,
        periodeDebut: '2027-01-01',
        periodeFin: '2027-12-31',
        ouvertureLe: '2028-01-05',
        clotureLe: '2028-01-31',
        criteres: {} as never,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    const lignes = await runWithoutTenant('lecture des évaluations (test)', () =>
      prisma.db.evaluation.findMany({
        where: { campaignId: campagne.id },
        select: { id: true, employeeId: true },
      }),
    );
    const parDossier = new Map(lignes.map((l) => [l.employeeId, l.id]));
    return {
      campagneId: campagne.id,
      ev: (cle: string) => {
        const id = parDossier.get(dossiers[cle] ?? '');
        if (!id) throw new Error(`aucune évaluation pour ${cle}`);
        return id;
      },
    };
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

  /** Note la grille à 4/5 puis soumet, sous le cookie de l'évaluateur. */
  const soumettre = async (cookie: string, evaluationId: string): Promise<void> => {
    const courante = await fiche(cookie, evaluationId);
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookie)
      .send({
        version: courante.version,
        reponses: courante.criteres.map((critere) => ({ critereId: critere.id, note: 8 })),
      })
      .expect(200);
    const notee = await fiche(cookie, evaluationId);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/soumettre`))
      .set('Cookie', cookie)
      .send({ version: notee.version })
      .expect(201);
  };

  const finaliser = (evaluationId: string) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/finaliser`))
      .set('Cookie', cookies.rh ?? '');

  const get = (cookie: string, chemin: string) =>
    request(app.getHttpServer()).get(url(chemin)).set('Cookie', cookie);

  const post = (cookie: string, chemin: string, corps: object = {}) =>
    request(app.getHttpServer()).post(url(chemin)).set('Cookie', cookie).send(corps);

  const enBase = async (evaluationId: string) =>
    runWithoutTenant('lecture d’état (test)', () =>
      prisma.db.evaluation.findFirstOrThrow({
        where: { id: evaluationId },
        select: {
          status: true,
          reviewSource: true,
          reviewerId: true,
          reviewedAt: true,
          reviewedByUserId: true,
          scoreHundredths: true,
        },
      }),
    );

  const journal = async (resourceId: string, action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId, action },
        select: { before: true, after: true, actorUserId: true, reason: true },
      }),
    );
  };

  const notifies = async (type: string, resourceId: string): Promise<string[]> =>
    (
      await runWithoutTenant('lecture des notifications (test)', () =>
        prisma.db.notification.findMany({
          where: { type, resourceId },
          select: { recipientUserId: true },
        }),
      )
    )
      .map((n) => n.recipientUserId)
      .sort();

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

    const compte = async (cle: string, role: string) => {
      const id = (
        await auth.createUser({ tenantId: TENANT_A, email: `${cle}@a.tn`, password: MOT_DE_PASSE })
      ).id;
      await runWithTenant(TENANT_A, () => attributions.assignSystemRole(id, role));
      comptes[cle] = id;
      cookies[cle] = `hrp_session=${(await auth.ouvrirSession(id)).token}`;
      return id;
    };

    await compte('n2', ROLES.MANAGER);
    await compte('m', ROLES.MANAGER);
    await compte('m2', ROLES.MANAGER);
    await compte('m3', ROLES.MANAGER);
    await compte('m4', ROLES.MANAGER);
    await compte('rh', ROLES.HR_MANAGER);
    await compte('rh2', ROLES.HR_MANAGER);
    await compte('e1', ROLES.EMPLOYEE);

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

    dossiers.n2 = await dossier('N2-001', { userId: comptes.n2 });
    dossiers.m = await dossier('M-001', { managerId: dossiers.n2, userId: comptes.m });
    dossiers.e1 = await dossier('E-001', { managerId: dossiers.m, userId: comptes.e1 });
    dossiers.e2 = await dossier('E-002', { managerId: dossiers.m });
    dossiers.rh = await dossier('RH-001', { managerId: dossiers.m, userId: comptes.rh });
    dossiers.m2 = await dossier('M-002', { userId: comptes.m2 });
    dossiers.e3 = await dossier('E-003', { managerId: dossiers.m2 });
    dossiers.n2b = await dossier('N2-002');
    dossiers.m4 = await dossier('M-004', { managerId: dossiers.n2b, userId: comptes.m4 });
    dossiers.e4 = await dossier('E-004', { managerId: dossiers.m4 });
    dossiers.m3 = await dossier('M-003', { userId: comptes.m3 });

    const grille = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille 2027',
        echelle: { minimum: 1, maximum: 5, pas: 'DEMI_POINT' },
        criteres: [{ libelle: 'Qualité', ponderation: 10_000, ordre: 0, obligatoire: true }],
      }),
    );
    modeleId = (await runWithTenant(TENANT_A, () => modeles.publier(grille.id))).id;
  }, 60_000);

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Paramètres d'entreprise — CA-8
  // -------------------------------------------------------------------------

  describe('Paramètres — CA-8', () => {
    it('sont désactivés par défaut, et le circuit de R1 reste inchangé', async () => {
      const lus = await get(cookies.rh ?? '', '/performance/parametres').expect(200);
      expect(lus.body).toEqual({ validationN2: false, calibration: false });

      const { ev } = await lancer();
      await soumettre(cookies.m ?? '', ev('e2'));

      // Aucune trace de l'étape sur la copie, et la finalisation passe.
      const copie = await enBase(ev('e2'));
      expect(copie.reviewSource).toBeNull();
      expect(copie.reviewerId).toBeNull();
      await finaliser(ev('e2')).expect(201);

      // Rien n'attend le N+2.
      const file = await get(cookies.n2 ?? '', '/performance/validations').expect(200);
      expect(file.body).toEqual([]);
      expect(await notifies(NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_A_VALIDER, ev('e2'))).toEqual(
        [],
      );
    });

    it('consigne un changement, et rien quand rien ne change (HRP-039)', async () => {
      await regler(true, false);
      expect(await journal(TENANT_A, AUDIT_ACTIONS.CONFIGURER_EVALUATION)).toEqual([
        expect.objectContaining({
          before: { validationN2: false, calibration: false },
          after: { validationN2: true, calibration: false },
          actorUserId: comptes.rh,
        }),
      ]);

      await regler(true, false);
      expect(await journal(TENANT_A, AUDIT_ACTIONS.CONFIGURER_EVALUATION)).toHaveLength(1);

      await regler(false, false);
    });

    it('refuse l’écriture à qui ne configure pas les campagnes, et un champ inconnu', async () => {
      await request(app.getHttpServer())
        .put(url('/performance/parametres'))
        .set('Cookie', cookies.e1 ?? '')
        .send({ validationN2: true, calibration: true })
        .expect(403);
      await request(app.getHttpServer())
        .put(url('/performance/parametres'))
        .set('Cookie', cookies.rh ?? '')
        .send({ validationN2: true, calibration: true, distributionForcee: true })
        .expect(422);
    });
  });

  // -------------------------------------------------------------------------
  // Validation N+2 — CA-1, CA-2
  // -------------------------------------------------------------------------

  describe('Validation N+2', () => {
    it('le réglage est un instantané pris au lancement — CA-8', async () => {
      const { ev } = await lancer(); // lancée désactivée
      await regler(true, false);
      await soumettre(cookies.m ?? '', ev('e1'));
      expect((await enBase(ev('e1'))).reviewSource).toBeNull();
      await finaliser(ev('e1')).expect(201);
      await regler(false, false);
    });

    it('la copie passe au manager du manager avant finalisation — CA-1', async () => {
      await regler(true, false);
      const { ev } = await lancer();
      await regler(false, false);
      const e1 = ev('e1');
      await soumettre(cookies.m ?? '', e1);

      const copie = await enBase(e1);
      expect(copie).toMatchObject({
        status: 'SUBMITTED',
        reviewSource: 'N2',
        reviewerId: dossiers.n2,
        reviewedAt: null,
      });
      expect(await notifies(NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_A_VALIDER, e1)).toEqual([
        comptes.n2,
      ]);

      // La finalisation attend la validation.
      const refus = await finaliser(e1).expect(409);
      expect(regle(refus.body)).toBe(REFUS_CALIBRATION.VALIDATION_ATTENDUE);

      // La file du N+2 la porte ; celle des RH non — elle n'est pas confiée aux RH.
      const file = (await get(cookies.n2 ?? '', '/performance/validations').expect(200))
        .body as ValidationAttendue[];
      expect(file.map((l) => l.evaluationId)).toContain(e1);
      expect(file.find((l) => l.evaluationId === e1)).toMatchObject({
        source: 'N2',
        scoreCentiemes: 400,
        echelle: { min: 1, max: 5 },
        evaluateur: { id: dossiers.m },
      });
      const fileRh = (await get(cookies.rh ?? '', '/performance/validations').expect(200))
        .body as ValidationAttendue[];
      expect(fileRh.map((l) => l.evaluationId)).not.toContain(e1);

      // Le N+2 relit la copie sur son propre écran.
      const lue = (await get(cookies.n2 ?? '', `/performance/validations/${e1}`).expect(200))
        .body as CopieAValider;
      expect(lue.attendue.evaluationId).toBe(e1);
      expect(lue.score.scoreCentiemes).toBe(400);

      // Valider ouvre la porte des RH, une fois.
      const decision = await post(cookies.n2 ?? '', `/performance/validations/${e1}`, {
        decision: 'VALIDER',
      }).expect(200);
      expect(decision.body).toMatchObject({ evaluationId: e1, decision: 'VALIDER' });
      expect((decision.body as { valideeLe: string | null }).valideeLe).not.toBeNull();
      expect(await enBase(e1)).toMatchObject({ reviewedByUserId: comptes.n2 });
      expect(await journal(e1, AUDIT_ACTIONS.VALIDER_EVALUATION)).toEqual([
        expect.objectContaining({ actorUserId: comptes.n2, before: null }),
      ]);

      const deuxieme = await post(cookies.n2 ?? '', `/performance/validations/${e1}`, {
        decision: 'VALIDER',
      }).expect(409);
      expect(regle(deuxieme.body)).toBe(REFUS_CALIBRATION.DEJA_VALIDEE);

      // Validée, elle quitte la file et sa relecture.
      const apres = (await get(cookies.n2 ?? '', '/performance/validations').expect(200))
        .body as ValidationAttendue[];
      expect(apres.map((l) => l.evaluationId)).not.toContain(e1);
      await get(cookies.n2 ?? '', `/performance/validations/${e1}`).expect(404);

      await finaliser(e1).expect(201);
    });

    it('un manager sans N+2 renvoie la copie aux RH comme population — CA-2', async () => {
      await regler(true, false);
      const { ev } = await lancer();
      await regler(false, false);
      const e3 = ev('e3');
      await soumettre(cookies.m2 ?? '', e3);

      expect(await enBase(e3)).toMatchObject({ reviewSource: 'HR', reviewerId: null });
      // Les deux responsables RH, et personne d'autre : la population.
      expect(await notifies(NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_A_VALIDER, e3)).toEqual(
        [comptes.rh, comptes.rh2].sort(),
      );

      const fileRh = (await get(cookies.rh ?? '', '/performance/validations').expect(200))
        .body as ValidationAttendue[];
      expect(fileRh.find((l) => l.evaluationId === e3)).toMatchObject({ source: 'RH' });
      // Un responsable RH sans dossier la voit aussi.
      const fileRh2 = (await get(cookies.rh2 ?? '', '/performance/validations').expect(200))
        .body as ValidationAttendue[];
      expect(fileRh2.map((l) => l.evaluationId)).toContain(e3);
      // Le N+2 d'un autre service, non.
      const fileN2 = (await get(cookies.n2 ?? '', '/performance/validations').expect(200))
        .body as ValidationAttendue[];
      expect(fileN2.map((l) => l.evaluationId)).not.toContain(e3);

      await get(cookies.rh2 ?? '', `/performance/validations/${e3}`).expect(200);
      await post(cookies.rh2 ?? '', `/performance/validations/${e3}`, {
        decision: 'VALIDER',
      }).expect(200);
      expect(await enBase(e3)).toMatchObject({ reviewedByUserId: comptes.rh2 });
      await finaliser(e3).expect(201);
    });

    it('un N+2 sans compte utilisable laisse la copie aux RH — CA-2', async () => {
      await regler(true, false);
      const { ev } = await lancer();
      await regler(false, false);
      await soumettre(cookies.m4 ?? '', ev('e4'));
      expect(await enBase(ev('e4'))).toMatchObject({ reviewSource: 'HR', reviewerId: null });
    });

    it('nul ne valide sa propre copie : 403 consigné à l’évalué et à l’évaluateur, 404 à un tiers (RG-EVA-02)', async () => {
      await regler(true, false);
      const { ev } = await lancer();
      await regler(false, false);
      // La copie du responsable RH, rédigée par M et confiée à N2.
      const copieRh = ev('rh');
      await soumettre(cookies.m ?? '', copieRh);
      expect(await enBase(copieRh)).toMatchObject({ reviewSource: 'N2' });

      const parEvalue = await get(cookies.rh ?? '', `/performance/validations/${copieRh}`).expect(
        403,
      );
      expect(regle(parEvalue.body)).toBe(REFUS_CALIBRATION.PROPRE_EVALUATION);
      const parEvaluateur = await post(cookies.m ?? '', `/performance/validations/${copieRh}`, {
        decision: 'VALIDER',
      }).expect(403);
      expect(regle(parEvaluateur.body)).toBe(REFUS_CALIBRATION.PROPRE_EVALUATION);

      const tentatives = await journal(copieRh, AUDIT_ACTIONS.SAISIE_REFUSEE);
      expect(tentatives.map((t) => t.actorUserId).sort()).toEqual([comptes.m, comptes.rh].sort());

      // Un tiers ne lit pas la copie : 404, sans trace.
      await get(cookies.m3 ?? '', `/performance/validations/${copieRh}`).expect(404);
      await post(cookies.m3 ?? '', `/performance/validations/${copieRh}`, {
        decision: 'VALIDER',
      }).expect(404);
      await get(cookies.rh2 ?? '', `/performance/validations/${copieRh}`).expect(404);
      await get(cookies.n2 ?? '', `/performance/validations/${randomUUID()}`).expect(404);
      expect(await journal(copieRh, AUDIT_ACTIONS.SAISIE_REFUSEE)).toHaveLength(2);

      // L'évalué sans la permission n'atteint même pas la route.
      await get(cookies.e1 ?? '', '/performance/validations').expect(403);
    });

    it('renvoyer est le pas en arrière de HRP-087, et efface la désignation', async () => {
      await regler(true, false);
      const { ev } = await lancer();
      await regler(false, false);
      const e2 = ev('e2');
      await soumettre(cookies.m ?? '', e2);

      // Motif trop court : refusé par le schéma.
      await post(cookies.n2 ?? '', `/performance/validations/${e2}`, {
        decision: 'RENVOYER',
        motif: 'Trop court',
      }).expect(422);

      const renvoi = await post(cookies.n2 ?? '', `/performance/validations/${e2}`, {
        decision: 'RENVOYER',
        motif: MOTIF,
      }).expect(200);
      expect(renvoi.body).toEqual({ evaluationId: e2, decision: 'RENVOYER', valideeLe: null });

      expect(await enBase(e2)).toMatchObject({
        status: 'DRAFT',
        reviewSource: null,
        reviewerId: null,
      });
      expect(await journal(e2, AUDIT_ACTIONS.RENVOYER)).toHaveLength(1);
      // Hors du circuit, la copie n'est plus à relire.
      await get(cookies.n2 ?? '', `/performance/validations/${e2}`).expect(404);

      // Resoumise, elle est désignée de nouveau.
      await soumettre(cookies.m ?? '', e2);
      expect(await enBase(e2)).toMatchObject({ reviewSource: 'N2', reviewerId: dossiers.n2 });
    });

    it('la clôture de campagne laisse soumises les copies encore attendues', async () => {
      await regler(true, false);
      const { campagneId, ev } = await lancer();
      await regler(false, false);
      await soumettre(cookies.m ?? '', ev('e1'));

      await post(cookies.rh ?? '', `/performance/campagnes/${campagneId}/cloturer`).expect(201);
      expect((await enBase(ev('e1'))).status).toBe('SUBMITTED');
    });
  });

  // -------------------------------------------------------------------------
  // Calibration — CA-3 à CA-7, CA-9
  // -------------------------------------------------------------------------

  describe('Calibration', () => {
    it('refuse d’ouvrir une session tant que la fonction est désactivée — CA-8', async () => {
      const { campagneId } = await lancer();
      const refus = await post(cookies.rh ?? '', '/performance/calibration/sessions', {
        campagneId,
        nom: 'Séance produit',
        evaluateurs: [dossiers.m],
      }).expect(409);
      expect(regle(refus.body)).toBe(REFUS_CALIBRATION.CALIBRATION_DESACTIVEE);
    });

    it('déroule une séance : distribution, inclusion, ajustement tracé, clôture — CA-3 à CA-7, CA-9', async () => {
      await regler(false, true);
      const { campagneId, ev } = await lancer();
      const autre = await lancer();
      const [e1, e2, e3, copieRh] = [ev('e1'), ev('e2'), ev('e3'), ev('rh')];

      await soumettre(cookies.m ?? '', e1);
      await soumettre(cookies.m ?? '', e2);
      await soumettre(cookies.m ?? '', copieRh);
      await finaliser(e2).expect(201);

      const ouvrir = (corps: object) =>
        post(cookies.rh ?? '', '/performance/calibration/sessions', corps);

      // Campagne inconnue → 404 ; managers sans copie soumise → 409.
      await ouvrir({ campagneId: randomUUID(), nom: 'X', evaluateurs: [dossiers.m] }).expect(404);
      const vide = await ouvrir({
        campagneId,
        nom: 'Séance vide',
        evaluateurs: [dossiers.m2],
      }).expect(409);
      expect(regle(vide.body)).toBe(REFUS_CALIBRATION.AUCUNE_EVALUATION);
      // Un manager ne détient pas la porte des RH.
      await post(cookies.m ?? '', '/performance/calibration/sessions', {
        campagneId,
        nom: 'Séance',
        evaluateurs: [dossiers.m],
      }).expect(403);

      // CA-6 — seules les copies soumises entrent ; le reste est compté.
      const creee = (
        await ouvrir({
          campagneId,
          nom: 'Séance produit',
          evaluateurs: [dossiers.m, dossiers.m2],
        }).expect(201)
      ).body as SessionCalibrationCreee;
      const session = creee.session;
      expect(creee.nonIncluses).toEqual({ finalisees: 1, nonSoumises: 1, dejaEnSession: 0 });
      expect(session.copies.map((c) => c.evaluationId).sort()).toEqual([e1, copieRh].sort());
      expect(session.participants.map((p) => p.userId)).toEqual([comptes.m]);
      expect(session.actions).toEqual({ ajuster: true, cloturer: true, inclure: true });
      expect(session.statut).toBe('OUVERTE');
      expect(session.ouvertePar).toBe('rh@a.tn');

      // CA-3 — la distribution par manager et par département, écart à la moyenne.
      expect(session.distribution).toMatchObject({ effectif: 2, moyenneCentiemes: 400 });
      expect(session.distribution.parEvaluateur).toEqual([
        expect.objectContaining({ cle: dossiers.m, effectif: 2, ecartCentiemes: 0 }),
      ]);
      expect(session.distribution.parDepartement).toEqual([
        expect.objectContaining({ cle: departement, libelle: 'Produit', moyenneCentiemes: 400 }),
      ]);

      expect(
        await notifies(NOTIFICATION_TYPES.PERFORMANCE_CALIBRATION_CONVOCATION, session.id),
      ).toEqual([comptes.m]);
      expect(await journal(session.id, AUDIT_ACTIONS.CREER)).toEqual([
        expect.objectContaining({ actorUserId: comptes.rh }),
      ]);

      // Une copie déjà en séance ne s'inscrit pas dans une seconde.
      const deja = await ouvrir({
        campagneId,
        nom: 'Séance bis',
        evaluateurs: [dossiers.m],
      }).expect(409);
      expect(regle(deja.body)).toBe(REFUS_CALIBRATION.AUCUNE_EVALUATION);

      // Listes et lecture, vues des RH.
      const liste = (await get(cookies.rh ?? '', '/performance/calibration/sessions').expect(200))
        .body as SessionCalibrationResume[];
      expect(liste.find((s) => s.id === session.id)).toMatchObject({ evaluations: 2 });
      await get(cookies.rh ?? '', `/performance/calibration/sessions/${randomUUID()}`).expect(404);

      // CA-9 — le participant lit sa séance, sans geste ; un autre manager ne la voit pas.
      await get(cookies.m ?? '', '/performance/calibration/sessions').expect(403);
      const miennes = (
        await get(cookies.m ?? '', '/performance/calibration/mes-sessions').expect(200)
      ).body as SessionCalibrationResume[];
      expect(miennes.map((s) => s.id)).toEqual([session.id]);
      const vue = (
        await get(cookies.m ?? '', `/performance/calibration/mes-sessions/${session.id}`).expect(
          200,
        )
      ).body as SessionCalibrationDetail;
      expect(vue.actions).toEqual({ ajuster: false, cloturer: false, inclure: false });
      expect(vue.copies).toHaveLength(2);
      expect(
        (await get(cookies.m2 ?? '', '/performance/calibration/mes-sessions').expect(200)).body,
      ).toEqual([]);
      await get(cookies.m2 ?? '', `/performance/calibration/mes-sessions/${session.id}`).expect(
        404,
      );

      // Inclusion : CA-6 et ses voisins.
      const inclure = (evaluationId: string) =>
        post(cookies.rh ?? '', `/performance/calibration/sessions/${session.id}/evaluations`, {
          evaluationId,
        });
      expect(regle((await inclure(e2).expect(409)).body)).toBe(
        REFUS_CALIBRATION.EVALUATION_FINALISEE,
      );
      expect(regle((await inclure(e3).expect(409)).body)).toBe(
        REFUS_CALIBRATION.EVALUATION_NON_SOUMISE,
      );
      expect(regle((await inclure(e1).expect(409)).body)).toBe(
        REFUS_CALIBRATION.EVALUATION_DEJA_EN_SESSION,
      );
      expect(regle((await inclure(autre.ev('e1')).expect(409)).body)).toBe(
        REFUS_CALIBRATION.AUTRE_CAMPAGNE,
      );
      await inclure(randomUUID()).expect(404);

      // M2 rend sa copie : elle entre, et M2 devient participant.
      await soumettre(cookies.m2 ?? '', e3);
      const elargie = (await inclure(e3).expect(200)).body as SessionCalibrationDetail;
      expect(elargie.copies).toHaveLength(3);
      expect(elargie.participants.map((p) => p.userId).sort()).toEqual(
        [comptes.m, comptes.m2].sort(),
      );
      expect(await journal(session.id, AUDIT_ACTIONS.INCLURE_CALIBRATION)).toHaveLength(1);
      await get(cookies.m2 ?? '', `/performance/calibration/mes-sessions/${session.id}`).expect(
        200,
      );

      // La base refuse elle aussi une copie arrêtée (CA-6, posé deux fois).
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.calibrationSessionEvaluation.create({
            data: { tenantId: TENANT_A, sessionId: session.id, evaluationId: e2 },
          }),
        ),
      ).rejects.toThrow();

      // Ajustement : les refus.
      const ajuster = (cookie: string, corps: object) =>
        post(cookie, `/performance/calibration/sessions/${session.id}/ajustements`, corps);
      expect(
        regle(
          (
            await ajuster(cookies.rh ?? '', {
              evaluationId: e2,
              scoreCentiemes: 350,
              justification: JUSTIFICATION,
            }).expect(409)
          ).body,
        ),
      ).toBe(REFUS_CALIBRATION.EVALUATION_HORS_SESSION);
      expect(
        regle(
          (
            await ajuster(cookies.rh ?? '', {
              evaluationId: copieRh,
              scoreCentiemes: 450,
              justification: JUSTIFICATION,
            }).expect(403)
          ).body,
        ),
      ).toBe(REFUS_CALIBRATION.PROPRE_EVALUATION);
      expect(
        regle(
          (
            await ajuster(cookies.rh ?? '', {
              evaluationId: e1,
              scoreCentiemes: 600,
              justification: JUSTIFICATION,
            }).expect(422)
          ).body,
        ),
      ).toBe(REFUS_CALIBRATION.SCORE_HORS_ECHELLE);
      expect(
        regle(
          (
            await ajuster(cookies.rh ?? '', {
              evaluationId: e1,
              scoreCentiemes: 400,
              justification: JUSTIFICATION,
            }).expect(422)
          ).body,
        ),
      ).toBe(REFUS_CALIBRATION.SCORE_INCHANGE);
      // CA-4 — la justification est obligatoire.
      await ajuster(cookies.rh ?? '', {
        evaluationId: e1,
        scoreCentiemes: 350,
        justification: 'Trop court',
      }).expect(422);
      expect((await enBase(e1)).scoreHundredths).toBe(400);

      // CA-4 — l'ajustement : avant, après, acteur, session, justification.
      const ajustee = (
        await ajuster(cookies.rh ?? '', {
          evaluationId: e1,
          scoreCentiemes: 350,
          justification: JUSTIFICATION,
        }).expect(200)
      ).body as SessionCalibrationDetail;
      expect(ajustee.copies.find((c) => c.evaluationId === e1)).toMatchObject({
        scoreCentiemes: 350,
        scoreCalculeCentiemes: 400,
        ajustee: true,
      });
      expect(ajustee.ajustementsDetail).toEqual([
        expect.objectContaining({
          evaluationId: e1,
          scoreAvantCentiemes: 400,
          scoreApresCentiemes: 350,
          justification: JUSTIFICATION,
          acteur: 'Témoin RH-001',
        }),
      ]);
      expect(await journal(e1, AUDIT_ACTIONS.AJUSTER_SCORE)).toEqual([
        expect.objectContaining({
          before: { scoreCentiemes: 400 },
          after: { scoreCentiemes: 350, sessionId: session.id },
          actorUserId: comptes.rh,
          reason: JUSTIFICATION,
        }),
      ]);

      // Un second ajustement, par un responsable RH sans dossier : le score
      // calculé reste l'« avant » du premier.
      const reprise = (
        await ajuster(cookies.rh2 ?? '', {
          evaluationId: e1,
          scoreCentiemes: 380,
          justification: JUSTIFICATION,
        }).expect(200)
      ).body as SessionCalibrationDetail;
      expect(reprise.copies.find((c) => c.evaluationId === e1)).toMatchObject({
        scoreCentiemes: 380,
        scoreCalculeCentiemes: 400,
      });
      expect(reprise.ajustementsDetail.map((a) => a.acteur)).toEqual(['Témoin RH-001', 'rh2@a.tn']);
      expect(reprise.distribution.parEvaluateur).toHaveLength(2);

      // Une copie en séance ouverte ne se finalise pas.
      const retenue = await finaliser(e1).expect(409);
      expect(regle(retenue.body)).toBe(REFUS_CALIBRATION.EN_CALIBRATION);

      // CA-7 — clore conserve ; la séance close ne s'écrit plus.
      await post(
        cookies.rh ?? '',
        `/performance/calibration/sessions/${randomUUID()}/cloturer`,
      ).expect(404);
      const close = (
        await post(
          cookies.rh ?? '',
          `/performance/calibration/sessions/${session.id}/cloturer`,
        ).expect(200)
      ).body as SessionCalibrationDetail;
      expect(close).toMatchObject({ statut: 'CLOSE', closePar: 'rh@a.tn' });
      expect(close.closeLe).not.toBeNull();
      expect(close.actions).toEqual({ ajuster: false, cloturer: false, inclure: false });
      expect(close.ajustementsDetail).toHaveLength(2);
      expect(await journal(session.id, AUDIT_ACTIONS.CLOTURER)).toHaveLength(1);

      expect(
        regle(
          (
            await post(
              cookies.rh ?? '',
              `/performance/calibration/sessions/${session.id}/cloturer`,
            ).expect(409)
          ).body,
        ),
      ).toBe(REFUS_CALIBRATION.SESSION_CLOSE);
      expect(
        regle(
          (
            await ajuster(cookies.rh ?? '', {
              evaluationId: e3,
              scoreCentiemes: 300,
              justification: JUSTIFICATION,
            }).expect(409)
          ).body,
        ),
      ).toBe(REFUS_CALIBRATION.SESSION_CLOSE);
      expect(regle((await inclure(copieRh).expect(409)).body)).toBe(
        REFUS_CALIBRATION.SESSION_CLOSE,
      );

      const relue = (
        await get(cookies.rh ?? '', `/performance/calibration/sessions/${session.id}`).expect(200)
      ).body as SessionCalibrationDetail;
      expect(relue.ajustementsDetail.map((a) => a.justification)).toEqual([
        JUSTIFICATION,
        JUSTIFICATION,
      ]);

      // CA-5 — finalisée, l'évalué voit que son score a été calibré.
      await finaliser(e1).expect(201);
      expect((await enBase(e1)).scoreHundredths).toBe(380);
      const mes = (await get(cookies.e1 ?? '', '/moi/evaluations').expect(200))
        .body as MesEvaluations;
      const mienne = mes.evaluations.find((l) => l.id === e1) as MonEvaluationOuverte;
      expect(mienne.score.scoreCentiemes).toBe(380);
      expect(mienne.score.calibration).toMatchObject({ calculeCentiemes: 400 });
    });

    it('une copie renvoyée puis resoumise retrouve le score de sa grille — CA-5', async () => {
      await regler(false, true);
      const { campagneId, ev } = await lancer();
      const e1 = ev('e1');
      await soumettre(cookies.m ?? '', e1);

      const session = (
        (
          await post(cookies.rh ?? '', '/performance/calibration/sessions', {
            campagneId,
            nom: 'Séance cycle',
            evaluateurs: [dossiers.m],
          }).expect(201)
        ).body as SessionCalibrationCreee
      ).session;
      await post(cookies.rh ?? '', `/performance/calibration/sessions/${session.id}/ajustements`, {
        evaluationId: e1,
        scoreCentiemes: 450,
        justification: JUSTIFICATION,
      }).expect(200);

      const ajuste = (
        await get(cookies.m ?? '', `/performance/evaluations/${e1}/score`).expect(200)
      ).body as ScoreEvaluation;
      expect(ajuste.scoreCentiemes).toBe(450);
      expect(ajuste.calibration).toMatchObject({ calculeCentiemes: 400 });

      // Le pas en arrière de HRP-087, puis une nouvelle soumission : un autre cycle.
      await post(cookies.rh ?? '', `/performance/evaluations/${e1}/rouvrir`, {
        motif: MOTIF,
      }).expect(201);
      await soumettre(cookies.m ?? '', e1);

      const recalcule = (
        await get(cookies.m ?? '', `/performance/evaluations/${e1}/score`).expect(200)
      ).body as ScoreEvaluation;
      expect(recalcule.scoreCentiemes).toBe(400);
      expect(recalcule.calibration ?? null).toBeNull();

      const detail = (
        await get(cookies.rh ?? '', `/performance/calibration/sessions/${session.id}`).expect(200)
      ).body as SessionCalibrationDetail;
      expect(detail.copies.find((c) => c.evaluationId === e1)).toMatchObject({
        ajustee: false,
        scoreCalculeCentiemes: 400,
      });
      // L'ajustement de l'ancien cycle reste au registre (CA-7).
      expect(detail.ajustementsDetail).toHaveLength(1);
    });
  });
});
