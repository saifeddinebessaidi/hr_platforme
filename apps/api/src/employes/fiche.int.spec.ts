import { Test } from '@nestjs/testing';
import {
  PERMISSIONS,
  ROLES,
  SCOPES,
  type EmployeFiche,
  type FicheEmployeComplete,
} from '@hrp/shared';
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
import {
  TENANT_A,
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Écran `EMP-PRO-001` — fiche employé (HRP-040).
 *
 * Tout ce qui s'éprouve ici est une question de **projection** : non pas ce
 * que l'écran montre, mais ce que la réponse contient. La distinction est la
 * raison d'être du ticket — un champ retiré de l'affichage et laissé dans le
 * corps de la réponse est un champ divulgué, et il suffit d'ouvrir l'onglet
 * réseau du navigateur pour s'en apercevoir.
 */
describe('Fiche employé — projection et onglets', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh: string;
  let cookieManager: string;
  /** Compte doté d'un rôle sur mesure : la fiche, et rien d'autre. */
  let cookieLecteur: string;
  /** Compte sans aucun rôle explicite : le salarié ordinaire. */
  let cookieSalarie: string;

  let managerUserId: string;

  let socle: { siteId: string; departementId: string };
  /** Le manager, son collaborateur direct, et un dossier hors de son équipe. */
  let chefId: string;
  let collaborateurId: string;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  const lireFiche = (id: string, cookieUtilise: string) =>
    request(app.getHttpServer())
      .get(url(`/employes/${id}`))
      .set('Cookie', cookieUtilise);

  const journalDe = (action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({ where: { action }, orderBy: { occurredAt: 'asc' } }),
    );

  const creerDossier = async (surcharge: Record<string, unknown> = {}): Promise<{ id: string }> =>
    runWithTenant(TENANT_A, () =>
      prisma.db.employee.create({
        data: {
          tenantId: TENANT_A,
          employeeNumber: 'E-000',
          firstName: 'Amina',
          lastName: 'Ben Salah',
          workEmail: 'amina@a.tn',
          jobTitle: 'Développeuse',
          departmentId: socle.departementId,
          siteId: socle.siteId,
          status: 'ACTIVE',
          hireDate: new Date('2026-03-01T00:00:00.000Z'),
          phone: '+216 20 000 000',
          personalPhone: '+216 20 111 111',
          address: '12 rue des Oliviers',
          city: 'Tunis',
          emergencyContactName: 'Sami',
          ...surcharge,
        },
        select: { id: true },
      }),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employeeSalary.deleteMany({});
      await prisma.db.department.updateMany({ where: {}, data: { managerEmployeeId: null } });
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.customField.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.rolePermission.deleteMany({});
      await prisma.db.role.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const creerCompte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    const rhUserId = await creerCompte('rh@a.tn');
    managerUserId = await creerCompte('manager@a.tn');
    const lecteurUserId = await creerCompte('lecteur@a.tn');
    const salarieUserId = await creerCompte('salarie@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rhUserId, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(managerUserId, ROLES.MANAGER);

      // Rôle sur mesure : il lit les fiches et **rien d'autre**. C'est le seul
      // moyen d'éprouver `CA-2` — tous les rôles système qui lisent une fiche
      // détiennent aussi l'organigramme.
      const lecteur = await prisma.db.role.create({
        data: {
          tenantId: TENANT_A,
          code: 'lecteur_fiche',
          label: 'Lecteur de fiches',
          isSystem: false,
          allowedScopes: ['ENTREPRISE'],
          defaultScope: 'ENTREPRISE',
        },
        select: { id: true },
      });
      await prisma.db.rolePermission.create({
        data: {
          tenantId: TENANT_A,
          roleId: lecteur.id,
          permissionCode: PERMISSIONS.EMPLOYES_FICHE_CONSULTER,
        },
      });
      await attributions.assign({
        userId: lecteurUserId,
        roleId: lecteur.id,
        scope: SCOPES.ENTREPRISE,
      });

      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Siège',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
        },
        select: { id: true },
      });
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });
      socle = { siteId: site.id, departementId: departement.id };
    });

    // Le manager, rattaché à son compte : sans ce lien (`HRP-038`), la portée
    // `equipe_directe` ne désigne personne.
    chefId = (
      await creerDossier({
        employeeNumber: 'M-001',
        firstName: 'Sami',
        lastName: 'Trabelsi',
        workEmail: 'sami@a.tn',
        jobTitle: 'Responsable',
        userId: managerUserId,
      })
    ).id;
    collaborateurId = (await creerDossier({ employeeNumber: 'E-001', managerId: chefId })).id;

    cookieRh = await cookie(rhUserId);
    cookieManager = await cookie(managerUserId);
    cookieLecteur = await cookie(lecteurUserId);
    cookieSalarie = await cookie(salarieUserId);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — l'en-tête
  // -------------------------------------------------------------------------

  describe('CA-1 — l’en-tête porte le contexte du dossier', () => {
    it('rend nom, poste, rattachements, statut et manager', async () => {
      const reponse = await lireFiche(collaborateurId, cookieRh);
      const fiche = reponse.body as FicheEmployeComplete;

      expect(reponse.status).toBe(200);
      expect(fiche.employe).toMatchObject({
        nom: 'Ben Salah',
        poste: 'Développeuse',
        departementId: socle.departementId,
        siteId: socle.siteId,
        statut: 'ACTIVE',
      });
      expect(fiche.manager).toMatchObject({ prenom: 'Sami', nom: 'Trabelsi', accessible: true });
    });

    it('rend `null` comme manager pour un dossier qui n’en a pas', async () => {
      const fiche = (await lireFiche(chefId, cookieRh)).body as FicheEmployeComplete;

      expect(fiche.manager).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — les onglets
  // -------------------------------------------------------------------------

  describe('CA-2 — un onglet sans permission n’apparaît pas et refuse l’appel direct', () => {
    it('n’annonce aucun onglet dont le contenu n’est pas encore livré', async () => {
      const fiche = (await lireFiche(collaborateurId, cookieLecteur)).body as FicheEmployeComplete;

      // Un onglet déclaré mais vide se clique et ne montre rien, ce qui se lit
      // comme une panne. L'historique professionnel exige son propre droit,
      // que ce rôle n'a pas. Congés, performance, objectifs et compétences
      // s'adossent à des permissions que tout le monde détient — c'est ensuite la portée qui
      // décide de ce que l'onglet montre.
      expect(fiche.onglets).toEqual([
        'informations',
        'equipe',
        'conges',
        'performance',
        'documents',
        'objectifs',
        'competences',
      ]);
    });

    it('refuse en 403 l’appel direct de l’onglet à qui ne lit pas les fiches', async () => {
      const refus = await request(app.getHttpServer())
        .get(url(`/employes/${chefId}/equipe`))
        .set('Cookie', cookieSalarie);

      // Le salarié n'a que le rôle Employé implicite : ni la fiche, ni son
      // onglet. Le refus vient de la garde, pas de l'écran.
      expect(refus.status).toBe(403);
      await lireFiche(chefId, cookieSalarie).expect(403);
    });

    it('ouvre l’onglet au lecteur de fiches', async () => {
      const fiche = (await lireFiche(collaborateurId, cookieRh)).body as FicheEmployeComplete;
      expect(fiche.onglets).toContain('equipe');

      const equipe = await request(app.getHttpServer())
        .get(url(`/employes/${chefId}/equipe`))
        .set('Cookie', cookieRh);

      expect(equipe.status).toBe(200);
      expect((equipe.body as EmployeFiche[]).map((membre) => membre.matricule)).toEqual(['E-001']);
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — la projection
  // -------------------------------------------------------------------------

  describe('CA-3 — un manager voit le professionnel, pas le personnel', () => {
    it('retire les coordonnées de la réponse, sans les vider', async () => {
      const fiche = (await lireFiche(collaborateurId, cookieManager)).body as FicheEmployeComplete;

      expect(fiche.employe.coordonneesLisibles).toBe(false);
      // **Absentes**, pas à `null` : un formulaire qui recevrait `null` les
      // renverrait telles quelles et effacerait des données jamais affichées.
      const clefs = Object.keys(fiche.employe);
      expect(clefs).not.toContain('adresse');
      expect(clefs).not.toContain('telephonePersonnel');
      expect(clefs).not.toContain('contactUrgenceNom');

      // Ce qui relève de l'organisation reste : un manager en a besoin.
      expect(fiche.employe).toMatchObject({ poste: 'Développeuse', emailPro: 'amina@a.tn' });
    });

    it('les rend au responsable RH, qui tient le dossier du personnel', async () => {
      const fiche = (await lireFiche(collaborateurId, cookieRh)).body as FicheEmployeComplete;

      expect(fiche.employe.coordonneesLisibles).toBe(true);
      expect(fiche.employe.adresse).toBe('12 rue des Oliviers');
    });

    it('refuse le salaire au manager', async () => {
      const refus = await request(app.getHttpServer())
        .get(url(`/employes/${collaborateurId}/salaire`))
        .set('Cookie', cookieManager);

      expect(refus.status).toBe(403);
    });

    it('applique la même projection à l’annuaire qu’à la fiche', async () => {
      // Sinon la liste divulguerait ce que la fiche retire — et c'est la
      // liste que l'on exporte.
      const equipe = await request(app.getHttpServer())
        .get(url(`/employes/${chefId}/equipe`))
        .set('Cookie', cookieManager);

      expect(Object.keys((equipe.body as EmployeFiche[])[0] ?? {})).not.toContain('adresse');
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — un dossier parti reste consultable
  // -------------------------------------------------------------------------

  describe('CA-4 — le dossier d’un parti se consulte encore', () => {
    it('rend le statut et la date de départ', async () => {
      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.update({
          where: { id: collaborateurId },
          data: { status: 'LEFT', departureDate: new Date('2026-06-30T00:00:00.000Z') },
        }),
      );

      const fiche = (await lireFiche(collaborateurId, cookieRh)).body as FicheEmployeComplete;

      // Un départ ne supprime rien (`HRP-036`) : le dossier reste lisible, et
      // c'est l'écran qui le passe en lecture seule.
      expect(fiche.employe).toMatchObject({ statut: 'LEFT', dateSortie: '2026-06-30' });
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — le lien vers le manager
  // -------------------------------------------------------------------------

  describe('CA-5 — le manager n’est cliquable que s’il est accessible', () => {
    it('nomme le manager sans le rendre accessible hors portée', async () => {
      const fiche = (await lireFiche(collaborateurId, cookieManager)).body as FicheEmployeComplete;

      // Le nom est rendu — `CA-1` l'exige — mais un manager n'appartient pas
      // à sa propre équipe directe : sa fiche lui est fermée.
      expect(fiche.manager).toMatchObject({ prenom: 'Sami', accessible: false });
      await lireFiche(chefId, cookieManager).expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // DoD — la consultation d'un champ sensible est consignée
  // -------------------------------------------------------------------------

  describe('consultation d’un champ sensible', () => {
    const declarerChampSensible = async (): Promise<void> => {
      await runWithTenant(TENANT_A, async () => {
        await prisma.db.customField.create({
          data: {
            tenantId: TENANT_A,
            code: 'DOSSIER_MEDICAL',
            label: 'Dossier médical',
            type: 'TEXT',
            sensitive: true,
          },
        });
        await prisma.db.employee.update({
          where: { id: collaborateurId },
          data: { customFields: { DOSSIER_MEDICAL: 'suivi particulier' } },
        });
      });
      await viderLeJournalDAudit(prisma);
    };

    it('consigne les codes livrés, jamais leurs valeurs', async () => {
      await declarerChampSensible();

      await lireFiche(collaborateurId, cookieRh).expect(200);

      const journal = await journalDe('consulter');
      expect(journal).toHaveLength(1);
      expect(journal[0]?.after).toEqual({ champsSensibles: ['DOSSIER_MEDICAL'] });
      // Le journal se relit : y recopier la valeur la rendrait lisible à qui
      // détient le droit d'audit sans détenir celui de lire ce champ.
      expect(JSON.stringify(journal[0]?.after)).not.toContain('suivi particulier');
    });

    it('n’écrit rien quand la lecture n’a livré aucun champ sensible', async () => {
      await lireFiche(collaborateurId, cookieRh).expect(200);

      expect(await journalDe('consulter')).toHaveLength(0);
    });

    it('n’écrit rien pour qui n’a pas le droit de les lire', async () => {
      await declarerChampSensible();

      await lireFiche(collaborateurId, cookieManager).expect(200);

      // La projection les a retirés : il n'y a rien à tracer, et une entrée
      // laisserait croire à un accès qui n'a pas eu lieu.
      expect(await journalDe('consulter')).toHaveLength(0);
    });
  });
});
