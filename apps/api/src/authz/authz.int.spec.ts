import { PERMISSIONS, ROLES, SCOPES, TENANT_SYSTEM_ROLES } from '@hrp/shared';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { PermissionCatalogService } from './permission-catalog.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RolesService } from './roles.service';

/**
 * Modèle d'autorisation éprouvé **sur la base** (HRP-016).
 *
 * Les tests unitaires de `@hrp/shared` vérifient le calcul ; ceux-ci
 * vérifient ce que PostgreSQL stocke et renvoie, cloisonnement compris.
 */
describe('Rôles, permissions et attributions — intégration', () => {
  const prisma = new PrismaService();
  const catalogue = new PermissionCatalogService(prisma);
  const roles = new RolesService(prisma, new AuditService(prisma));
  const attributions = new RoleAssignmentService(prisma);

  let userA: string;
  let userB: string;

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);
    await catalogue.synchronize();

    const creer = (tenantId: string, email: string) =>
      runWithoutTenant('amorçage des tests', () =>
        prisma.db.user.create({
          data: { tenantId, email, passwordHash: 'x', status: 'ACTIVE' },
          select: { id: true },
        }),
      );

    userA = (await creer(TENANT_A, 'manager@a.tn')).id;
    userB = (await creer(TENANT_B, 'manager@b.tn')).id;

    await runWithTenant(TENANT_A, () => roles.provisionSystemRoles());
    await runWithTenant(TENANT_B, () => roles.provisionSystemRoles());
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy();
  });

  describe('provisionnement', () => {
    it('donne à chaque entreprise sa copie des rôles système', async () => {
      const dansA = await runWithTenant(TENANT_A, () => prisma.db.role.count());
      const dansB = await runWithTenant(TENANT_B, () => prisma.db.role.count());

      expect(dansA).toBe(TENANT_SYSTEM_ROLES.length);
      expect(dansB).toBe(TENANT_SYSTEM_ROLES.length);
    });

    it('ne provisionne pas le rôle d’exploitation de la plateforme', async () => {
      const operateur = await runWithTenant(TENANT_A, () =>
        prisma.db.role.findFirst({ where: { code: ROLES.OPERATOR } }),
      );
      expect(operateur).toBeNull();
    });

    it('est idempotent', async () => {
      const rapport = await runWithTenant(TENANT_A, () => roles.provisionSystemRoles());
      expect(rapport.created).toBe(0);
      expect(rapport.updated).toBe(TENANT_SYSTEM_ROLES.length);

      const total = await runWithTenant(TENANT_A, () => prisma.db.role.count());
      expect(total).toBe(TENANT_SYSTEM_ROLES.length);
    });

    it('rattache à chaque rôle les permissions de sa définition', async () => {
      const manager = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.MANAGER));
      const accordees = await runWithTenant(TENANT_A, () =>
        prisma.db.rolePermission.findMany({
          where: { roleId: manager.id },
          select: { permissionCode: true },
        }),
      );

      const codes = accordees.map((ligne) => ligne.permissionCode);
      expect(codes).toContain(PERMISSIONS.CONGES_DEMANDE_VALIDER);
      expect(codes).toContain(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR);
      expect(codes).not.toContain(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);
    });
  });

  describe('attribution', () => {
    // CA-3
    it('refuse une portée incompatible avec le rôle', async () => {
      const manager = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.MANAGER));

      await expect(
        runWithTenant(TENANT_A, () =>
          attributions.assign({ userId: userA, roleId: manager.id, scope: SCOPES.ENTREPRISE }),
        ),
      ).rejects.toMatchObject({ status: 400 });

      const posees = await runWithTenant(TENANT_A, () => prisma.db.roleAssignment.count());
      expect(posees).toBe(0);
    });

    it('refuse une portée départementale sans département', async () => {
      const charge = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.HR_OFFICER));

      await expect(
        runWithTenant(TENANT_A, () =>
          attributions.assign({ userId: userA, roleId: charge.id, scope: SCOPES.DEPARTEMENT }),
        ),
      ).rejects.toBeInstanceOf(ApiException);
    });

    it('accepte une portée permise et n’en crée qu’une', async () => {
      const manager = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.MANAGER));

      const premiere = await runWithTenant(TENANT_A, () =>
        attributions.assign({ userId: userA, roleId: manager.id, scope: SCOPES.EQUIPE_DIRECTE }),
      );
      const seconde = await runWithTenant(TENANT_A, () =>
        attributions.assign({ userId: userA, roleId: manager.id, scope: SCOPES.EQUIPE_DIRECTE }),
      );

      expect(seconde.id).toBe(premiere.id);
    });

    // HRP-011, CA-1 : une ressource d'une autre entreprise est introuvable.
    it('refuse d’attribuer un rôle d’une autre entreprise', async () => {
      const managerDeB = await runWithTenant(TENANT_B, () => roles.byCode(ROLES.MANAGER));

      await expect(
        runWithTenant(TENANT_A, () =>
          attributions.assign({
            userId: userA,
            roleId: managerDeB.id,
            scope: SCOPES.EQUIPE_DIRECTE,
          }),
        ),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('refuse d’attribuer un rôle à un compte d’une autre entreprise', async () => {
      const manager = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.MANAGER));

      await expect(
        runWithTenant(TENANT_A, () =>
          attributions.assign({ userId: userB, roleId: manager.id, scope: SCOPES.EQUIPE_DIRECTE }),
        ),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('droits effectifs', () => {
    // CA-1
    it('retient la portée la plus large pour une permission commune', async () => {
      const rh = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.HR_MANAGER));
      await runWithTenant(TENANT_A, () =>
        attributions.assign({ userId: userA, roleId: rh.id, scope: SCOPES.ENTREPRISE }),
      );

      const droits = await runWithTenant(TENANT_A, () => attributions.effectiveRightsFor(userA));

      expect(droits.get(PERMISSIONS.CONGES_DEMANDE_VALIDER)?.scope).toBe(SCOPES.ENTREPRISE);
      // Permission du seul rôle Manager : elle garde sa portée.
      expect(droits.get(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)?.scope).toBe(
        SCOPES.EQUIPE_DIRECTE,
      );
    });

    // CA-4
    it('ajoute le rôle Employé à un compte sans aucune attribution', async () => {
      const droits = await runWithTenant(TENANT_B, () => attributions.effectiveRightsFor(userB));
      const roles = await runWithTenant(TENANT_B, () => attributions.rolesFor(userB));

      expect(droits.get(PERMISSIONS.MOI_DOSSIER_CONSULTER)?.scope).toBe(SCOPES.PROPRE);
      expect(roles).toEqual([ROLES.EMPLOYEE]);
    });

    it('ne voit pas les attributions d’une autre entreprise', async () => {
      const depuisB = await runWithTenant(TENANT_B, () => attributions.assignmentsFor(userA));
      expect(depuisB).toEqual([]);
    });

    it('retire les droits avec l’attribution', async () => {
      const manager = await runWithTenant(TENANT_B, () => roles.byCode(ROLES.MANAGER));
      const posee = await runWithTenant(TENANT_B, () =>
        attributions.assign({ userId: userB, roleId: manager.id, scope: SCOPES.EQUIPE_DIRECTE }),
      );

      await runWithTenant(TENANT_B, () => attributions.revoke(posee.id));
      const droits = await runWithTenant(TENANT_B, () => attributions.effectiveRightsFor(userB));

      expect(droits.has(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)).toBe(false);
    });
  });

  describe('catalogue en base', () => {
    it('est le miroir du catalogue partagé', async () => {
      const lignes = await runWithoutTenant('contrôle', () => prisma.db.permission.findMany({}));
      const sensibles = lignes.filter((ligne) => ligne.sensitive).map((ligne) => ligne.code);

      expect(lignes.length).toBeGreaterThan(0);
      expect(sensibles).toContain(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);
      expect(lignes.every((ligne) => ligne.code.split('.').length === 3)).toBe(true);
    });

    it('est rejouable sans doublon', async () => {
      const avant = await runWithoutTenant('contrôle', () => prisma.db.permission.count());
      await catalogue.synchronize();
      const apres = await runWithoutTenant('contrôle', () => prisma.db.permission.count());

      expect(apres).toBe(avant);
    });
  });
});
