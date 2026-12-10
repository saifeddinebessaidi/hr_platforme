/**
 * Validation d'une attribution `utilisateur × rôle × portée` (HRP-016, CA-3).
 *
 * Partagée : l'API refuse, le web n'a pas à deviner. Les règles sont des
 * fonctions pures, le schéma Zod n'en est que l'emballage.
 */

import { z } from 'zod';
import {
  SCOPES,
  SCOPE_ORDER,
  scopeRequiresReference,
  type Scope,
  type SystemRoleDefinition,
} from './permissions';

export const scopeSchema = z.enum(
  SCOPE_ORDER as unknown as [Scope, ...Scope[]],
) satisfies z.ZodType<Scope>;

export const roleAssignmentSchema = z.object({
  userId: z.uuid(),
  roleId: z.uuid(),
  scope: scopeSchema,
  /** Département ou site visé. Requis par certaines portées, interdit aux autres. */
  scopeRef: z.uuid().nullish(),
});

export type RoleAssignmentInput = z.infer<typeof roleAssignmentSchema>;

/** Motif de refus d'une attribution. Le message utilisateur est fabriqué par l'appelant. */
export type AssignmentRejection =
  | { reason: 'scope-not-allowed'; scope: Scope; allowed: readonly Scope[] }
  | { reason: 'scope-reference-missing'; scope: Scope }
  | { reason: 'scope-reference-unexpected'; scope: Scope };

/** Le rôle tel que la validation a besoin de le connaître — système ou personnalisé. */
export interface AssignableRole {
  code: string;
  allowedScopes: readonly Scope[];
}

export function asAssignableRole(definition: SystemRoleDefinition): AssignableRole {
  return { code: definition.code, allowedScopes: definition.allowedScopes };
}

/**
 * Vérifie la compatibilité d'une portée avec un rôle.
 *
 * Deux refus distincts, et non un seul « portée invalide » : « manager en
 * portée entreprise » et « département sans département » sont deux erreurs
 * différentes, et l'écran d'édition (`HRP-098`) doit pouvoir le dire.
 */
export function checkAssignment(
  role: AssignableRole,
  scope: Scope,
  scopeRef: string | null | undefined,
): AssignmentRejection | null {
  if (!role.allowedScopes.includes(scope)) {
    return { reason: 'scope-not-allowed', scope, allowed: role.allowedScopes };
  }

  if (scopeRequiresReference(scope) && !scopeRef) {
    return { reason: 'scope-reference-missing', scope };
  }

  if (!scopeRequiresReference(scope) && scopeRef) {
    return { reason: 'scope-reference-unexpected', scope };
  }

  return null;
}

/** Portée de l'attribution implicite du rôle Employé. */
export const IMPLICIT_EMPLOYEE_SCOPE: Scope = SCOPES.PROPRE;
