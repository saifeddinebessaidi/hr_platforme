import { describe, expect, it } from 'vitest';
import { ROLES, SCOPES, systemRole } from './permissions';
import { asAssignableRole, checkAssignment, roleAssignmentSchema } from './assignment.schema';

const DEPARTEMENT = '01930000-0000-7000-8000-00000000d001';
const manager = asAssignableRole(systemRole(ROLES.MANAGER));
const chargeRh = asAssignableRole(systemRole(ROLES.HR_OFFICER));

describe('compatibilité d’une attribution (HRP-016, CA-3)', () => {
  it('accepte une portée permise par le rôle', () => {
    expect(checkAssignment(manager, SCOPES.EQUIPE_DIRECTE, null)).toBeNull();
    expect(checkAssignment(manager, SCOPES.SOUS_ARBRE, null)).toBeNull();
  });

  it('refuse une portée hors de celles du rôle', () => {
    expect(checkAssignment(manager, SCOPES.ENTREPRISE, null)).toEqual({
      reason: 'scope-not-allowed',
      scope: SCOPES.ENTREPRISE,
      allowed: manager.allowedScopes,
    });
  });

  it('refuse une portée départementale sans département', () => {
    expect(checkAssignment(chargeRh, SCOPES.DEPARTEMENT, null)).toEqual({
      reason: 'scope-reference-missing',
      scope: SCOPES.DEPARTEMENT,
    });
  });

  it('accepte une portée départementale avec son département', () => {
    expect(checkAssignment(chargeRh, SCOPES.DEPARTEMENT, DEPARTEMENT)).toBeNull();
  });

  it('refuse une référence sur une portée qui n’en attend pas', () => {
    expect(checkAssignment(manager, SCOPES.EQUIPE_DIRECTE, DEPARTEMENT)).toEqual({
      reason: 'scope-reference-unexpected',
      scope: SCOPES.EQUIPE_DIRECTE,
    });
  });
});

describe('schéma d’attribution', () => {
  it('refuse une portée inconnue', () => {
    const resultat = roleAssignmentSchema.safeParse({
      userId: DEPARTEMENT,
      roleId: DEPARTEMENT,
      scope: 'TOUT',
    });
    expect(resultat.success).toBe(false);
  });

  it('accepte une attribution bien formée', () => {
    const resultat = roleAssignmentSchema.safeParse({
      userId: DEPARTEMENT,
      roleId: DEPARTEMENT,
      scope: SCOPES.ENTREPRISE,
      scopeRef: null,
    });
    expect(resultat.success).toBe(true);
  });
});
