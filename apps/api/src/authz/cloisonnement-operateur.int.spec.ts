import { ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ERROR_CODES, PERMISSIONS, ROLES, SCOPES, isPlatformPermission } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { flushAuditEvents } from '../common/audit/audit-log';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';
import { inventaireDesRoutes, urlDe, type RouteDeclaree } from '../../test/route-inventory';
import { HierarchyService } from './hierarchy.service';
import { PermissionCatalogService } from './permission-catalog.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RolesService } from './roles.service';

/**
 * Cloisonnement de la console opérateur (HRP-022).
 *
 * Ce fichier est la **suite transverse** demandée par `CA-4`. Son objet n'est
 * pas de vérifier une liste d'endpoints connus mais de la construire : les
 * routes sont énumérées depuis le graphe de modules de l'application, puis
 * appelées avec une session d'opérateur. Un endpoint RH ajouté demain entre
 * donc dans la vérification sans que personne pense à l'y inscrire — et s'il
 * laissait passer l'opérateur, c'est ici que cela se verrait.
 *
 * La promesse mise à l'épreuve est celle que le client lit dans la
 * documentation : l'éditeur n'a aucun accès courant à ses données RH. Elle
 * tient à trois choses qui se vérifient ici ensemble — un compte sans
 * entreprise, des droits qui ne contiennent aucune permission RH, et une
 * garde qui refuse.
 */

/** Identifiant plausible substitué aux paramètres de route. */
const ID_QUELCONQUE = '01930000-0000-7000-8000-00000000f00d';

describe('Cloisonnement de la console opérateur', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';

  let operateur: string;
  let administrateur: string;
  let cookieOperateur: string;

  /** Routes exigeant une permission **RH**, découvertes dans l'application. */
  let routesRh: RouteDeclaree[];
  /** Routes exigeant une permission d'exploitation. Le témoin de contrôle. */
  let routesPlateforme: RouteDeclaree[];

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      // La hiérarchie réelle exige la table employé (`HRP-033`). Elle n'est
      // d'aucun usage ici : l'opérateur est refusé bien avant la portée.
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

    // Le compte opérateur : **aucune entreprise** (`CA-3`).
    operateur = (
      await auth.createUser({ tenantId: null, email: 'ops@hrp.tn', password: MOT_DE_PASSE })
    ).id;
    administrateur = (
      await auth.createUser({ tenantId: TENANT_A, email: 'admin@a.tn', password: MOT_DE_PASSE })
    ).id;
    await runWithTenant(TENANT_A, () =>
      attributions.assignSystemRole(administrateur, ROLES.TENANT_ADMIN),
    );

    cookieOperateur = `hrp_session=${(await auth.ouvrirSession(operateur)).token}`;

    const declarees = inventaireDesRoutes(
      module.get(ModulesContainer),
      module.get(Reflector),
    ).filter((route) => route.permission !== undefined);
    routesRh = declarees.filter((route) => !isPlatformPermission(route.permission!));
    routesPlateforme = declarees.filter((route) => isPlatformPermission(route.permission!));
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  /** Appelle une route déclarée, paramètres substitués. */
  function appeler(route: RouteDeclaree, cookie: string) {
    const url = `/${API_PREFIX}${urlDe(route, () => ID_QUELCONQUE)}`;
    const appel = request(app.getHttpServer())[route.methode](url).set('Cookie', cookie);
    // Un corps vide suffit : la garde s'exécute **avant** la validation, et
    // c'est précisément ce que ce ticket doit prouver — le refus ne dépend
    // pas de ce que l'appelant envoie.
    return route.methode === 'get' || route.methode === 'delete' ? appel : appel.send({});
  }

  // ---------------------------------------------------------------------------
  // CA-4 — la suite transverse elle-même
  // ---------------------------------------------------------------------------
  describe('CA-4 — énumération des endpoints RH', () => {
    /**
     * Garde-fou du garde-fou. Une énumération qui ne trouverait rien passerait
     * au vert en ne vérifiant rien — exactement la panne que ce ticket existe
     * pour empêcher.
     */
    it('découvre les routes RH de l’application', () => {
      expect(routesRh.length).toBeGreaterThan(0);
      expect(routesPlateforme.length).toBeGreaterThan(0);

      const noms = routesRh.map((route) => route.nom);
      expect(noms).toContain('AuditController.lister');
      expect(noms).toContain('NotificationController.lister');
      expect(noms).toContain('InvitationController.inviter');
    });

    it('refuse l’opérateur sur **chaque** endpoint RH', async () => {
      const passantes: string[] = [];

      for (const route of routesRh) {
        const reponse = await appeler(route, cookieOperateur);
        if (reponse.status !== 403 || reponse.body.code !== ERROR_CODES.FORBIDDEN) {
          passantes.push(`${route.nom} → ${reponse.status} ${reponse.body.code ?? ''}`);
        }
      }

      expect(passantes).toEqual([]);
      // Une requête par route, en série : la durée croît avec le produit.
    }, 60_000);

    /**
     * Sans ce contre-témoin, la suite précédente passerait au vert si la
     * console entière était cassée — « tout est refusé » n'est pas la règle,
     * « le RH est refusé » l'est.
     */
    it('laisse l’opérateur sur ses propres endpoints', async () => {
      const lecture = routesPlateforme.find(
        (route) => route.permission === PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE,
      );

      const reponse = await appeler(lecture!, cookieOperateur);
      expect(reponse.status).not.toBe(403);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-1 — un identifiant d'entreprise valide n'y change rien
  // ---------------------------------------------------------------------------
  describe('CA-1 — un identifiant d’entreprise valide ne change rien', () => {
    it('refuse la lecture du journal d’audit d’une entreprise existante', async () => {
      const reponse = await request(app.getHttpServer())
        .get(`/${API_PREFIX}/audit?resourceType=compte`)
        .set('Cookie', cookieOperateur);

      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe(ERROR_CODES.FORBIDDEN);
    });

    it('refuse l’invitation d’un utilisateur dans une entreprise existante', async () => {
      const reponse = await request(app.getHttpServer())
        .post(`/${API_PREFIX}/utilisateurs/invitations`)
        .set('Cookie', cookieOperateur)
        .send({
          invitations: [
            { email: 'cible@a.tn', roles: [{ code: ROLES.EMPLOYEE, scope: SCOPES.PROPRE }] },
          ],
        });

      expect(reponse.status).toBe(403);
    });

    /**
     * Les droits eux-mêmes, pas seulement leurs conséquences : un opérateur
     * dont les droits contiendraient `employes.fiche.consulter` serait refusé
     * aujourd'hui faute de portée tenant, et ouvert le jour où quelqu'un
     * corrigerait « le bug » qui l'empêche de lire ses propres tables.
     */
    it('ne lui accorde aucune permission hors du domaine plateforme', async () => {
      const reponse = await request(app.getHttpServer())
        .get(`/${API_PREFIX}/moi/contexte`)
        .set('Cookie', cookieOperateur);

      expect(reponse.status).toBe(200);
      const codes = Object.keys(reponse.body.permissions as Record<string, unknown>);
      expect(codes.length).toBeGreaterThan(0);
      expect(codes.filter((code) => !code.startsWith('plateforme.'))).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-3 — le compte opérateur n'est rattaché à rien
  // ---------------------------------------------------------------------------
  describe('CA-3 — un compte opérateur n’appartient à aucune entreprise', () => {
    it('porte un `tenant_id` nul', async () => {
      const compte = await runWithoutTenant('vérification de cloisonnement (test)', () =>
        prisma.db.user.findFirst({ where: { id: operateur }, select: { tenantId: true } }),
      );

      expect(compte?.tenantId).toBeNull();
    });

    it('ne détient aucune attribution de rôle', async () => {
      const nombre = await runWithoutTenant('vérification de cloisonnement (test)', () =>
        prisma.db.roleAssignment.count({ where: { userId: operateur } }),
      );

      expect(nombre).toBe(0);
    });

    it('refuse de lui attribuer un rôle d’entreprise, même hors portée', async () => {
      const role = await runWithTenant(TENANT_A, () =>
        prisma.db.role.findFirstOrThrow({
          where: { code: ROLES.TENANT_ADMIN },
          select: { id: true },
        }),
      );

      await expect(
        runWithoutTenant('tentative de rattachement (test)', () =>
          attributions.assign({ userId: operateur, roleId: role.id, scope: SCOPES.ENTREPRISE }),
        ),
      ).rejects.toMatchObject({ code: ERROR_CODES.BAD_REQUEST });

      const nombre = await runWithoutTenant('vérification de cloisonnement (test)', () =>
        prisma.db.roleAssignment.count({ where: { userId: operateur } }),
      );
      expect(nombre).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-2 — une permission RH ne s'enregistre pas sur un rôle de plateforme
  // ---------------------------------------------------------------------------
  describe('CA-2 — permissions attribuables à un rôle de portée plateforme', () => {
    let rolePlateforme: string;

    beforeAll(async () => {
      rolePlateforme = (
        await runWithTenant(TENANT_A, () =>
          prisma.db.role.create({
            data: {
              tenantId: TENANT_A,
              code: 'role_temoin_plateforme',
              label: 'Rôle témoin de plateforme',
              allowedScopes: [SCOPES.PLATEFORME],
              defaultScope: SCOPES.PLATEFORME,
            },
            select: { id: true },
          }),
        )
      ).id;
    });

    it('refuse une permission RH, au niveau de la base', async () => {
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.rolePermission.create({
            data: {
              tenantId: TENANT_A,
              roleId: rolePlateforme,
              permissionCode: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
            },
          }),
        ),
      ).rejects.toThrow(/HRP-022/);
    });

    it('accepte une permission d’exploitation sur ce même rôle', async () => {
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.rolePermission.create({
            data: {
              tenantId: TENANT_A,
              roleId: rolePlateforme,
              permissionCode: PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE,
            },
          }),
        ),
      ).resolves.toBeDefined();
    });

    it('refuse une permission d’exploitation sur un rôle d’entreprise', async () => {
      const role = await runWithTenant(TENANT_A, () =>
        prisma.db.role.findFirstOrThrow({ where: { code: ROLES.OWNER }, select: { id: true } }),
      );

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.rolePermission.create({
            data: {
              tenantId: TENANT_A,
              roleId: role.id,
              permissionCode: PERMISSIONS.PLATEFORME_ENTREPRISE_SUSPENDRE,
            },
          }),
        ),
      ).rejects.toThrow(/HRP-022/);
    });

    /**
     * Le cas le plus insidieux : un rôle attribuable des deux côtés n'a besoin
     * d'aucune permission interdite pour rouvrir la brèche.
     */
    it('refuse un rôle à la fois de plateforme et d’entreprise', async () => {
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.role.create({
            data: {
              tenantId: TENANT_A,
              code: 'role_temoin_melange',
              label: 'Rôle témoin mélangé',
              allowedScopes: [SCOPES.PLATEFORME, SCOPES.ENTREPRISE],
              defaultScope: SCOPES.ENTREPRISE,
            },
          }),
        ),
      ).rejects.toThrow(/role_portee_plateforme_exclusive/);
    });
  });

  // ---------------------------------------------------------------------------
  // Journal d'audit — DoD du ticket
  // ---------------------------------------------------------------------------
  describe('Les tentatives sont consignées au journal d’audit métier', () => {
    it('consigne un refus d’accès RH, hors du journal du client', async () => {
      await request(app.getHttpServer())
        .get(`/${API_PREFIX}/notifications`)
        .set('Cookie', cookieOperateur);
      await flushAuditEvents();

      const entrees = await runWithoutTenant('relecture du journal (test)', () =>
        prisma.db.journalAudit.findMany({
          where: {
            resourceType: AUDIT_RESOURCES.ENDPOINT,
            action: AUDIT_ACTIONS.ACCES_REFUSE,
            actorUserId: operateur,
          },
          select: { tenantId: true, resourceId: true, reason: true },
        }),
      );

      expect(entrees.length).toBeGreaterThan(0);
      // Entrée de **plateforme** : le journal d'une entreprise cliente ne se
      // remplit pas des gestes d'un tiers qui n'y est jamais entré.
      expect(entrees.every((entree) => entree.tenantId === null)).toBe(true);
      expect(entrees.some((entree) => entree.resourceId?.includes('/notifications'))).toBe(true);
      expect(
        entrees.some((entree) => entree.reason?.includes(PERMISSIONS.MOI_NOTIFICATIONS_CONSULTER)),
      ).toBe(true);
    });

    it('ne consigne rien quand l’opérateur reste chez lui', async () => {
      const avant = await runWithoutTenant('relecture du journal (test)', () =>
        prisma.db.journalAudit.count({
          where: { resourceType: AUDIT_RESOURCES.ENDPOINT, action: AUDIT_ACTIONS.ACCES_REFUSE },
        }),
      );

      await request(app.getHttpServer())
        .get(`/${API_PREFIX}/console/entreprises`)
        .set('Cookie', cookieOperateur);
      await flushAuditEvents();

      const apres = await runWithoutTenant('relecture du journal (test)', () =>
        prisma.db.journalAudit.count({
          where: { resourceType: AUDIT_RESOURCES.ENDPOINT, action: AUDIT_ACTIONS.ACCES_REFUSE },
        }),
      );

      expect(apres).toBe(avant);
    });
  });
});
