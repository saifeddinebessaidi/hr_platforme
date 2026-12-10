import {
  ALL_PERMISSIONS,
  SCOPES,
  SENSITIVE_PERMISSIONS,
  TENANT_SYSTEM_ROLES,
  permissionDomain,
  type Scope,
} from '@hrp/shared';
import { PERMISSION_LABELS } from '../../../src/authz/permission-labels';
import { defineFragment } from '../runner';
import { TENANT_PRINCIPAL, TENANT_VOISIN } from './tenants';

/**
 * Catalogue de permissions, rôles système et attributions de démonstration
 * (HRP-016).
 *
 * Le fragment écrit avec le client **brut** et un `tenant_id` explicite, comme
 * les autres : le seed est transverse par nature, il peuple plusieurs
 * entreprises d'un coup. Les services `RolesService` et `RoleAssignmentService`
 * font le même travail à l'exécution, dans la portée d'une seule entreprise.
 *
 * Le rôle Employé n'est attribué à personne : il est implicite pour tout
 * compte actif (`CA-4`). Le compte `employe@…` n'a donc **aucune** ligne
 * d'attribution — et c'est exactement ce qu'il faut vérifier à l'œil nu.
 */

interface AttributionDemo {
  tenantId: string;
  email: string;
  roleCode: string;
  scope: Scope;
}

const ATTRIBUTIONS: AttributionDemo[] = [
  {
    tenantId: TENANT_PRINCIPAL,
    email: 'admin@medina-textile.tn',
    roleCode: 'tenant_admin',
    scope: SCOPES.ENTREPRISE,
  },
  {
    tenantId: TENANT_PRINCIPAL,
    email: 'rh@medina-textile.tn',
    roleCode: 'hr_manager',
    scope: SCOPES.ENTREPRISE,
  },
  {
    tenantId: TENANT_PRINCIPAL,
    email: 'manager@medina-textile.tn',
    roleCode: 'manager',
    scope: SCOPES.EQUIPE_DIRECTE,
  },
  {
    tenantId: TENANT_VOISIN,
    email: 'admin@medina-textile.tn',
    roleCode: 'tenant_admin',
    scope: SCOPES.ENTREPRISE,
  },
];

const TENANTS = [TENANT_PRINCIPAL, TENANT_VOISIN];

export const rolesFragment = defineFragment({
  key: 'roles',
  label: `Rôles système et attributions (${ATTRIBUTIONS.length})`,
  data: {
    permissions: ALL_PERMISSIONS,
    roles: TENANT_SYSTEM_ROLES.map((role) => ({
      code: role.code,
      permissions: role.permissions,
      allowedScopes: role.allowedScopes,
      defaultScope: role.defaultScope,
    })),
    attributions: ATTRIBUTIONS,
  },
  apply: async (context, data) => {
    const sensibles = new Set<string>(SENSITIVE_PERMISSIONS);

    // 1. Catalogue commun, hors périmètre tenant.
    for (const code of ALL_PERMISSIONS) {
      const ligne = {
        domain: permissionDomain(code),
        label: PERMISSION_LABELS[code],
        sensitive: sensibles.has(code),
      };
      await context.permission.upsert({
        where: { code },
        create: { code, ...ligne },
        update: ligne,
      });
    }

    // 2. Une copie des rôles système par entreprise (HRP-098, CA-2).
    for (const tenantId of TENANTS) {
      for (const definition of data.roles) {
        const role = await context.role.upsert({
          where: { tenantId_code: { tenantId, code: definition.code } },
          create: {
            tenantId,
            code: definition.code,
            label: libelle(definition.code),
            isSystem: true,
            allowedScopes: [...definition.allowedScopes],
            defaultScope: definition.defaultScope,
          },
          update: {
            label: libelle(definition.code),
            allowedScopes: [...definition.allowedScopes],
            defaultScope: definition.defaultScope,
          },
          select: { id: true },
        });

        for (const permissionCode of definition.permissions) {
          await context.rolePermission.upsert({
            where: {
              tenantId_roleId_permissionCode: { tenantId, roleId: role.id, permissionCode },
            },
            create: { tenantId, roleId: role.id, permissionCode },
            update: {},
          });
        }
      }
    }

    // 3. Attributions des comptes de démonstration.
    for (const attribution of data.attributions) {
      const compte = await context.user.findFirst({
        where: { tenantId: attribution.tenantId, email: attribution.email },
        select: { id: true },
      });
      const role = await context.role.findUnique({
        where: {
          tenantId_code: { tenantId: attribution.tenantId, code: attribution.roleCode },
        },
        select: { id: true },
      });

      if (!compte || !role) continue;

      const existante = await context.roleAssignment.findFirst({
        where: { tenantId: attribution.tenantId, userId: compte.id, roleId: role.id },
        select: { id: true },
      });

      if (!existante) {
        await context.roleAssignment.create({
          data: {
            tenantId: attribution.tenantId,
            userId: compte.id,
            roleId: role.id,
            scope: attribution.scope,
          },
        });
      }
    }
  },
});

function libelle(code: string): string {
  return TENANT_SYSTEM_ROLES.find((role) => role.code === code)?.label ?? code;
}
