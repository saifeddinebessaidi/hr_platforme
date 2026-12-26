import { Test } from '@nestjs/testing';
import {
  CHAMPS_UTILISATEUR_ADMIN,
  ERROR_CODES,
  GARDE_DERNIER_PROPRIETAIRE,
  ROLES,
  SCOPES,
  type Paginated,
  type RoleAttribuable,
  type UtilisateurAdmin,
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
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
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
 * Administration des comptes (HRP-024, écran `PLT-USR-001`).
 *
 * Montée telle qu'elle tourne : middlewares, garde globale, isolation. Ce qui
 * se vérifie ici et nulle part ailleurs, c'est qu'une entreprise ne peut pas
 * se verrouiller elle-même — une panne dont on ne sort pas par l'écran, et
 * dont le seul remède serait une connexion de l'éditeur à la base, c'est-à-dire
 * exactement ce que `HRP-022` promet de ne pas faire.
 */
describe('Administration des comptes', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let audit: AuditService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let proprietaire: string;
  let administrateur: string;
  let responsableRh: string;
  let salarie: string;
  let etranger: string;

  let cookieProprietaire: string;
  let cookieAdministrateur: string;
  let cookieRh: string;
  let cookieSalarie: string;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  const lister = (query = '', cookieUtilise?: string) =>
    request(app.getHttpServer())
      .get(url(`/utilisateurs${query}`))
      .set('Cookie', cookieUtilise ?? cookieProprietaire);

  const changerRoles = (id: string, roles: unknown[], cookieUtilise?: string) =>
    request(app.getHttpServer())
      .patch(url(`/utilisateurs/${id}/roles`))
      .set('Cookie', cookieUtilise ?? cookieProprietaire)
      .send({ roles });

  const changerStatut = (id: string, statut: string, cookieUtilise?: string) =>
    request(app.getHttpServer())
      .patch(url(`/utilisateurs/${id}/statut`))
      .set('Cookie', cookieUtilise ?? cookieProprietaire)
      .send({ statut });

  /** Rôles détenus en base, pour vérifier qu'un refus n'a rien changé. */
  const rolesEnBase = async (userId: string): Promise<string[]> =>
    runWithTenant(TENANT_A, async () => {
      const lignes = await prisma.db.roleAssignment.findMany({
        where: { userId },
        select: { role: { select: { code: true } } },
      });
      return lignes.map((ligne) => ligne.role.code).sort();
    });

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      // La hiérarchie réelle exige la table employé (`HRP-033`). Aucun modèle
      // porté n'est touché ici : l'administration des comptes relève de la
      // permission, pas du périmètre de données.
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);
    audit = module.get(AuditService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.emailMessage.deleteMany({});
      await prisma.db.passwordResetToken.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
    });
    // Avant les comptes : le journal référence son acteur en `onDelete:
    // Restrict`, pour qu'aucune suppression n'efface la trace d'un acte.
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    const creer = async (email: string, tenantId: string, statut?: 'INVITED' | 'DISABLED') => {
      const compte = await auth.createUser({ tenantId, email, password: MOT_DE_PASSE });
      if (statut) {
        await runWithoutTenant('amorçage (test)', () =>
          prisma.db.user.update({ where: { id: compte.id }, data: { status: statut } }),
        );
      }
      return compte.id;
    };

    proprietaire = await creer('proprio@a.tn', TENANT_A);
    administrateur = await creer('admin@a.tn', TENANT_A);
    responsableRh = await creer('rh@a.tn', TENANT_A);
    salarie = await creer('salarie@a.tn', TENANT_A);
    etranger = await creer('admin@b.tn', TENANT_B);

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(proprietaire, ROLES.OWNER);
      await attributions.assignSystemRole(administrateur, ROLES.TENANT_ADMIN);
      await attributions.assignSystemRole(responsableRh, ROLES.HR_MANAGER);
    });
    await runWithTenant(TENANT_B, () =>
      attributions.assignSystemRole(etranger, ROLES.TENANT_ADMIN),
    );

    cookieProprietaire = await cookie(proprietaire);
    cookieAdministrateur = await cookie(administrateur);
    cookieRh = await cookie(responsableRh);
    cookieSalarie = await cookie(salarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // ---------------------------------------------------------------------------
  // CA-1 — la liste
  // ---------------------------------------------------------------------------
  describe('CA-1 — liste, recherche et filtres', () => {
    it('rend chaque compte avec son statut, ses rôles portés et sa dernière connexion', async () => {
      const reponse = await lister();
      expect(reponse.status).toBe(200);

      const page = reponse.body as Paginated<UtilisateurAdmin>;
      expect(page.total).toBe(4);

      const ligne = page.items.find((item) => item.id === administrateur)!;
      expect(ligne.email).toBe('admin@a.tn');
      expect(ligne.statut).toBe('ACTIVE');
      expect(ligne.roles).toEqual([
        { code: ROLES.TENANT_ADMIN, scope: SCOPES.ENTREPRISE, scopeRef: null },
      ]);
      expect(ligne).toHaveProperty('derniereConnexion');
    });

    /**
     * Le contrat est comparé **champ par champ** : une empreinte de mot de
     * passe ou un secret MFA ajoutés par mégarde à la projection doivent faire
     * échouer la suite, pas partir sur le réseau.
     */
    it('n’envoie que les champs du contrat', async () => {
      const page = (await lister()).body as Paginated<UtilisateurAdmin>;

      for (const ligne of page.items) {
        expect(Object.keys(ligne).sort()).toEqual([...CHAMPS_UTILISATEUR_ADMIN].sort());
      }
    });

    it('rend les rôles attribuables, ceux de l’entreprise compris, sans Employé', async () => {
      await runWithTenant(TENANT_A, async () =>
        prisma.db.role.create({
          data: {
            tenantId: TENANT_A,
            code: 'rh_paie',
            label: 'RH paie',
            allowedScopes: ['ENTREPRISE'],
            defaultScope: 'ENTREPRISE',
          },
        }),
      );
      const lire = (cookieUtilise: string) =>
        request(app.getHttpServer()).get(url('/utilisateurs/roles')).set('Cookie', cookieUtilise);

      const reponse = await lire(cookieAdministrateur).expect(200);
      const codes = (reponse.body as RoleAttribuable[]).map((role) => role.code);
      expect(codes).toContain(ROLES.HR_MANAGER);
      expect(codes.at(-1)).toBe('rh_paie');
      expect(codes).not.toContain(ROLES.EMPLOYEE);
      await lire(cookieSalarie).expect(403);

      const compte = ((await lister('?recherche=salarie')).body as Paginated<UtilisateurAdmin>)
        .items[0]!;
      await changerRoles(compte.id, [{ code: 'rh_paie' }], cookieAdministrateur).expect(200);
      await changerRoles(compte.id, [], cookieAdministrateur).expect(200);
      await runWithTenant(TENANT_A, async () =>
        prisma.db.role.deleteMany({ where: { code: 'rh_paie' } }),
      );
    });

    it('cherche sur l’adresse sans distinguer la casse', async () => {
      const page = (await lister('?recherche=ADMIN')).body as Paginated<UtilisateurAdmin>;

      expect(page.total).toBe(1);
      expect(page.items[0]!.email).toBe('admin@a.tn');
    });

    it('filtre par statut', async () => {
      await changerStatut(salarie, 'DISABLED');

      const page = (await lister('?statut=DISABLED')).body as Paginated<UtilisateurAdmin>;
      expect(page.items.map((ligne) => ligne.id)).toEqual([salarie]);
    });

    it('filtre par rôle, et retient les comptes qui le détiennent parmi d’autres', async () => {
      await changerRoles(responsableRh, [
        { code: ROLES.HR_MANAGER, scope: SCOPES.ENTREPRISE },
        { code: ROLES.MANAGER, scope: SCOPES.EQUIPE_DIRECTE },
      ]);

      const page = (await lister(`?role=${ROLES.MANAGER}`)).body as Paginated<UtilisateurAdmin>;
      expect(page.items.map((ligne) => ligne.id)).toEqual([responsableRh]);
    });

    it('ne montre aucun compte d’une autre entreprise', async () => {
      const page = (await lister()).body as Paginated<UtilisateurAdmin>;

      expect(page.items.map((ligne) => ligne.id)).not.toContain(etranger);
      expect(page.items.every((ligne) => ligne.email.endsWith('@a.tn'))).toBe(true);
    });

    it('répond 404 sur un compte d’une autre entreprise, jamais 403', async () => {
      const reponse = await changerStatut(etranger, 'DISABLED');

      expect(reponse.status).toBe(404);
      expect(reponse.body.code).toBe(ERROR_CODES.NOT_FOUND);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-2 — les garde-fous
  // ---------------------------------------------------------------------------
  describe('CA-2 — l’entreprise reste administrable', () => {
    it('refuse au dernier Propriétaire de se retirer son rôle, sans rien changer', async () => {
      const reponse = await changerRoles(proprietaire, [
        { code: ROLES.HR_MANAGER, scope: SCOPES.ENTREPRISE },
      ]);

      expect(reponse.status).toBe(409);
      expect(reponse.body.code).toBe(ERROR_CODES.CONFLICT);
      expect(reponse.body.details[0]).toMatchObject({
        rule: GARDE_DERNIER_PROPRIETAIRE,
        params: { surSoiMeme: true },
      });

      // Un refus ne doit rien laisser derrière lui : la table rase et la
      // réécriture tiennent dans la même transaction.
      expect(await rolesEnBase(proprietaire)).toEqual([ROLES.OWNER]);
    });

    /** La règle porte sur la population : la même panne sur le compte du voisin. */
    it('refuse à un administrateur de retirer le rôle du dernier Propriétaire', async () => {
      const reponse = await changerRoles(proprietaire, [], cookieAdministrateur);

      expect(reponse.status).toBe(409);
      expect(reponse.body.details[0]).toMatchObject({
        rule: GARDE_DERNIER_PROPRIETAIRE,
        params: { surSoiMeme: false },
      });
    });

    it('refuse de désactiver le dernier Propriétaire', async () => {
      const reponse = await changerStatut(proprietaire, 'DISABLED', cookieAdministrateur);

      expect(reponse.status).toBe(409);
      expect(reponse.body.details[0].rule).toBe(GARDE_DERNIER_PROPRIETAIRE);
    });

    it('laisse passer dès qu’un second Propriétaire actif existe', async () => {
      await changerRoles(administrateur, [{ code: ROLES.OWNER, scope: SCOPES.ENTREPRISE }]);

      const reponse = await changerRoles(proprietaire, [
        { code: ROLES.HR_MANAGER, scope: SCOPES.ENTREPRISE },
      ]);

      expect(reponse.status).toBe(200);
      expect(await rolesEnBase(proprietaire)).toEqual([ROLES.HR_MANAGER]);
    });

    /**
     * Un Propriétaire qui n'a jamais accepté son invitation ne peut rouvrir
     * l'accès de personne : il ne tient aucun invariant.
     */
    it('ne compte pas un Propriétaire encore invité', async () => {
      await runWithoutTenant('amorçage (test)', () =>
        prisma.db.user.update({ where: { id: administrateur }, data: { status: 'INVITED' } }),
      );
      await changerRoles(administrateur, [{ code: ROLES.OWNER, scope: SCOPES.ENTREPRISE }]);

      const reponse = await changerRoles(proprietaire, []);
      expect(reponse.status).toBe(409);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-3 — désactivation
  // ---------------------------------------------------------------------------
  describe('CA-3 — un compte désactivé n’a plus accès', () => {
    it('ferme ses sessions et refuse sa connexion', async () => {
      // Session déjà ouverte, et qui fonctionne.
      expect(
        (await request(app.getHttpServer()).get(url('/moi/contexte')).set('Cookie', cookieSalarie))
          .status,
      ).toBe(200);

      expect((await changerStatut(salarie, 'DISABLED')).status).toBe(200);

      // 401 et non 403 : il manque une session, pas un droit. Le navigateur
      // doit aller se connecter, pas afficher « accès refusé ».
      const apres = await request(app.getHttpServer())
        .get(url('/moi/contexte'))
        .set('Cookie', cookieSalarie);
      expect(apres.status).toBe(401);

      const fermees = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.session.count({ where: { userId: salarie, revokedAt: null } }),
      );
      expect(fermees).toBe(0);

      const connexion = await request(app.getHttpServer())
        .post(url('/auth/login'))
        .send({ entreprise: 'entreprise-a', email: 'salarie@a.tn', password: MOT_DE_PASSE });
      expect(connexion.status).toBe(401);
      expect(connexion.headers['set-cookie']).toBeUndefined();
    });

    it('réactive un compte désactivé, qui retrouve ses rôles', async () => {
      await changerRoles(salarie, [{ code: ROLES.MANAGER, scope: SCOPES.EQUIPE_DIRECTE }]);
      await changerStatut(salarie, 'DISABLED');

      const reponse = await changerStatut(salarie, 'ACTIVE');
      expect(reponse.status).toBe(200);
      expect((reponse.body.compte as UtilisateurAdmin).statut).toBe('ACTIVE');
      // Les rôles ne sont pas détruits par la désactivation : le compte est
      // conservé pour l'audit, et la réactivation n'a rien à reconstituer.
      expect(await rolesEnBase(salarie)).toEqual([ROLES.MANAGER]);
    });

    it('refuse de rejouer l’état courant', async () => {
      const reponse = await changerStatut(salarie, 'ACTIVE');

      expect(reponse.status).toBe(409);
      expect(reponse.body.details[0].rule).toBe('deja-dans-cet-etat');
    });

    it('n’active pas de force un compte qui n’a pas accepté son invitation', async () => {
      await runWithoutTenant('amorçage (test)', () =>
        prisma.db.user.update({ where: { id: salarie }, data: { status: 'INVITED' } }),
      );

      const reponse = await changerStatut(salarie, 'ACTIVE');
      expect(reponse.status).toBe(409);
      expect(reponse.body.details[0].rule).toBe('invitation-non-acceptee');
    });
  });

  // ---------------------------------------------------------------------------
  // CA-4 — effet immédiat et audit
  // ---------------------------------------------------------------------------
  describe('CA-4 — un changement de rôle prend effet sans reconnexion', () => {
    it('ouvre un endpoint à la requête suivante, avec le même cookie', async () => {
      const avant = await lister('', cookieSalarie);
      expect(avant.status).toBe(403);

      await changerRoles(salarie, [{ code: ROLES.TENANT_ADMIN, scope: SCOPES.ENTREPRISE }]);

      // **Même cookie**, aucune reconnexion : les droits ne sont pas recopiés
      // dans la session, ils sont recalculés à chaque requête (`HRP-016`).
      const apres = await lister('', cookieSalarie);
      expect(apres.status).toBe(200);
    });

    it('consigne l’ancien et le nouveau jeu de rôles', async () => {
      await changerRoles(responsableRh, [{ code: ROLES.MANAGER, scope: SCOPES.EQUIPE_DIRECTE }]);

      const entrees = await runWithTenant(TENANT_A, () =>
        audit.rechercher(
          { resourceType: AUDIT_RESOURCES.ATTRIBUTION, resourceId: responsableRh },
          { page: 1, pageSize: 10 },
        ),
      );

      const entree = entrees.items.find((item) => item.action === AUDIT_ACTIONS.MODIFIER)!;
      expect(entree.actorUserId).toBe(proprietaire);
      expect(entree.before).toEqual({ roles: [`${ROLES.HR_MANAGER}@${SCOPES.ENTREPRISE}`] });
      expect(entree.after).toEqual({ roles: [`${ROLES.MANAGER}@${SCOPES.EQUIPE_DIRECTE}`] });
    });

    it('consigne la désactivation, avant et après', async () => {
      await changerStatut(salarie, 'DISABLED');

      const entrees = await runWithTenant(TENANT_A, () =>
        audit.rechercher(
          { resourceType: AUDIT_RESOURCES.COMPTE, resourceId: salarie },
          { page: 1, pageSize: 10 },
        ),
      );

      // Deux entrées : l'intention (le statut change) et le constat de la
      // coupure (`HRP-025`). C'est la première qui porte l'avant / après.
      expect(entrees.items.find((item) => item.action === AUDIT_ACTIONS.MODIFIER)).toMatchObject({
        actorUserId: proprietaire,
        before: { statut: 'ACTIVE' },
        after: { statut: 'DISABLED' },
      });
    });

    it('refuse une portée incompatible avec le rôle', async () => {
      // « Manager de toute l'entreprise » n'est pas un manager (`HRP-016`, CA-3).
      const reponse = await changerRoles(salarie, [
        { code: ROLES.MANAGER, scope: SCOPES.PLATEFORME },
      ]);

      expect(reponse.status).toBe(400);
      expect(await rolesEnBase(salarie)).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-5 — réinitialisation forcée
  // ---------------------------------------------------------------------------
  describe('CA-5 — réinitialisation forcée', () => {
    it('met un courriel en file et n’affiche aucun mot de passe', async () => {
      const reponse = await request(app.getHttpServer())
        .post(url(`/utilisateurs/${salarie}/reinitialiser-mot-de-passe`))
        .set('Cookie', cookieProprietaire);

      expect(reponse.status).toBe(204);
      expect(reponse.body).toEqual({});
      expect(JSON.stringify(reponse.body)).not.toContain('password');

      const courriels = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.emailMessage.findMany({ select: { recipient: true, template: true } }),
      );
      expect(courriels).toEqual([
        { recipient: 'salarie@a.tn', template: 'reinitialisation-mot-de-passe' },
      ]);

      const jetons = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.passwordResetToken.count({ where: { userId: salarie, usedAt: null } }),
      );
      expect(jetons).toBe(1);
    });

    it('refuse de rouvrir la porte d’un compte désactivé', async () => {
      await changerStatut(salarie, 'DISABLED');

      const reponse = await request(app.getHttpServer())
        .post(url(`/utilisateurs/${salarie}/reinitialiser-mot-de-passe`))
        .set('Cookie', cookieProprietaire);

      expect(reponse.status).toBe(409);
      expect(reponse.body.details[0].rule).toBe('compte-non-actif');
    });
  });

  // ---------------------------------------------------------------------------
  // CA-6 — autorisation
  // ---------------------------------------------------------------------------
  describe('CA-6 — l’écran est fermé sans permission d’administration', () => {
    it('refuse un Responsable RH', async () => {
      const reponse = await lister('', cookieRh);

      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe(ERROR_CODES.FORBIDDEN);
    });

    it('refuse un salarié sur chacune des écritures', async () => {
      const refus = await Promise.all([
        changerRoles(salarie, [], cookieSalarie),
        changerStatut(administrateur, 'DISABLED', cookieSalarie),
        request(app.getHttpServer())
          .post(url(`/utilisateurs/${administrateur}/reinitialiser-mot-de-passe`))
          .set('Cookie', cookieSalarie),
      ]);

      expect(refus.map((reponse) => reponse.status)).toEqual([403, 403, 403]);
    });

    /**
     * Les trois écritures ne partagent pas la même permission : confier la
     * consultation de l'annuaire n'est pas confier la coupure d'un accès.
     */
    it('sépare la consultation, la modification et la désactivation', async () => {
      await changerRoles(salarie, [{ code: ROLES.AUDITOR, scope: SCOPES.ENTREPRISE }]);

      // L'Auditeur ne détient aucune permission d'administration des comptes.
      expect((await lister('', cookieSalarie)).status).toBe(403);
    });
  });
});
