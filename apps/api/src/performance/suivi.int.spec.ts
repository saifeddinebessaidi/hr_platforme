import { Test } from '@nestjs/testing';
import {
  REFUS_RELANCE,
  ROLES,
  SCOPES,
  type FicheEvaluation,
  type RelanceEnvoyee,
  type SuiviCampagne,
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
 * Suivi de campagne et relance — `PERF-OVR-001` (HRP-092).
 *
 * Tout passe par le **contrôleur**, cookie compris : `CA-4` et `CA-5`
 * parlent de refus et de portée, et les éprouver sur le service aurait
 * éprouvé le mauvais chemin (`HRP-080`, `HRP-086`, `HRP-091`).
 */
describe('Suivi de campagne — PERF-OVR-001', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh = '';
  let cookieRhProduit = '';
  let cookieManager = '';
  let cookieAuditeur = '';
  let modeleId = '';
  let site = '';
  let depProduit = '';
  let depCommerce = '';
  let dossierManager = '';
  let dossierManagerBis = '';
  let dossierProduit = '';

  let campagneId = '';

  const dossier = async (
    matricule: string,
    options: { managerId?: string; userId?: string; departementId?: string } = {},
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
              departmentId: options.departementId ?? depProduit,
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

  const suivi = async (cookie = cookieRh, id = campagneId): Promise<SuiviCampagne> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/campagnes/${id}/suivi`))
        .set('Cookie', cookie)
        .expect(200)
    ).body as SuiviCampagne;

  const relancer = (evaluateurId: string, cookie = cookieRh, id = campagneId) =>
    request(app.getHttpServer())
      .post(url(`/performance/campagnes/${id}/relancer`))
      .set('Cookie', cookie)
      .send({ evaluateurId });

  const soumettre = async (evaluationId: string, cookie = cookieManager): Promise<void> => {
    const lire = async (): Promise<FicheEvaluation> =>
      (
        await request(app.getHttpServer())
          .get(url(`/performance/evaluations/${evaluationId}`))
          .set('Cookie', cookie)
          .expect(200)
      ).body as FicheEvaluation;

    const courante = await lire();
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookie)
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
      .set('Cookie', cookie)
      .send({ version: notee.version })
      .expect(201);
  };

  const entrees = (action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        // Le journal est en **ajout seul** (`HRP-026`) : on ne le purge pas
        // entre deux tests, on lit la campagne du test en cours.
        where: { resourceId: campagneId, action },
        orderBy: { occurredAt: 'asc' },
        select: { action: true, before: true, after: true },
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

    const compte = async (email: string, role: string, portee?: { scope: string; ref: string }) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      await runWithTenant(TENANT_A, () =>
        attributions.assignSystemRole(id, role, portee?.scope as never, portee?.ref ?? null),
      );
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
      depProduit = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
          select: { id: true },
        })
      ).id;
      depCommerce = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'COM', name: 'Commerce' },
          select: { id: true },
        })
      ).id;
    });

    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const rhProduit = await compte('rh-produit@a.tn', ROLES.HR_MANAGER, {
      scope: SCOPES.DEPARTEMENT,
      ref: depProduit,
    });
    const manager = await compte('manager@a.tn', ROLES.MANAGER);
    const managerBis = await compte('manager-bis@a.tn', ROLES.MANAGER);
    const auditeur = await compte('auditeur@a.tn', ROLES.AUDITOR);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieRhProduit = await cookie(rhProduit);
    cookieManager = await cookie(manager);
    cookieAuditeur = await cookie(auditeur);

    dossierManager = await dossier('M-001', { userId: manager });
    dossierManagerBis = await dossier('M-002', {
      userId: managerBis,
      departementId: depCommerce,
    });
    await dossier('RH-001', { userId: rh });
    await dossier('RHP-001', { userId: rhProduit });
    dossierProduit = await dossier('E-001', { managerId: dossierManager });
    await dossier('E-002', {
      managerId: dossierManagerBis,
      departementId: depCommerce,
    });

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
        await tx.evaluationReminder.deleteMany({});
        await tx.evaluationAnswer.deleteMany({});
        await tx.evaluation.deleteMany({});
        await tx.evaluationCampaign.deleteMany({});
      });
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 — la synthèse
  // -------------------------------------------------------------------------

  describe('CA-1 — la synthèse', () => {
    it('rend le taux, le compte par statut et les jours restants', async () => {
      const lignes = await lancer('Campagne 2027');
      await soumettre(lignes.get(dossierProduit) as string);

      const vue = await suivi();

      expect(vue.campagne).toMatchObject({ nom: 'Campagne 2027', statut: 'LANCEE' });
      expect(vue.synthese.parStatut).toMatchObject({ A_FAIRE: 1, SOUMISE: 1, FINALISEE: 0 });
      expect(vue.synthese.progression.total).toBe(2);
      expect(vue.synthese.rendues).toBe(1);
      // La campagne ferme le 31 janvier 2028 : le décompte est signé, et
      // largement négatif une fois cette date passée.
      expect(typeof vue.synthese.joursRestants).toBe('number');
    });

    it('refuse une campagne inconnue par un 404', async () => {
      await request(app.getHttpServer())
        .get(url(`/performance/campagnes/${dossierManager}/suivi`))
        .set('Cookie', cookieRh)
        .expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — le détail par manager
  // -------------------------------------------------------------------------

  describe('CA-2 — le détail par manager et par département', () => {
    it('compte attribuées, rendues, retard et délai moyen', async () => {
      const lignes = await lancer('Campagne 2027');
      await soumettre(lignes.get(dossierProduit) as string);

      const vue = await suivi();
      const ligne = vue.parEvaluateur.find((groupe) => groupe.id === dossierManager);

      expect(ligne).toMatchObject({ attribuees: 1, rendues: 1, aRendre: 0 });
      // Lancée et soumise le même jour : zéro jour, et non « pas de délai ».
      expect(ligne?.delaiMoyenCentiemes).toBe(0);
    });

    it('n’a pas de délai moyen tant que rien n’est rendu', async () => {
      await lancer('Campagne 2027');
      const vue = await suivi();
      expect(vue.parEvaluateur.every((groupe) => groupe.delaiMoyenCentiemes === null)).toBe(true);
    });

    it('range les départements avec les mêmes totaux que les managers', async () => {
      await lancer('Campagne 2027');
      const vue = await suivi();

      const parManager = vue.parEvaluateur.reduce((total, g) => total + g.attribuees, 0);
      const parDepartement = vue.parDepartement.reduce((total, g) => total + g.attribuees, 0);
      expect(parManager).toBe(parDepartement);
      expect(vue.parDepartement.map((groupe) => groupe.nom).sort()).toEqual([
        'Commerce',
        'Produit',
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — le périmètre
  // -------------------------------------------------------------------------

  describe('CA-5 — un responsable RH de périmètre limité', () => {
    it('ne voit que les managers et départements de son périmètre', async () => {
      await lancer('Campagne 2027');

      const complet = await suivi(cookieRh);
      const restreint = await suivi(cookieRhProduit);

      expect(complet.parDepartement.map((groupe) => groupe.nom).sort()).toEqual([
        'Commerce',
        'Produit',
      ]);
      // La portée se pose sur le **dossier évalué** (`SCOPED_MODELS`), sans
      // qu'un filtre soit écrit dans le contrôleur (`HRP-017`).
      expect(restreint.parDepartement.map((groupe) => groupe.nom)).toEqual(['Produit']);
      expect(restreint.parEvaluateur.map((groupe) => groupe.id)).toEqual([dossierManager]);
      expect(restreint.synthese.progression.total).toBe(1);
    });

    it('ne peut pas relancer un évaluateur hors de son périmètre', async () => {
      await lancer('Campagne 2027');
      // **404 et non 403** : hors du tableau, cet évaluateur n'existe pas
      // pour cet appelant (`HRP-011`, `HRP-081`).
      await relancer(dossierManagerBis, cookieRhProduit).expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-3, CA-4 — la relance
  // -------------------------------------------------------------------------

  describe('CA-3, CA-4 — la relance manuelle', () => {
    it('part vers l’évaluateur, est consignée, et dit sur quoi elle porte', async () => {
      await lancer('Campagne 2027');

      const corps = (await relancer(dossierManager).expect(201)).body as RelanceEnvoyee;
      expect(corps).toMatchObject({ evaluateurId: dossierManager, aRendre: 1 });

      const journal = await entrees(AUDIT_ACTIONS.RELANCER);
      expect(journal).toHaveLength(1);
      // `before` nul : rien n'a été remplacé (`HRP-080`, `HRP-083`).
      expect(journal[0]?.before).toBeNull();
      expect(journal[0]?.after).toMatchObject({ evaluateurId: dossierManager });

      const notifications = await runWithTenant(TENANT_A, () =>
        prisma.db.notification.findMany({ select: { type: true } }),
      );
      expect(notifications.map((ligne) => ligne.type)).toContain('performance.evaluation.relance');
    });

    it('empêche une seconde relance le même jour', async () => {
      await lancer('Campagne 2027');
      await relancer(dossierManager).expect(201);

      const refus = await relancer(dossierManager).expect(409);
      expect((refus.body as { details: { rule: string }[] }).details[0]?.rule).toBe(
        REFUS_RELANCE.DEJA_RELANCE,
      );

      // Une seule ligne réservée, une seule entrée au journal.
      const journal = await entrees(AUDIT_ACTIONS.RELANCER);
      expect(journal).toHaveLength(1);
    });

    it('annonce les relances du jour avec le suivi', async () => {
      await lancer('Campagne 2027');
      expect((await suivi()).relancesDuJour).toEqual([]);

      await relancer(dossierManager).expect(201);
      expect((await suivi()).relancesDuJour).toEqual([dossierManager]);
    });

    it('refuse de relancer un manager qui a tout rendu', async () => {
      const lignes = await lancer('Campagne 2027');
      await soumettre(lignes.get(dossierProduit) as string);

      const refus = await relancer(dossierManager).expect(409);
      expect((refus.body as { details: { rule: string }[] }).details[0]?.rule).toBe(
        REFUS_RELANCE.SANS_OBJET,
      );
    });

    it('refuse de relancer sur une campagne qui n’est pas lancée', async () => {
      const campagne = await runWithTenant(TENANT_A, () =>
        campagnes.creer({
          nom: 'Brouillon 2027',
          modeleId,
          periodeDebut: '2027-01-01',
          periodeFin: '2027-12-31',
          ouvertureLe: '2028-01-05',
          clotureLe: '2028-01-31',
          criteres: {} as never,
        }),
      );

      const refus = await relancer(dossierManager, cookieRh, campagne.id).expect(409);
      expect((refus.body as { details: { rule: string }[] }).details[0]?.rule).toBe(
        REFUS_RELANCE.CAMPAGNE_FERMEE,
      );
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — une campagne clôturée
  // -------------------------------------------------------------------------

  describe('CA-6 — une campagne clôturée', () => {
    it('affiche les non réalisées et ne compte plus de jours restants', async () => {
      await lancer('Campagne 2027');
      await runWithTenant(TENANT_A, () => campagnes.cloturer(campagneId));

      const vue = await suivi();
      expect(vue.campagne.statut).toBe('CLOTUREE');
      expect(vue.synthese.joursRestants).toBeNull();
      expect(vue.synthese.parStatut.NON_REALISEE).toBe(2);
      expect(vue.synthese.progression.nonRealisees).toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  // Autorisation
  // -------------------------------------------------------------------------

  describe('Autorisation — lecture et écriture sont deux droits', () => {
    it('ouvre l’écran à l’auditeur et lui ferme la relance', async () => {
      await lancer('Campagne 2027');

      // `performance.campagne.consulter` sans `…configurer` : c'est ce qui
      // rend la lecture seule possible sans la bricoler à l'affichage
      // (`HRP-034`, `HRP-077`).
      await request(app.getHttpServer())
        .get(url(`/performance/campagnes/${campagneId}/suivi`))
        .set('Cookie', cookieAuditeur)
        .expect(200);

      await relancer(dossierManager, cookieAuditeur).expect(403);
    });

    it('ferme le suivi au manager, qui n’en détient pas la permission', async () => {
      await lancer('Campagne 2027');
      await request(app.getHttpServer())
        .get(url(`/performance/campagnes/${campagneId}/suivi`))
        .set('Cookie', cookieManager)
        .expect(403);
    });
  });
});
