import { ROLES, SCOPES, SYSTEM_ROLES, TENANT_SYSTEM_ROLES } from '@hrp/shared';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { AUDIT_ACTIONS } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { PermissionCatalogService } from './permission-catalog.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RolesService } from './roles.service';

/**
 * Seed des rôles par défaut, éprouvé sur la base (HRP-018).
 *
 * `HRP-016` a vérifié que le provisionnement crée des lignes ; ce fichier
 * vérifie **ce qu'elles contiennent** — la matrice de la documentation, rôle
 * par rôle — et ce qu'il advient quand on tente d'y toucher.
 */
describe('Rôles par défaut — intégration', () => {
  const prisma = new PrismaService();
  const audit = new AuditService(prisma);
  const catalogue = new PermissionCatalogService(prisma);
  const roles = new RolesService(prisma, audit);
  const attributions = new RoleAssignmentService(prisma);

  let compteA: string;

  const entreesAudit = () =>
    runWithoutTenant('contrôle', () =>
      prisma.db.journalAudit.findMany({ orderBy: { occurredAt: 'asc' } }),
    );

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);
    await catalogue.synchronize();

    compteA = (
      await runWithoutTenant('amorçage', () =>
        prisma.db.user.create({
          data: { tenantId: TENANT_A, email: 'admin@a.tn', passwordHash: 'x', status: 'ACTIVE' },
          select: { id: true },
        }),
      )
    ).id;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy();
  });

  // ---------------------------------------------------------------------------
  // CA-1
  // ---------------------------------------------------------------------------

  describe('initialisation d’une entreprise (CA-1)', () => {
    beforeAll(async () => {
      await runWithTenant(TENANT_A, () => roles.provisionSystemRoles(), {
        userId: compteA,
        roles: [ROLES.OPERATOR],
      });
    });

    it('crée les 8 rôles d’entreprise, marqués système', async () => {
      const crees = await runWithTenant(TENANT_A, () =>
        prisma.db.role.findMany({ select: { code: true, isSystem: true } }),
      );

      expect(crees.map((role) => role.code).sort()).toEqual(
        TENANT_SYSTEM_ROLES.map((role) => role.code).sort(),
      );
      expect(crees.every((role) => role.isSystem)).toBe(true);
    });

    it.each(TENANT_SYSTEM_ROLES.map((role) => [role.code] as const))(
      'donne à « %s » exactement les permissions de la matrice',
      async (code) => {
        const attendues = SYSTEM_ROLES.find((role) => role.code === code)?.permissions ?? [];

        const role = await runWithTenant(TENANT_A, () => roles.byCode(code));
        const accordees = await runWithTenant(TENANT_A, () =>
          prisma.db.rolePermission.findMany({
            where: { roleId: role.id },
            select: { permissionCode: true },
          }),
        );

        expect(accordees.map((ligne) => ligne.permissionCode).sort()).toEqual(
          [...attendues].sort(),
        );
      },
    );

    it('reporte la portée par défaut et les portées permises', async () => {
      const manager = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.MANAGER));

      expect(manager.defaultScope).toBe(SCOPES.EQUIPE_DIRECTE);
      expect(manager.allowedScopes.sort()).toEqual(
        [SCOPES.EQUIPE_DIRECTE, SCOPES.SOUS_ARBRE].sort(),
      );
    });

    it('consigne l’initialisation au journal d’audit', async () => {
      const initialisation = (await entreesAudit()).find(
        (entree) => entree.resourceType === 'role' && entree.action === AUDIT_ACTIONS.CREER,
      );

      expect(initialisation).toMatchObject({
        tenantId: TENANT_A,
        actorUserId: compteA,
        after: { crees: TENANT_SYSTEM_ROLES.length },
      });
    });

    it('n’écrit rien du tout si le provisionnement échoue', async () => {
      // Catalogue vidé : la clé étrangère de `role_permission` refusera chaque
      // permission, et la transaction entière doit partir avec.
      await runWithoutTenant('contrôle', async () => {
        await prisma.db.rolePermission.deleteMany({});
        await prisma.db.permission.deleteMany({});
      });

      const avant = (await entreesAudit()).length;

      await expect(runWithTenant(TENANT_B, () => roles.provisionSystemRoles())).rejects.toThrow();

      expect(await runWithTenant(TENANT_B, () => prisma.db.role.count())).toBe(0);
      expect((await entreesAudit()).length).toBe(avant);

      await catalogue.synchronize();
    });
  });

  // ---------------------------------------------------------------------------
  // CA-5
  // ---------------------------------------------------------------------------

  describe('suppression d’un rôle (CA-5)', () => {
    const creerRolePersonnalise = (code: string) =>
      runWithTenant(TENANT_A, () =>
        prisma.db.role.create({
          data: {
            tenantId: TENANT_A,
            code,
            label: 'Rôle maison',
            isSystem: false,
            allowedScopes: [SCOPES.ENTREPRISE],
            defaultScope: SCOPES.ENTREPRISE,
          },
          select: { id: true },
        }),
      );

    it('refuse de supprimer un rôle système', async () => {
      const manager = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.MANAGER));

      const echec = runWithTenant(TENANT_A, () => roles.supprimer(manager.id));

      await expect(echec).rejects.toBeInstanceOf(ApiException);
      // 409 et non 403 : personne ne détient ce droit, pas même le
      // propriétaire — ce n'est pas une question de permission.
      await expect(echec).rejects.toMatchObject({ status: 409 });
      expect(await runWithTenant(TENANT_A, () => roles.byCode(ROLES.MANAGER))).toBeTruthy();
    });

    it('laisse supprimer un rôle personnalisé non attribué', async () => {
      const { id } = await creerRolePersonnalise('role-maison');

      await runWithTenant(TENANT_A, () => roles.supprimer(id), { userId: compteA });

      expect(
        await runWithTenant(TENANT_A, () => prisma.db.role.findFirst({ where: { id } })),
      ).toBeNull();
    });

    it('refuse de supprimer un rôle encore attribué', async () => {
      const { id } = await creerRolePersonnalise('role-attribue');
      await runWithTenant(TENANT_A, () =>
        attributions.assign({ userId: compteA, roleId: id, scope: SCOPES.ENTREPRISE }),
      );

      await expect(runWithTenant(TENANT_A, () => roles.supprimer(id))).rejects.toMatchObject({
        status: 409,
      });
    });

    it('refuse de supprimer le rôle d’une autre entreprise — 404, jamais 403', async () => {
      const { id } = await creerRolePersonnalise('role-de-a');

      await expect(runWithTenant(TENANT_B, () => roles.supprimer(id))).rejects.toMatchObject({
        status: 404,
      });
    });
  });
});
