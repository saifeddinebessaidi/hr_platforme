import { Test } from '@nestjs/testing';
import {
  CHAMPS_ENTREPRISE_CONSOLE,
  ERROR_CODES,
  ROLES,
  SCOPES,
  type EntrepriseConsole,
  type Paginated,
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
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';

/**
 * Console opérateur — liste et recherche des entreprises (HRP-019).
 *
 * Montée telle qu'elle tourne : middlewares, garde globale, isolation. Deux
 * choses s'y vérifient qui ne se vérifient nulle part ailleurs — qu'un compte
 * **sans entreprise** obtient quelque chose, et qu'un compte **d'entreprise**
 * n'obtient rien. Les deux moitiés du cloisonnement de `HRP-022` se tiennent
 * là, et une seule d'entre elles ne prouverait rien.
 */
describe('Console opérateur — entreprises', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let operateur: string;
  let administrateur: string;
  let salarie: string;

  let cookieOperateur: string;
  let cookieAdministrateur: string;
  let cookieSalarie: string;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  const lister = (query = '', cookieUtilise = cookieOperateur) =>
    request(app.getHttpServer())
      .get(url(`/console/entreprises${query}`))
      .set('Cookie', cookieUtilise);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      // La hiérarchie réelle exige la table employé (`HRP-032`). Elle n'est
      // d'aucun usage ici : la console ne touche aucun modèle porté.
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    // Compte opérateur : aucune entreprise (`HRP-022`, CA-3).
    operateur = (
      await auth.createUser({ tenantId: null, email: 'ops@hrp.tn', password: MOT_DE_PASSE })
    ).id;
    administrateur = (
      await auth.createUser({ tenantId: TENANT_A, email: 'admin@a.tn', password: MOT_DE_PASSE })
    ).id;
    salarie = (
      await auth.createUser({ tenantId: TENANT_A, email: 'salarie@a.tn', password: MOT_DE_PASSE })
    ).id;

    await runWithTenant(TENANT_A, () =>
      module
        .get(RoleAssignmentService)
        .assignSystemRole(administrateur, ROLES.TENANT_ADMIN, SCOPES.ENTREPRISE),
    );

    cookieOperateur = await cookie(operateur);
    cookieAdministrateur = await cookie(administrateur);
    cookieSalarie = await cookie(salarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — l'opérateur voit la liste
  // -------------------------------------------------------------------------
  describe('CA-1 — liste paginée des entreprises', () => {
    it('rend les deux entreprises, avec leurs indicateurs d’exploitation', async () => {
      const reponse = await lister();
      const page = reponse.body as Paginated<EntrepriseConsole>;

      expect(reponse.status).toBe(200);
      expect(page.total).toBe(2);
      expect(page.page).toBe(1);
      expect(page.items.map((item) => item.nom)).toEqual(['Entreprise A', 'Entreprise B']);

      const premiere = page.items[0] as EntrepriseConsole;
      expect(premiere.identifiantLegal).toBe('A-000');
      expect(premiere.pays).toBe('TN');
      expect(premiere.statut).toBe('ACTIVE');
      expect(Date.parse(premiere.creeLe)).not.toBeNaN();
    });

    /**
     * Un **compte**, pas un employé nommé. Trois comptes existent dans
     * l'entreprise A, dont celui du salarié, et aucun dans l'entreprise B.
     */
    it('compte les comptes actifs, entreprise par entreprise', async () => {
      const page = (await lister()).body as Paginated<EntrepriseConsole>;
      const parNom = new Map(page.items.map((item) => [item.nom, item]));

      expect(parNom.get('Entreprise A')?.utilisateursActifs).toBe(2);
      expect(parNom.get('Entreprise B')?.utilisateursActifs).toBe(0);
    });

    /**
     * Nulle tant qu'aucun administrateur ne s'est connecté : une entreprise
     * créée dont personne n'a accepté l'invitation doit se voir comme telle.
     */
    const CONNEXION_ADMIN = '2026-03-01T09:00:00.000Z';

    it('rend la dernière connexion d’un administrateur', async () => {
      await runWithoutTenant('mise en place du cas de test', () =>
        prisma.db.user.update({
          where: { id: administrateur },
          data: { lastLoginAt: new Date(CONNEXION_ADMIN) },
        }),
      );

      const page = (await lister()).body as Paginated<EntrepriseConsole>;
      expect(page.items[0]?.derniereConnexionAdmin).toBe(CONNEXION_ADMIN);
    });

    /**
     * Nulle tant qu'aucun administrateur ne s'est connecté : une entreprise
     * créée dont personne n'a accepté l'invitation doit se voir comme telle.
     * L'entreprise B n'a aucun compte — c'est exactement ce cas.
     */
    it('laisse la date nulle quand aucun administrateur ne s’est connecté', async () => {
      const page = (await lister()).body as Paginated<EntrepriseConsole>;
      expect(page.items[1]?.nom).toBe('Entreprise B');
      expect(page.items[1]?.derniereConnexionAdmin).toBeNull();
    });

    /**
     * La connexion d'un salarié n'est pas celle d'un administrateur, **même
     * plus récente**. Sans cette distinction, l'indicateur dirait « ce client
     * est suivi » dès que n'importe qui se connecte — l'inverse de ce qu'on
     * lui demande.
     */
    it('ignore la connexion, même plus récente, d’un compte non administrateur', async () => {
      await runWithoutTenant('mise en place du cas de test', () =>
        prisma.db.user.update({
          where: { id: salarie },
          data: { lastLoginAt: new Date('2026-06-01T09:00:00.000Z') },
        }),
      );

      const page = (await lister()).body as Paginated<EntrepriseConsole>;
      expect(page.items[0]?.derniereConnexionAdmin).toBe(CONNEXION_ADMIN);
    });

    it('pagine, et rend un total qui ne dépend pas de la page', async () => {
      const premiere = (await lister('?page=1&pageSize=1')).body as Paginated<EntrepriseConsole>;
      const seconde = (await lister('?page=2&pageSize=1')).body as Paginated<EntrepriseConsole>;

      expect(premiere.items).toHaveLength(1);
      expect(seconde.items).toHaveLength(1);
      expect(premiere.total).toBe(2);
      expect(seconde.total).toBe(2);
      expect(premiere.items[0]?.id).not.toBe(seconde.items[0]?.id);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — la console est fermée à toute entreprise cliente
  // -------------------------------------------------------------------------
  describe('CA-2 — aucun utilisateur d’entreprise n’atteint la console', () => {
    it.each([
      ['Administrateur entreprise', () => cookieAdministrateur],
      ['salarié', () => cookieSalarie],
    ])('refuse un %s en 403', async (_role, cookieDuRole) => {
      const reponse = await lister('', cookieDuRole());

      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe(ERROR_CODES.FORBIDDEN);
      expect(reponse.body).not.toHaveProperty('items');
    });

    /**
     * 401 et non 403 : sans session, il manque une session, pas un droit. Le
     * navigateur doit aller se connecter.
     */
    it('refuse un appel sans session en 401', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/console/entreprises'));

      expect(reponse.status).toBe(401);
      expect(reponse.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — recherche et filtre exacts, compteur compris
  // -------------------------------------------------------------------------
  describe('CA-3 — recherche et filtres', () => {
    it('cherche par nom, sans tenir compte de la casse', async () => {
      const page = (await lister('?recherche=entreprise%20a')).body as Paginated<EntrepriseConsole>;

      expect(page.total).toBe(1);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.nom).toBe('Entreprise A');
    });

    it('cherche par identifiant légal', async () => {
      const page = (await lister('?recherche=B-000')).body as Paginated<EntrepriseConsole>;

      expect(page.total).toBe(1);
      expect(page.items[0]?.identifiantLegal).toBe('B-000');
    });

    it('rend une page vide, et un total nul, sur un terme sans correspondance', async () => {
      const page = (await lister('?recherche=inexistante')).body as Paginated<EntrepriseConsole>;

      expect(page.items).toEqual([]);
      expect(page.total).toBe(0);
    });

    it('filtre par statut, et le compteur suit', async () => {
      expect(((await lister('?statut=SUSPENDED')).body as Paginated<EntrepriseConsole>).total).toBe(
        0,
      );

      await runWithoutTenant('mise en place du cas de test', () =>
        prisma.db.tenant.update({ where: { id: TENANT_B }, data: { status: 'SUSPENDED' } }),
      );

      const suspendues = (await lister('?statut=SUSPENDED')).body as Paginated<EntrepriseConsole>;
      expect(suspendues.total).toBe(1);
      expect(suspendues.items[0]?.nom).toBe('Entreprise B');

      const actives = (await lister('?statut=ACTIVE')).body as Paginated<EntrepriseConsole>;
      expect(actives.total).toBe(1);
      expect(actives.items[0]?.nom).toBe('Entreprise A');

      await runWithoutTenant('mise en place du cas de test', () =>
        prisma.db.tenant.update({ where: { id: TENANT_B }, data: { status: 'ACTIVE' } }),
      );
    });

    it('refuse un statut hors énumération plutôt que de l’ignorer', async () => {
      const reponse = await lister('?statut=ARCHIVEE');

      expect(reponse.status).toBe(422);
      expect(reponse.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — aucune donnée RH dans la réponse
  // -------------------------------------------------------------------------
  describe('CA-4 — la réponse ne contient aucune donnée RH', () => {
    /**
     * Comparé au contrat figé dans `@hrp/shared`, et non à une liste réécrite
     * ici : un champ ajouté au contrat sans être décidé ferait échouer le
     * test du contrat, et un champ ajouté par le service sans être au contrat
     * fait échouer celui-ci.
     */
    it('ne rend que les champs du contrat, ni plus ni moins', async () => {
      const page = (await lister()).body as Paginated<EntrepriseConsole>;

      for (const item of page.items) {
        expect(Object.keys(item).sort()).toEqual([...CHAMPS_ENTREPRISE_CONSOLE].sort());
      }
    });

    /**
     * Sur le corps entier, sérialisé : une donnée RH qui se serait glissée
     * dans une structure imbriquée — une relation chargée par distraction —
     * échapperait à une comparaison de clés de premier niveau.
     */
    it('ne laisse filtrer ni adresse de compte, ni identifiant d’employé', async () => {
      const corps = JSON.stringify((await lister()).body);

      for (const fuite of ['admin@a.tn', 'salarie@a.tn', 'ops@hrp.tn', administrateur, salarie]) {
        expect(corps).not.toContain(fuite);
      }
    });

    it('ne nomme aucun champ de congé, d’évaluation, de salaire ou de prime', async () => {
      const corps = JSON.stringify((await lister()).body).toLowerCase();

      for (const terme of ['salaire', 'conge', 'evaluation', 'prime', 'employe', 'document']) {
        expect(corps).not.toContain(terme);
      }
    });
  });

  // -------------------------------------------------------------------------
  // Audit — l'accès à la console est tracé
  // -------------------------------------------------------------------------
  describe('journal d’audit', () => {
    const consultations = () =>
      runWithoutTenant('lecture du journal par la suite de tests', () =>
        prisma.db.journalAudit.findMany({
          where: { resourceType: 'entreprise', action: 'consulter' },
        }),
      );

    /**
     * Repérée par sa charge plutôt que par « la plus récente » : les écritures
     * des cas précédents sont détachées, elles peuvent paraître après
     * celle-ci, et un test qui prendrait la dernière ligne échouerait un jour
     * sur deux sans rien prouver de plus.
     */
    const trouver = async () =>
      (await consultations()).find(
        (entree) =>
          JSON.stringify(entree.after) ===
          JSON.stringify({ criteres: ['recherche'], resultats: 1 }),
      );

    it('consigne la consultation comme un acte de plateforme, sans tenant', async () => {
      await lister('?recherche=entreprise%20a');

      // L'écriture est détachée de la réponse — la trace ne doit pas faire
      // payer l'affichage : on attend qu'elle paraisse.
      await attendre(async () => (await trouver()) !== undefined);

      const entree = await trouver();
      expect(entree).toBeDefined();
      expect(entree?.tenantId).toBeNull();
      expect(entree?.actorUserId).toBe(operateur);
      expect(entree?.actorRoles).toEqual([ROLES.OPERATOR]);
    });

    it('ne consigne jamais le terme cherché, qui désigne un client (HRP-008)', async () => {
      await lister('?recherche=entreprise%20a');
      await attendre(async () => (await trouver()) !== undefined);

      const traces = JSON.stringify(await consultations()).toLowerCase();
      expect(traces).not.toContain('entreprise a');
    });
  });
});

/** Attend qu'une condition devienne vraie, sans dormir inutilement. */
async function attendre(condition: () => Promise<boolean>, limiteMs = 2000): Promise<void> {
  const fin = Date.now() + limiteMs;
  while (Date.now() < fin) {
    if (await condition()) return;
    await new Promise((resoudre) => setTimeout(resoudre, 20));
  }
  throw new Error('Condition non remplie dans le délai imparti.');
}
