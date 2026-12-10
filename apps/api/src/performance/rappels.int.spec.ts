import { Test } from '@nestjs/testing';
import { NOTIFICATION_TYPES, ROLES, type FicheEvaluation } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { CampagneService } from './campagne.service';
import { ModeleEvaluationService } from './modele.service';
import { RappelsEvaluationWorker } from './rappels.worker';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Rappels automatiques aux évaluateurs en retard (HRP-093, `EXI-PER-08`).
 *
 * La tâche n'a **aucun endpoint** — elle ne s'appelle pas, elle s'exécute
 * (`HRP-058`, `HRP-066`, même arbitrage) : la suite pilote donc le service,
 * qui est ici le seul chemin. Le jour est **passé en paramètre** plutôt que
 * simulé : avancer l'horloge d'un processus de test rend les résultats
 * dépendants du moment où la suite tourne (`HRP-046`, `HRP-081`).
 */
describe('Rappels automatiques des évaluations — HRP-093', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;
  let tache: RappelsEvaluationWorker;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  const OUVERTURE = '2028-01-05';
  const CLOTURE = '2028-01-31';

  let cookieManager = '';
  let compteManager = '';
  let compteRh = '';
  let modeleId = '';
  let site = '';
  let departement = '';
  let dossierManager = '';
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

  /** Lance une campagne et rend ses évaluations, par dossier évalué. */
  const lancer = async (nom: string, seuilsRappel?: number[]): Promise<Map<string, string>> => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom,
        modeleId,
        periodeDebut: '2027-01-01',
        periodeFin: '2027-12-31',
        ouvertureLe: OUVERTURE,
        clotureLe: CLOTURE,
        criteres: {} as never,
        ...(seuilsRappel ? { seuilsRappel } : {}),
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

  const soumettre = async (evaluationId: string): Promise<void> => {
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
          note: 8,
          commentaire: 'Le travail rendu est constant et documenté.',
        })),
      })
      .expect(200);

    const notee = await lire();
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/soumettre`))
      .set('Cookie', cookieManager)
      .send({ version: notee.version })
      .expect(201);
  };

  const notifications = async (destinataire: string) =>
    runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.findMany({
        where: { recipientUserId: destinataire },
        select: { type: true, variables: true },
        orderBy: { createdAt: 'asc' },
      }),
    );

  const rappelsEnBase = async () =>
    runWithoutTenant('contrôle (test)', () =>
      prisma.db.evaluationReminder.findMany({
        where: { campaignId: campagneId },
        select: { kind: true, threshold: true, pending: true, overdue: true, sentByUserId: true },
        orderBy: { sentAt: 'asc' },
      }),
    );

  const courriels = async (destinataire: string) =>
    runWithoutTenant('contrôle (test)', () =>
      prisma.db.emailMessage.findMany({
        where: { recipient: destinataire },
        select: { subject: true, bodyText: true },
      }),
    );

  /** Efface ce qu'un cas a produit, pour que le suivant parte d'un état net. */
  const nettoyer = async (): Promise<void> => {
    await runWithoutTenant('nettoyage (test)', async () => {
      await prisma.db.evaluationReminder.deleteMany({});
      await prisma.db.notification.deleteMany({});
      await prisma.db.emailMessage.deleteMany({});
    });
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
    tache = module.get(RappelsEvaluationWorker);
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

    compteManager = await compte('manager@a.tn', ROLES.MANAGER);
    compteRh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    cookieManager = `hrp_session=${(await auth.ouvrirSession(compteManager)).token}`;

    dossierManager = await dossier('M-001', { userId: compteManager });
    await dossier('RH-001', { userId: compteRh });
    await dossier('E-001', { managerId: dossierManager });
    await dossier('E-002', { managerId: dossierManager });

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
    await nettoyer();
    await runWithoutTenant('nettoyage (test)', async () => {
      await prisma.db.evaluation.deleteMany({});
      await prisma.db.evaluationCampaign.deleteMany({});
    });
  });

  it('prévient l’évaluateur à l’ouverture, en un seul message pour toutes ses copies — CA-1', async () => {
    await lancer('Ouverture');

    const rapport = await tache.executer(OUVERTURE);

    expect(rapport.envoyes).toBe(1);
    // **Un message, pas deux** : le manager a deux copies à rendre, et
    // l'agrégation est la raison d'être du ticket.
    const recues = await notifications(compteManager);
    expect(recues).toHaveLength(1);
    expect(recues[0]?.type).toBe(NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_OUVERTURE);
    expect(recues[0]?.variables).toMatchObject({ nombre: '2', echeance: CLOTURE });

    const lignes = await rappelsEnBase();
    expect(lignes).toHaveLength(1);
    expect(lignes[0]?.kind).toBe('OPENING');
    // Aucun acteur : personne ne l'a décidé le jour dit (`HRP-038`).
    expect(lignes[0]?.sentByUserId).toBeNull();
  });

  it('n’envoie rien deux fois le même jour — CA-4', async () => {
    await lancer('Doublon');

    const premier = await tache.executer(OUVERTURE);
    const second = await tache.executer(OUVERTURE);

    expect(premier.envoyes).toBe(1);
    expect(second.envoyes).toBe(0);
    expect(await notifications(compteManager)).toHaveLength(1);
    expect(await rappelsEnBase()).toHaveLength(1);
  });

  it('ne relance pas un évaluateur qui a tout rendu — CA-5', async () => {
    const evaluations = await lancer('À jour');
    for (const id of evaluations.values()) await soumettre(id);
    await nettoyer();

    const rapport = await tache.executer('2028-02-10');

    expect(rapport.envoyes).toBe(0);
    expect(await notifications(compteManager)).toHaveLength(0);
    expect(await rappelsEnBase()).toHaveLength(0);
  });

  it('respecte les seuils par défaut : rien à J-14, un rappel à J-7 — CA-2', async () => {
    await lancer('Par défaut');

    // J-14 : aucun seuil franchi, mais l'ouverture est due — c'est elle qui
    // part, et elle seule.
    const avant = await tache.executer('2028-01-17');
    expect(avant.envoyes).toBe(1);
    expect((await rappelsEnBase())[0]?.kind).toBe('OPENING');

    const aSeptJours = await tache.executer('2028-01-24');
    expect(aSeptJours.envoyes).toBe(1);

    const lignes = await rappelsEnBase();
    expect(lignes).toHaveLength(2);
    expect(lignes[1]?.kind).toBe('DUE_SOON');
    expect(lignes[1]?.threshold).toBe(7);
    expect((await notifications(compteManager))[1]?.type).toBe(
      NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_ECHEANCE,
    );
  });

  it('respecte les seuils configurés à J-14 et J-3 — CA-6', async () => {
    await lancer('Seuils', [14, 3]);

    // L'ouverture part d'abord : c'est une information, et toute urgence la
    // précède. Rien n'est effacé entre les passages — ce qui est parti est
    // précisément ce qui empêche le rappel suivant (`CA-4`).
    expect((await tache.executer('2028-01-16')).envoyes).toBe(1);
    expect((await tache.executer('2028-01-17')).envoyes).toBe(1);

    // J-7 n'est plus un seuil : rien ne part.
    expect((await tache.executer('2028-01-24')).envoyes).toBe(0);

    expect((await tache.executer('2028-01-28')).envoyes).toBe(1);

    const lignes = await rappelsEnBase();
    expect(lignes.map((ligne) => ligne.kind)).toEqual(['OPENING', 'DUE_SOON', 'DUE_SOON']);
    expect(lignes.map((ligne) => ligne.threshold)).toEqual([null, 14, 3]);
  });

  it('relance passé l’échéance et met les RH en copie — CA-3', async () => {
    await lancer('Retard');
    await tache.executer(OUVERTURE);
    await nettoyer();

    const rapport = await tache.executer('2028-02-02');
    expect(rapport.envoyes).toBe(1);

    const lignes = await rappelsEnBase();
    expect(lignes[0]?.kind).toBe('OVERDUE');
    // L'état qui a motivé la relance est recopié, jamais recalculé.
    expect(lignes[0]).toMatchObject({ pending: 2, overdue: 2 });

    const auManager = await notifications(compteManager);
    expect(auManager[0]?.type).toBe(NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_RETARD);

    const auxRh = await notifications(compteRh);
    expect(auxRh).toHaveLength(1);
    expect(auxRh[0]?.type).toBe(NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_RETARD_RH);
    expect(auxRh[0]?.variables).toMatchObject({ nombre: '2' });

    // La reprise est tous les trois jours : rien le lendemain.
    expect((await tache.executer('2028-02-03')).envoyes).toBe(0);
    expect((await tache.executer('2028-02-05')).envoyes).toBe(1);
  });

  it('n’écrit ni note ni commentaire ni nom d’évalué dans le courriel — CA-7', async () => {
    const evaluations = await lancer('Courriel');
    // Une copie notée mais non soumise : le rappel ne doit rien en dire.
    const premiere = [...evaluations.values()][0] as string;
    const courante = (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${premiere}`))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as FicheEvaluation;
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${premiere}`))
      .set('Cookie', cookieManager)
      .send({
        version: courante.version,
        reponses: courante.criteres.map((critere) => ({
          critereId: critere.id,
          note: 8,
          commentaire: 'Un commentaire qui ne doit sortir nulle part.',
        })),
      })
      .expect(200);

    await tache.executer(OUVERTURE);

    const envoyes = await courriels('manager@a.tn');
    expect(envoyes).toHaveLength(1);
    const corpus = `${envoyes[0]?.subject ?? ''}\n${envoyes[0]?.bodyText ?? ''}`;
    expect(corpus).not.toMatch(/commentaire qui ne doit sortir/i);
    // Le prénom du **destinataire** est dans la salutation, et c'est normal ;
    // ce qui ne doit jamais sortir est le nom d'un **évalué**.
    expect(corpus).not.toMatch(/E-001/);
    expect(corpus).not.toMatch(/\b8\b/);
  });
});
