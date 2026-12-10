import { Test } from '@nestjs/testing';
import {
  PERMISSIONS,
  ROLES,
  SCOPES,
  type ApercuImpactRegle,
  type CalendrierFeriesFiche,
  type ImportCalendrierResultat,
  type RegleAcquisitionFiche,
  type TypeCongeFiche,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { HierarchyService } from '../authz/hierarchy.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Endpoints des paramètres de congés (HRP-057, écran `CFG-LEA-001`).
 *
 * Ce qui se vérifie ici et nulle part ailleurs : **lire n'est pas
 * configurer** (`CA-5`), et l'aperçu d'impact (`CA-1`) n'écrit rien. La
 * lecture seule n'est pas garantie par l'écran mais par le 403 que l'API
 * oppose à la première écriture — masquer n'est jamais protéger (`HRP-031`).
 */
describe('Paramètres des congés — endpoints', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let administrateur: string;
  let lecteur: string;
  let salarie: string;

  let cookieAdmin: string;
  let cookieLecteur: string;
  let cookieSalarie: string;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  const CONGE_PAYE = {
    code: 'CP',
    libelle: 'Congé payé',
    couleur: '#2e7d32',
    decompteLeSolde: true,
    justificatifRequis: false,
    visibleDesCollegues: true,
    reportable: false,
    modeDecompte: 'OUVRE' as const,
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.leaveAccrualRule.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.grade.deleteMany({});
      await prisma.db.holiday.deleteMany({});
      await prisma.db.holidayCalendar.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.role.deleteMany({ where: { isSystem: false } });
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    const creer = async (email: string, tenantId: string) =>
      (await auth.createUser({ tenantId, email, password: MOT_DE_PASSE })).id;

    administrateur = await creer('admin@a.tn', TENANT_A);
    lecteur = await creer('lecteur@a.tn', TENANT_A);
    salarie = await creer('salarie@a.tn', TENANT_A);

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(administrateur, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(salarie, ROLES.EMPLOYEE);

      // `CA-5` — aucun rôle système ne lit la politique sans pouvoir la
      // configurer : la lecture seule est le cas d'un rôle personnalisé
      // (`HRP-098`), et c'est bien celui-là qu'il faut éprouver.
      const role = await prisma.db.role.create({
        data: {
          tenantId: TENANT_A,
          code: 'lecteur-conges',
          label: 'Lecteur de la politique de congés',
          isSystem: false,
          allowedScopes: [SCOPES.ENTREPRISE],
          defaultScope: SCOPES.ENTREPRISE,
        },
        select: { id: true },
      });
      await prisma.db.rolePermission.create({
        data: {
          tenantId: TENANT_A,
          roleId: role.id,
          permissionCode: PERMISSIONS.CONGES_POLITIQUE_CONSULTER,
        },
      });
      await attributions.assign({ userId: lecteur, roleId: role.id, scope: SCOPES.ENTREPRISE });
    });

    cookieAdmin = await cookie(administrateur);
    cookieLecteur = await cookie(lecteur);
    cookieSalarie = await cookie(salarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  const creerType = (corps: Record<string, unknown> = CONGE_PAYE, cookieUtilise = cookieAdmin) =>
    request(app.getHttpServer())
      .post(url('/conges/types'))
      .set('Cookie', cookieUtilise)
      .send(corps);

  const creerCalendrier = (corps: Record<string, unknown>, cookieUtilise = cookieAdmin) =>
    request(app.getHttpServer())
      .post(url('/calendriers-feries'))
      .set('Cookie', cookieUtilise)
      .send(corps);

  // -------------------------------------------------------------------------
  // CA-5 — lecture seule
  // -------------------------------------------------------------------------

  describe('CA-5 — lire n’est pas configurer', () => {
    it('ouvre les trois onglets à qui n’a que la permission de lecture', async () => {
      await creerType();
      const calendrier = (await creerCalendrier({ code: 'TN', nom: 'Tunisie', pays: 'TN' }))
        .body as CalendrierFeriesFiche;

      for (const chemin of ['/conges/types', '/calendriers-feries']) {
        const reponse = await request(app.getHttpServer())
          .get(url(chemin))
          .set('Cookie', cookieLecteur);
        expect(reponse.status).toBe(200);
        expect(reponse.body).toHaveLength(1);
      }

      expect(calendrier.jours).toEqual([]);
    });

    it('refuse au lecteur toute écriture, et l’aperçu d’impact avec', async () => {
      const type = (await creerType()).body as TypeCongeFiche;

      const refus = [
        creerType({ ...CONGE_PAYE, code: 'RTT' }, cookieLecteur),
        request(app.getHttpServer())
          .patch(url(`/conges/types/${type.id}`))
          .set('Cookie', cookieLecteur)
          .send({ libelle: 'Autre' }),
        request(app.getHttpServer())
          .patch(url(`/conges/types/${type.id}/statut`))
          .set('Cookie', cookieLecteur)
          .send({ statut: 'ARCHIVED' }),
        request(app.getHttpServer())
          .delete(url(`/conges/types/${type.id}`))
          .set('Cookie', cookieLecteur),
        // L'aperçu révèle des effectifs par population : il relève du droit
        // de configurer, dont il est une étape.
        request(app.getHttpServer())
          .post(url('/conges/regles/simuler'))
          .set('Cookie', cookieLecteur)
          .send(regleDe(type.id)),
      ];

      for (const appel of refus) expect((await appel).status).toBe(403);

      // Le refus n'a rien changé : c'est ce qui distingue un écran en lecture
      // seule d'un écran dont les boutons sont simplement cachés.
      const relu = await request(app.getHttpServer())
        .get(url('/conges/types'))
        .set('Cookie', cookieLecteur);
      expect(relu.body).toEqual([expect.objectContaining({ libelle: 'Congé payé' })]);
    });

    it('refuse l’écran au salarié, qui n’a aucune des deux permissions', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/conges/types'))
        .set('Cookie', cookieSalarie);
      expect(reponse.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — un type désactivé n'est plus proposé
  // -------------------------------------------------------------------------

  describe('CA-4 — type désactivé', () => {
    it('le retire des listes de saisie sans toucher à ce qui le cite', async () => {
      const type = (await creerType()).body as TypeCongeFiche;
      await request(app.getHttpServer())
        .patch(url(`/conges/types/${type.id}/statut`))
        .set('Cookie', cookieAdmin)
        .send({ statut: 'ARCHIVED' });

      const actifs = await request(app.getHttpServer())
        .get(url('/conges/types'))
        .set('Cookie', cookieAdmin);
      expect(actifs.body).toEqual([]);

      const tous = await request(app.getHttpServer())
        .get(url('/conges/types?inclureArchives=true'))
        .set('Cookie', cookieAdmin);
      expect(tous.body).toEqual([expect.objectContaining({ id: type.id, statut: 'ARCHIVED' })]);
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 et CA-6 — aperçu d'impact
  // -------------------------------------------------------------------------

  describe('CA-1 — aperçu d’impact avant confirmation', () => {
    const regleDeTest = (typeCongeId: string, extra: Record<string, unknown> = {}) => ({
      ...regleDe(typeCongeId),
      ...extra,
    });

    /** Trois dossiers en poste, un parti : seuls les trois premiers comptent. */
    const peupler = async (gradeId: string | null = null) =>
      runWithTenant(TENANT_A, async () => {
        const site = await prisma.db.site.create({
          data: {
            tenantId: TENANT_A,
            code: 'TUNIS',
            name: 'Tunis',
            country: 'TN',
            city: 'Tunis',
            timeZone: 'Africa/Tunis',
          },
          select: { id: true },
        });
        const departement = await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'DIR', name: 'Direction' },
          select: { id: true },
        });

        const dossier = (numero: number, statut: 'ACTIVE' | 'LEFT') => ({
          tenantId: TENANT_A,
          employeeNumber: `A-00${numero}`,
          firstName: 'Témoin',
          lastName: `n°${numero}`,
          workEmail: `temoin${numero}@a.tn`,
          jobTitle: 'Poste',
          siteId: site.id,
          departmentId: departement.id,
          status: statut,
          hireDate: new Date('2020-01-01T00:00:00.000Z'),
          ...(gradeId ? { gradeId } : {}),
          ...(statut === 'LEFT' ? { departureDate: new Date('2025-01-01T00:00:00.000Z') } : {}),
        });

        await prisma.db.employee.createMany({
          data: [
            dossier(1, 'ACTIVE'),
            dossier(2, 'ACTIVE'),
            dossier(3, 'ACTIVE'),
            dossier(4, 'LEFT'),
          ],
        });
      });

    it('compte les employés concernés et la variation moyenne, sans rien écrire', async () => {
      const type = (await creerType()).body as TypeCongeFiche;
      await peupler();

      const apercu = (
        await request(app.getHttpServer())
          .post(url('/conges/regles/simuler'))
          .set('Cookie', cookieAdmin)
          .send(regleDeTest(type.id, { valeurDemiJournees: 44 }))
      ).body as ApercuImpactRegle;

      expect(apercu.employesConcernes).toBe(3);
      expect(apercu.employesImpactes).toBe(3);
      expect(apercu.droitMoyenAvantCentiemes).toBe(0);
      expect(apercu.droitMoyenApresCentiemes).toBe(4400);
      expect(apercu.variationMoyenneCentiemes).toBe(4400);

      // Rien n'a été écrit : c'est l'endpoint distinct, pas un drapeau.
      const regles = await request(app.getHttpServer())
        .get(url(`/conges/regles?typeCongeId=${type.id}`))
        .set('Cookie', cookieAdmin);
      expect(regles.body).toEqual([]);
    });

    it('mesure l’écart par rapport à la règle déjà en vigueur', async () => {
      const type = (await creerType()).body as TypeCongeFiche;
      await peupler();
      await request(app.getHttpServer())
        .post(url('/conges/regles'))
        .set('Cookie', cookieAdmin)
        .send(regleDeTest(type.id, { valeurDemiJournees: 40 }));

      const apercu = (
        await request(app.getHttpServer())
          .post(url('/conges/regles/simuler'))
          .set('Cookie', cookieAdmin)
          .send(regleDeTest(type.id, { valeurDemiJournees: 44, dateEffet: '2027-01-01' }))
      ).body as ApercuImpactRegle;

      expect(apercu.droitMoyenAvantCentiemes).toBe(4000);
      expect(apercu.variationMoyenneCentiemes).toBe(400);
    });

    it('nomme la règle qui l’emportera en cas de chevauchement (CA-6)', async () => {
      const type = (await creerType()).body as TypeCongeFiche;
      const grade = await runWithTenant(TENANT_A, () =>
        prisma.db.grade.create({
          data: { tenantId: TENANT_A, code: 'CADRE', name: 'Cadre', level: 3 },
          select: { id: true },
        }),
      );
      await peupler(grade.id);

      await request(app.getHttpServer())
        .post(url('/conges/regles'))
        .set('Cookie', cookieAdmin)
        .send(regleDeTest(type.id, { cible: 'GRADE', cibleId: grade.id, valeurDemiJournees: 50 }));

      const apercu = (
        await request(app.getHttpServer())
          .post(url('/conges/regles/simuler'))
          .set('Cookie', cookieAdmin)
          .send(regleDeTest(type.id, { valeurDemiJournees: 44 }))
      ).body as ApercuImpactRegle;

      expect(apercu.supplanteePar).toEqual([
        { cible: 'GRADE', cibleId: grade.id, libelle: 'Cadre' },
      ]);
      // Supplantée partout, la règle « pour tous » ne change rien pour personne.
      expect(apercu.employesConcernes).toBe(3);
      expect(apercu.employesImpactes).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — une confirmation crée une version
  // -------------------------------------------------------------------------

  describe('CA-2 — la confirmation crée une version', () => {
    it('ajoute une version datée sans toucher à la précédente', async () => {
      const type = (await creerType()).body as TypeCongeFiche;

      const poser = (valeur: number, dateEffet: string) =>
        request(app.getHttpServer())
          .post(url('/conges/regles'))
          .set('Cookie', cookieAdmin)
          .send({ ...regleDe(type.id), valeurDemiJournees: valeur, dateEffet });

      expect(((await poser(40, '2026-01-01')).body as RegleAcquisitionFiche).version).toBe(1);
      expect(((await poser(44, '2026-09-01')).body as RegleAcquisitionFiche).version).toBe(2);

      const versions = (
        await request(app.getHttpServer())
          .get(url(`/conges/regles?typeCongeId=${type.id}`))
          .set('Cookie', cookieAdmin)
      ).body as RegleAcquisitionFiche[];

      expect(versions).toHaveLength(2);
      expect(versions.map((regle) => regle.valeurDemiJournees).sort()).toEqual([40, 44]);
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — import d'un calendrier national
  // -------------------------------------------------------------------------

  describe('CA-3 — import d’un calendrier national', () => {
    const importer = (id: string, corps: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post(url(`/calendriers-feries/${id}/importer`))
        .set('Cookie', cookieAdmin)
        .send(corps);

    it('crée les jours, modifiables ensuite un à un', async () => {
      const calendrier = (await creerCalendrier({ code: 'TN', nom: 'Tunisie', pays: 'TN' }))
        .body as CalendrierFeriesFiche;

      const resultat = (await importer(calendrier.id, { annee: 2026 }))
        .body as ImportCalendrierResultat;

      expect(resultat.joursAjoutes).toBeGreaterThan(0);
      expect(resultat.calendrier.jours[0]).toMatchObject({ date: '2026-01-01', chome: true });
      // Les fêtes lunaires ne sont pas inventées : elles sont nommées.
      expect(resultat.joursNonGeneres).toContain('conges.feries.aidElFitr');

      const garde = resultat.calendrier.jours.slice(0, 2).map((jour) => ({
        date: jour.date,
        libelle: jour.libelle,
        chome: jour.date === '2026-01-01' ? false : jour.chome,
      }));

      const modifie = await request(app.getHttpServer())
        .put(url(`/calendriers-feries/${calendrier.id}/jours`))
        .set('Cookie', cookieAdmin)
        .send({ jours: garde });

      expect(modifie.status).toBe(200);
      expect((modifie.body as CalendrierFeriesFiche).jours).toHaveLength(2);
      expect((modifie.body as CalendrierFeriesFiche).jours[0]?.chome).toBe(false);
    });

    it('complète sans écraser la saisie manuelle, et remplace sur demande', async () => {
      const calendrier = (await creerCalendrier({ code: 'TN', nom: 'Tunisie', pays: 'TN' }))
        .body as CalendrierFeriesFiche;

      await request(app.getHttpServer())
        .put(url(`/calendriers-feries/${calendrier.id}/jours`))
        .set('Cookie', cookieAdmin)
        .send({ jours: [{ date: '2026-03-30', libelle: 'Aïd el-Fitr', chome: true }] });

      const complete = (await importer(calendrier.id, { annee: 2026 }))
        .body as ImportCalendrierResultat;
      expect(complete.calendrier.jours.some((jour) => jour.libelle === 'Aïd el-Fitr')).toBe(true);

      // Un second import ne duplique rien : les dates déjà prises sont sautées.
      const rejoue = (await importer(calendrier.id, { annee: 2026 }))
        .body as ImportCalendrierResultat;
      expect(rejoue.joursAjoutes).toBe(0);

      const remplace = (await importer(calendrier.id, { annee: 2026, remplacer: true }))
        .body as ImportCalendrierResultat;
      expect(remplace.joursRetires).toBeGreaterThan(0);
      expect(remplace.calendrier.jours.some((jour) => jour.libelle === 'Aïd el-Fitr')).toBe(false);
    });

    it('refuse l’import à qui ne peut pas configurer', async () => {
      const calendrier = (await creerCalendrier({ code: 'TN', nom: 'Tunisie', pays: 'TN' }))
        .body as CalendrierFeriesFiche;

      const reponse = await request(app.getHttpServer())
        .post(url(`/calendriers-feries/${calendrier.id}/importer`))
        .set('Cookie', cookieLecteur)
        .send({ annee: 2026 });

      expect(reponse.status).toBe(403);
    });
  });

  function regleDe(typeCongeId: string): Record<string, unknown> {
    return {
      typeCongeId,
      cible: 'TOUS',
      mode: 'FORFAIT_ANNUEL',
      valeurDemiJournees: 40,
      bareme: [],
      dateEffet: '2026-01-01',
    };
  }
});
