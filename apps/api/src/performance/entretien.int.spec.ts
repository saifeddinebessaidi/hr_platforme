import { Test } from '@nestjs/testing';
import {
  ROLES,
  valeurDeLaCarte,
  type CampagneFiche,
  type EntretienLu,
  type FicheEvaluation,
  type MonEspace,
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
 * Entretien et plan de développement — `PERF-MTG-001` (HRP-091).
 *
 * Tout passe par le **contrôleur**, cookie compris : `CA-5` et `CA-7`
 * parlent de refus, et les éprouver sur le service aurait éprouvé le
 * mauvais chemin (`HRP-080`, `HRP-086`, même arbitrage).
 */
describe('Entretien et plan de développement — PERF-MTG-001', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieManager = '';
  let cookieRh = '';
  let cookieEvalue = '';
  let cookieAutre = '';
  let modeleId = '';
  let site = '';
  let departement = '';
  let dossierManager = '';
  let dossierEvalue = '';
  let dossierAutre = '';
  let campagneId = '';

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
  const lancer = async (nom: string): Promise<Map<string, string>> => {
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
    campagneId = campagne.id;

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

  const soumettre = async (evaluationId: string): Promise<void> => {
    const courante = await fiche(evaluationId);
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookieManager)
      .send({
        version: courante.version,
        pointsForts: 'Rigueur remarquable sur les livrables du second semestre.',
        reponses: courante.criteres.map((critere) => ({
          critereId: critere.id,
          note: 8,
          commentaire: 'Le travail rendu est constant et documenté.',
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

  const finaliser = (evaluationId: string) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/finaliser`))
      .set('Cookie', cookieRh)
      .expect(201);

  /** Prépare une évaluation finalisée, et rend son identifiant. */
  const finalisee = async (nom = 'Entretiens 2027'): Promise<string> => {
    const lignes = await lancer(nom);
    const id = lignes.get(dossierEvalue) as string;
    await soumettre(id);
    await finaliser(id);
    return id;
  };

  const lireEntretien = (evaluationId: string, cookie = cookieManager) =>
    request(app.getHttpServer())
      .get(url(`/performance/evaluations/${evaluationId}/entretien`))
      .set('Cookie', cookie);

  const enregistrer = (
    evaluationId: string,
    corps: { tenuLe: string; notes: string },
    cookie = cookieManager,
  ) =>
    request(app.getHttpServer())
      .put(url(`/performance/evaluations/${evaluationId}/entretien`))
      .set('Cookie', cookie)
      .send(corps);

  const ajouterAction = (
    evaluationId: string,
    corps: { libelle: string; responsableId: string; echeance: string },
    cookie = cookieManager,
  ) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/entretien/actions`))
      .set('Cookie', cookie)
      .send(corps);

  const avancer = (actionId: string, statut: string, cookie = cookieManager) =>
    request(app.getHttpServer())
      .patch(url(`/performance/evaluations/actions/${actionId}`))
      .set('Cookie', cookie)
      .send({ statut });

  const entrees = (evaluationId: string, action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluationId, action },
        orderBy: { occurredAt: 'asc' },
        select: { action: true, before: true, after: true },
      }),
    );

  const NOTES = 'Entretien mené le matin : revue des livrables, puis des souhaits de mobilité.';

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
    const evalue = await compte('evalue@a.tn', ROLES.EMPLOYEE);
    const autre = await compte('autre@a.tn', ROLES.MANAGER);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieManager = await cookie(manager);
    cookieRh = await cookie(rh);
    cookieEvalue = await cookie(evalue);
    cookieAutre = await cookie(autre);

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
    dossierEvalue = await dossier('E-001', { managerId: dossierManager, userId: evalue });
    dossierAutre = await dossier('M-002', { userId: autre });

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
      await prisma.db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL hrp.evaluation_purge = 'on'`);
        await tx.developmentAction.deleteMany({});
        await tx.evaluationMeeting.deleteMany({});
        await tx.evaluationAcknowledgement.deleteMany({});
        await tx.evaluationEmployeeComment.deleteMany({});
        await tx.evaluationAnswer.deleteMany({});
        await tx.evaluation.deleteMany({});
        await tx.evaluationCampaign.deleteMany({});
      });
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 — consigner l'entretien
  // -------------------------------------------------------------------------

  it('CA-1 : le manager consigne la date et les notes de discussion', async () => {
    const id = await finalisee();

    const vide = (await lireEntretien(id).expect(200)).body as EntretienLu;
    expect(vide.entretien).toBeNull();
    expect(vide.peutSaisir).toBe(true);

    const corps = (await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200))
      .body as EntretienLu;
    expect(corps.entretien).toMatchObject({ tenuLe: '2028-02-03', notes: NOTES });
    expect(corps.entretien?.conduitPar.id).toBe(dossierManager);

    expect(await entrees(id, AUDIT_ACTIONS.ENTRETIEN_CONSIGNE)).toHaveLength(1);
  });

  it('l’audit ne consigne que ce qui a changé', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);
    expect(await entrees(id, AUDIT_ACTIONS.ENTRETIEN_CONSIGNE)).toHaveLength(1);

    await enregistrer(id, { tenuLe: '2028-02-04', notes: NOTES }).expect(200);
    const consignations = await entrees(id, AUDIT_ACTIONS.ENTRETIEN_CONSIGNE);
    expect(consignations).toHaveLength(2);
    expect(consignations[0]?.before).toBeNull();
    expect(consignations[1]?.before).toMatchObject({ tenuLe: '2028-02-03' });
  });

  // -------------------------------------------------------------------------
  // CA-2 — les notes ne sont jamais privées
  // -------------------------------------------------------------------------

  it('CA-2 : l’évalué lit les notes de son entretien', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);

    const corps = (await lireEntretien(id, cookieEvalue).expect(200)).body as EntretienLu;
    expect(corps.entretien?.notes).toBe(NOTES);
    // `CA-5` — il lit, il n'écrit pas, et le serveur le dit.
    expect(corps.peutSaisir).toBe(false);
  });

  it('un tiers ne lit rien — 404, jamais 403', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);
    await lireEntretien(id, cookieAutre).expect(404);
  });

  // -------------------------------------------------------------------------
  // CA-3 — une action convenue
  // -------------------------------------------------------------------------

  it('CA-3 : une action porte un libellé, un responsable, une échéance et un statut', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);

    const corps = (
      await ajouterAction(id, {
        libelle: 'Suivre la formation « conception d’API »',
        responsableId: dossierEvalue,
        echeance: '2028-06-30',
      }).expect(201)
    ).body as EntretienLu;

    expect(corps.entretien?.actions).toHaveLength(1);
    expect(corps.entretien?.actions[0]).toMatchObject({
      libelle: 'Suivre la formation « conception d’API »',
      echeance: '2028-06-30',
      statut: 'A_FAIRE',
      enRetard: false,
    });
    expect(corps.entretien?.actions[0]?.responsable.id).toBe(dossierEvalue);
    expect(await entrees(id, AUDIT_ACTIONS.ACTION_CONVENUE)).toHaveLength(1);
  });

  it('un responsable hors de l’entretien est refusé', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);

    const refus = await ajouterAction(id, {
      libelle: 'Une action confiée à un tiers',
      responsableId: dossierAutre,
      echeance: '2028-06-30',
    }).expect(422);
    expect(refus.body).toMatchObject({
      details: [{ rule: 'entretien-responsable-hors-entretien' }],
    });
  });

  it('une action sans entretien est refusée', async () => {
    const id = await finalisee();
    const refus = await ajouterAction(id, {
      libelle: 'Une action posée sans entretien',
      responsableId: dossierEvalue,
      echeance: '2028-06-30',
    }).expect(409);
    expect(refus.body).toMatchObject({
      details: [{ rule: 'entretien-evaluation-non-finalisee' }],
    });
  });

  it('le statut d’une action avance, et le journal le dit', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);
    const creee = (
      await ajouterAction(id, {
        libelle: 'Préparer la revue de code mensuelle',
        responsableId: dossierEvalue,
        echeance: '2028-06-30',
      }).expect(201)
    ).body as EntretienLu;
    const actionId = creee.entretien?.actions[0]?.id as string;

    const corps = (await avancer(actionId, 'FAITE').expect(200)).body as EntretienLu;
    expect(corps.entretien?.actions[0]?.statut).toBe('FAITE');
    // La création **et** l'avancement partagent le verbe : c'est la même
    // pièce, et son `before` nul distingue déjà la naissance du reste.
    const convenues = await entrees(id, AUDIT_ACTIONS.ACTION_CONVENUE);
    expect(convenues).toHaveLength(2);
    expect(convenues[1]?.before).toMatchObject({ statut: 'A_FAIRE' });
  });

  // -------------------------------------------------------------------------
  // CA-4 — le retard, chez son responsable
  // -------------------------------------------------------------------------

  it('CA-4 : une échéance dépassée apparaît en retard sur Mon espace', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);
    await ajouterAction(id, {
      libelle: 'Rendre le bilan de la période d’essai',
      responsableId: dossierEvalue,
      echeance: '2020-01-31',
    }).expect(201);

    const espace = (
      await request(app.getHttpServer())
        .get(url('/moi/espace'))
        .set('Cookie', cookieEvalue)
        .expect(200)
    ).body as MonEspace;

    const actions = valeurDeLaCarte(espace.developpement) ?? [];
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ enRetard: true, campagne: 'Entretiens 2027' });
  });

  it('une action close sort de l’accueil', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);
    const creee = (
      await ajouterAction(id, {
        libelle: 'Rendre le bilan de la période d’essai',
        responsableId: dossierEvalue,
        echeance: '2020-01-31',
      }).expect(201)
    ).body as EntretienLu;
    await avancer(creee.entretien?.actions[0]?.id as string, 'FAITE').expect(200);

    const espace = (
      await request(app.getHttpServer())
        .get(url('/moi/espace'))
        .set('Cookie', cookieEvalue)
        .expect(200)
    ).body as MonEspace;
    const actions = valeurDeLaCarte(espace.developpement) ?? [];
    expect(actions).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // CA-5 — l'évalué n'écrit pas les notes du manager
  // -------------------------------------------------------------------------

  it('CA-5 : l’évalué qui tente de modifier les notes reçoit 403', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);

    await enregistrer(
      id,
      { tenuLe: '2028-02-05', notes: 'Des notes réécrites.' },
      cookieEvalue,
    ).expect(403);

    const corps = (await lireEntretien(id, cookieEvalue).expect(200)).body as EntretienLu;
    expect(corps.entretien?.notes).toBe(NOTES);
  });

  it('CA-5 : il ajoute en revanche son propre commentaire', async () => {
    const id = await finalisee();
    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);

    await request(app.getHttpServer())
      .post(url(`/moi/evaluations/${id}/commentaire`))
      .set('Cookie', cookieEvalue)
      .send({ contenu: 'Je partage les axes retenus, avec une réserve sur le calendrier.' })
      .expect(201);
  });

  // -------------------------------------------------------------------------
  // CA-6 — le taux d'entretiens réalisés
  // -------------------------------------------------------------------------

  it('CA-6 : la fiche de campagne porte le nombre d’entretiens tenus', async () => {
    const id = await finalisee();

    const avant = (
      await request(app.getHttpServer())
        .get(url(`/performance/campagnes/${campagneId}`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as CampagneFiche;
    expect(avant.entretiens).toBe(0);

    await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(200);

    const apres = (
      await request(app.getHttpServer())
        .get(url(`/performance/campagnes/${campagneId}`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as CampagneFiche;
    expect(apres.entretiens).toBe(1);
  });

  // -------------------------------------------------------------------------
  // CA-7 — pas d'entretien sans finalisation
  // -------------------------------------------------------------------------

  it('CA-7 : un entretien sur une évaluation non finalisée est refusé', async () => {
    const lignes = await lancer('Entretiens 2027');
    const id = lignes.get(dossierEvalue) as string;
    await soumettre(id);

    const refus = await enregistrer(id, { tenuLe: '2028-02-03', notes: NOTES }).expect(409);
    expect(refus.body).toMatchObject({
      details: [{ rule: 'entretien-evaluation-non-finalisee' }],
    });

    const corps = (await lireEntretien(id).expect(200)).body as EntretienLu;
    expect(corps.peutSaisir).toBe(false);
  });

  it('CA-7 : la base refuse aussi, l’écran n’étant pas le seul chemin', async () => {
    const lignes = await lancer('Entretiens 2027');
    const id = lignes.get(dossierEvalue) as string;

    await expect(
      runWithoutTenant('écriture directe (test)', () =>
        prisma.db.$executeRawUnsafe(
          `INSERT INTO evaluation_meeting (id, tenant_id, evaluation_id, held_on, notes, conducted_by_id)
           VALUES (gen_random_uuid(), $1::uuid, $2::uuid, DATE '2028-02-03', 'Des notes', $3::uuid)`,
          TENANT_A,
          id,
          dossierManager,
        ),
      ),
    ).rejects.toThrow(/n'est pas finalisée/);
  });
});
