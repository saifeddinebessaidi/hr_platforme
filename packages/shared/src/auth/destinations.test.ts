import { describe, expect, it } from 'vitest';
import { ROLE_DESTINATIONS, ROLE_PRECEDENCE, destinationForRoles } from './destinations';
import { ROLES, type Role } from './permissions';

/**
 * Correspondance rôle → destination après connexion (HRP-013, CA-1).
 */
describe('destinationForRoles', () => {
  it('envoie un employé sur Mon espace', () => {
    expect(destinationForRoles([ROLES.EMPLOYEE])).toBe('/moi');
  });

  it('envoie un manager sur son tableau de bord d’équipe', () => {
    expect(destinationForRoles([ROLES.MANAGER])).toBe('/tableau-de-bord/equipe');
  });

  it('envoie l’administrateur et le responsable RH sur le tableau de bord entreprise', () => {
    expect(destinationForRoles([ROLES.TENANT_ADMIN])).toBe('/tableau-de-bord');
    expect(destinationForRoles([ROLES.HR_MANAGER])).toBe('/tableau-de-bord');
  });

  it('envoie l’opérateur plateforme sur la console, jamais dans une entreprise', () => {
    expect(destinationForRoles([ROLES.OPERATOR])).toBe('/console/entreprises');
  });

  // CA-1 : le rôle Employé est implicite pour tous (HRP-016, CA-4). Il ne doit
  // donc jamais masquer un tableau de bord.
  it('retient le rôle le plus large en cas de cumul', () => {
    expect(destinationForRoles([ROLES.EMPLOYEE, ROLES.MANAGER])).toBe('/tableau-de-bord/equipe');
    expect(destinationForRoles([ROLES.MANAGER, ROLES.EMPLOYEE])).toBe('/tableau-de-bord/equipe');
    expect(destinationForRoles([ROLES.EMPLOYEE, ROLES.MANAGER, ROLES.HR_MANAGER])).toBe(
      '/tableau-de-bord',
    );
  });

  it('ignore un rôle inconnu plutôt que d’enfermer l’utilisateur dehors', () => {
    expect(destinationForRoles(['role-supprime'])).toBe('/moi');
    expect(destinationForRoles(['role-supprime', ROLES.MANAGER])).toBe('/tableau-de-bord/equipe');
  });

  it('retombe sur le périmètre le plus étroit sans aucun rôle', () => {
    expect(destinationForRoles([])).toBe('/moi');
  });

  it('couvre tous les rôles du catalogue', () => {
    const roles = Object.values(ROLES) as Role[];
    for (const role of roles) {
      expect(ROLE_DESTINATIONS[role]).toMatch(/^\//);
      expect(ROLE_PRECEDENCE).toContain(role);
    }
    expect(ROLE_PRECEDENCE).toHaveLength(roles.length);
  });
});
