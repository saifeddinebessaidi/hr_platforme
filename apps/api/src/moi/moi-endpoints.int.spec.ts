import { Test } from '@nestjs/testing';
import { CLES_IDENTIFIANT_EMPLOYE, REFUS_MOI, ROLES } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Mon espace — l'identité vient de la session (HRP-068, `RG-SEC-02`,
 * `TST-003`, `CA-ESP-02`).
 *
 * `CA-ESP-02` est exactement ce que ce fichier éprouve : un employé qui
 * modifie l'identifiant d'employé dans l'URL ou la requête obtient ses
 * propres données ou un refus, **jamais** celles d'un autre.
 *
 * Ce fichier porte le **test transverse** de `CA-5` : il énumère les routes
 * `moi/` depuis le routeur de Nest, et échoue si l'une d'elles déclare un
 * paramètre d'identifiant d'employé. C'est la forme qui compte — un test qui
 * aurait listé les endpoints à la main n'aurait protégé que ceux auxquels on
 * a pensé le jour où on l'a écrit.
 */
describe('Mon espace — l’identité vient de la session', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie = '';
  let cookieSansDossier = '';
  let cookieOperateur = '';
  let dossierCollegue = '';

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
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const creer = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    const compteSalarie = await creer('salarie@a.tn');
    const compteSansDossier = await creer('technique@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      // Un administrateur purement technique : il a des droits, pas de dossier.
      await attributions.assignSystemRole(compteSansDossier, ROLES.EMPLOYEE);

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
        data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
        select: { id: true },
      });

      const dossier = async (matricule: string, userId?: string) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: site.id,
              departmentId: departement.id,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(userId ? { userId } : {}),
            },
            select: { id: true },
          })
        ).id;

      await dossier('A-001', compteSalarie);
      dossierCollegue = await dossier('A-002');
    });

    // Un compte d'exploitation : aucune entreprise, donc aucun dossier
    // possible (`HRP-022`).
    const operateur = (
      await auth.createUser({ tenantId: null, email: 'ops@hrp.tn', password: MOT_DE_PASSE })
    ).id;

    cookieSalarie = `hrp_session=${(await auth.ouvrirSession(compteSalarie)).token}`;
    cookieSansDossier = `hrp_session=${(await auth.ouvrirSession(compteSansDossier)).token}`;
    cookieOperateur = `hrp_session=${(await auth.ouvrirSession(operateur)).token}`;
  });

  afterAll(async () => {
    await viderLeJournalDAudit(prisma);
    await resetDatabase(prisma);
    await app.close();
  });

  /**
   * Les routes `moi/`, **énumérées depuis le routeur** et non listées à la
   * main : un endpoint ajouté demain entre dans ce test sans que personne
   * l'y inscrive. Même mécanique que `permission-coverage` (`HRP-017`) et
   * que le cloisonnement des opérateurs (`HRP-022`).
   */
  function routesDeMonEspace(): { methode: string; chemin: string }[] {
    const serveur = app.getHttpServer() as {
      _events: { request: { router?: { stack?: unknown[] } } };
    };
    const routeur = serveur._events.request.router;
    const pile = (routeur?.stack ?? []) as {
      route?: { path?: string; methods?: Record<string, boolean> };
    }[];

    const routes: { methode: string; chemin: string }[] = [];
    for (const couche of pile) {
      const chemin = couche.route?.path;
      if (typeof chemin !== 'string') continue;
      if (!chemin.split('/').includes('moi')) continue;

      for (const [methode, actif] of Object.entries(couche.route?.methods ?? {})) {
        if (actif) routes.push({ methode: methode.toUpperCase(), chemin });
      }
    }
    return routes;
  }

  // -------------------------------------------------------------------------
  // CA-2, CA-5 — le test transverse
  // -------------------------------------------------------------------------

  it('trouve les routes de Mon espace — sinon ce test ne prouverait rien', () => {
    // Une borne basse : un test qui n'énumère rien passe toujours.
    expect(routesDeMonEspace().length).toBeGreaterThanOrEqual(4);
  });

  it('n’accepte aucun identifiant d’employé en paramètre de chemin — CA-2, CA-5', () => {
    const fautives = routesDeMonEspace().filter(({ chemin }) =>
      chemin
        .split('/')
        .filter((segment) => segment.startsWith(':'))
        .some(
          (segment) => CLES_IDENTIFIANT_EMPLOYE.includes(segment.slice(1)) || segment === ':id',
        ),
    );

    // `:id` est inclus dans le soupçon : **non nommé**, un identifiant sous
    // `moi/` ne peut désigner que l'employé, et l'accepter serait exactement
    // ce que `RG-SEC-02` interdit. Un paramètre qui dit ce qu'il désigne —
    // `:evaluationId` (`HRP-090`) — n'a pas cette ambiguïté : il reste
    // recoupé avec le dossier de la session côté service, et une ressource
    // d'autrui répond 404.
    expect(fautives).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // CA-1, CA-3 — TST-003
  // -------------------------------------------------------------------------

  it('refuse un identifiant d’employé passé en requête — CA-1, CA-3', async () => {
    const refus = await request(app.getHttpServer())
      .get(url(`/moi/soldes?employeId=${dossierCollegue}`))
      .set('Cookie', cookieSalarie)
      .expect(403);

    expect(regleDe(refus)).toBe(REFUS_MOI.IDENTIFIANT_REFUSE);
  });

  it('refuse toutes les graphies d’un identifiant — TST-003', async () => {
    for (const cle of CLES_IDENTIFIANT_EMPLOYE) {
      const refus = await request(app.getHttpServer())
        .get(url(`/moi/soldes?${cle}=${dossierCollegue}`))
        .set('Cookie', cookieSalarie)
        .expect(403);
      expect(regleDe(refus)).toBe(REFUS_MOI.IDENTIFIANT_REFUSE);
    }
  });

  it('rend ses propres données quand rien n’est passé — CA-1', async () => {
    // Le pendant du refus : sans identifiant, l'espace répond, et il répond
    // pour soi.
    await request(app.getHttpServer())
      .get(url('/moi/soldes'))
      .set('Cookie', cookieSalarie)
      .expect(200);
  });

  it('refuse un identifiant dans le corps d’une requête — CA-3', async () => {
    /*
     * Un corps sur un `GET`, à dessein : aucun endpoint de Mon espace
     * n'accepte de corps aujourd'hui, et router la requête vers un verbe
     * inexistant aurait répondu 404 **avant** la garde — le test n'aurait
     * alors rien prouvé. Ce qu'on éprouve ici est la lecture du corps par la
     * garde, qui protégera le premier endpoint de Mon espace à en accepter un.
     */
    const refus = await request(app.getHttpServer())
      .get(url('/moi/soldes'))
      .set('Cookie', cookieSalarie)
      .send({ employeId: dossierCollegue })
      .expect(403);

    expect(regleDe(refus)).toBe(REFUS_MOI.IDENTIFIANT_REFUSE);
  });

  // -------------------------------------------------------------------------
  // CA-4 — le compte sans dossier
  // -------------------------------------------------------------------------

  it('répond 403 à un opérateur plateforme — CA-4', async () => {
    /*
     * Le refus vient **en amont**, de la garde d'autorisation : un compte
     * d'exploitation ne détient aucune permission d'un domaine RH, et
     * `HRP-022` le refuse avec son entrée au journal d'audit. Mon espace n'a
     * donc rien à reprendre — ce qui est le bon partage : dupliquer le
     * cloisonnement aurait fait deux endroits où se tromper.
     */
    await request(app.getHttpServer())
      .get(url('/moi/soldes'))
      .set('Cookie', cookieOperateur)
      .expect(403);
  });

  it('répond 404 à un compte d’entreprise qui n’a pas encore de dossier', async () => {
    /*
     * La distinction tient à ce que `CA-4` nomme entre parenthèses. Un
     * administrateur purement technique regarde une **donnée absente** — il
     * n'a pas de solde —, pas une porte fermée ; `HRP-058` l'avait tranché
     * ainsi, et la suite de sécurité systématique (`HRP-020`) lirait un 403
     * comme un refus d'autorisation, ce qu'il n'est pas.
     */
    await request(app.getHttpServer())
      .get(url('/moi/soldes'))
      .set('Cookie', cookieSansDossier)
      .expect(404);
  });

  it('laisse ouverts les endpoints qui parlent du compte et non du dossier', async () => {
    // Une tâche de checklist peut être confiée à un rôle que tient un
    // administrateur sans dossier (`HRP-055`) : exiger un dossier de tout
    // Mon espace l'aurait enfermé dehors.
    await request(app.getHttpServer())
      .get(url('/moi/taches'))
      .set('Cookie', cookieSansDossier)
      .expect(200);

    await request(app.getHttpServer())
      .get(url('/moi/contexte'))
      .set('Cookie', cookieSansDossier)
      .expect(200);

    // Y compris pour un opérateur : son contexte est celui de sa console.
    await request(app.getHttpServer())
      .get(url('/moi/contexte'))
      .set('Cookie', cookieOperateur)
      .expect(200);
  });

  const regleDe = (reponse: request.Response): string =>
    String((reponse.body as { details?: { rule?: string }[] }).details?.[0]?.rule ?? '');
});
