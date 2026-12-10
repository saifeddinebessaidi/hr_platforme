import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSIONS,
  DOMAINS,
  PERMISSIONS,
  SCOPES,
  SCOPE_ORDER,
  SENSITIVE_PERMISSIONS,
  SYSTEM_ROLES,
  TENANT_SYSTEM_ROLES,
  isPermission,
  isPlatformPermission,
  permissionDomain,
  scopeRank,
  scopeRequiresReference,
  widestScope,
  type Permission,
} from './permissions';

describe('catalogue de permissions (HRP-016)', () => {
  // CA-2
  it('nomme chaque permission `<domaine>.<ressource>.<action>`', () => {
    const domaines = new Set<string>(Object.values(DOMAINS));
    for (const permission of ALL_PERMISSIONS) {
      const segments = permission.split('.');
      expect(segments).toHaveLength(3);
      expect(domaines).toContain(segments[0]);
      for (const segment of segments) {
        expect(segment).toMatch(/^[a-z][a-z0-9_]*$/);
      }
    }
  });

  it('ne contient aucun doublon', () => {
    expect(new Set(ALL_PERMISSIONS).size).toBe(ALL_PERMISSIONS.length);
  });

  it('reconnaît une permission du catalogue et rejette une inconnue', () => {
    expect(isPermission(PERMISSIONS.CONGES_DEMANDE_VALIDER)).toBe(true);
    expect(isPermission('conges.demande.tout_faire')).toBe(false);
  });

  it('déduit le domaine du premier segment', () => {
    expect(permissionDomain(PERMISSIONS.CONGES_DEMANDE_VALIDER)).toBe(DOMAINS.CONGES);
  });

  it('ne classe sensible que des permissions du catalogue', () => {
    for (const permission of SENSITIVE_PERMISSIONS) {
      expect(isPermission(permission)).toBe(true);
    }
  });
});

describe('portées', () => {
  it('ordonne de la plus étroite à la plus large', () => {
    expect(SCOPE_ORDER[0]).toBe(SCOPES.PROPRE);
    expect(SCOPE_ORDER.at(-1)).toBe(SCOPES.PLATEFORME);
    expect(scopeRank(SCOPES.EQUIPE_DIRECTE)).toBeLessThan(scopeRank(SCOPES.ENTREPRISE));
  });

  it('retient la plus large des deux, dans les deux sens', () => {
    expect(widestScope(SCOPES.EQUIPE_DIRECTE, SCOPES.ENTREPRISE)).toBe(SCOPES.ENTREPRISE);
    expect(widestScope(SCOPES.ENTREPRISE, SCOPES.EQUIPE_DIRECTE)).toBe(SCOPES.ENTREPRISE);
    expect(widestScope(SCOPES.PROPRE, SCOPES.PROPRE)).toBe(SCOPES.PROPRE);
  });

  it('exige une référence pour les portées qui désignent une entité', () => {
    expect(scopeRequiresReference(SCOPES.DEPARTEMENT)).toBe(true);
    expect(scopeRequiresReference(SCOPES.SITE)).toBe(true);
    expect(scopeRequiresReference(SCOPES.ENTREPRISE)).toBe(false);
  });
});

describe('rôles système', () => {
  it('propose une portée par défaut qui fait partie des portées permises', () => {
    for (const role of SYSTEM_ROLES) {
      expect(role.allowedScopes).toContain(role.defaultScope);
      expect(role.allowedScopes.length).toBeGreaterThan(0);
    }
  });

  it('ne déclare que des permissions du catalogue', () => {
    for (const role of SYSTEM_ROLES) {
      for (const permission of role.permissions) {
        expect(isPermission(permission)).toBe(true);
      }
    }
  });

  it('exclut le rôle plateforme des rôles provisionnés dans une entreprise', () => {
    const codes = TENANT_SYSTEM_ROLES.map((role) => role.code);
    expect(codes).not.toContain('operator');
    expect(codes).toContain('employee');
  });

  it('n’accorde au rôle plateforme aucune permission sur des données RH', () => {
    const operateur = SYSTEM_ROLES.find((role) => role.platform === true);
    expect(operateur?.permissions.filter((p) => !isPlatformPermission(p))).toEqual([]);
  });

  // HRP-019 : la console exige une permission, et elle doit n'être nulle part
  // ailleurs — un rôle d'entreprise qui la détiendrait ouvrirait la console à
  // un client.
  it('réserve les permissions d’exploitation au seul rôle plateforme', () => {
    const porteurs = SYSTEM_ROLES.filter((role) =>
      role.permissions.some((p) => isPlatformPermission(p)),
    ).map((role) => role.code);

    expect(porteurs).toEqual(['operator']);
  });

  it('n’accorde le rôle plateforme qu’en portée plateforme', () => {
    const operateur = SYSTEM_ROLES.find((role) => role.platform === true);
    expect(operateur?.allowedScopes).toEqual([SCOPES.PLATEFORME]);
  });

  // Décision de cadrage : seul le manager direct évalue.
  it('ne confie la saisie d’une évaluation qu’au manager', () => {
    const saisie = PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR as Permission;
    const porteurs = SYSTEM_ROLES.filter((role) => role.permissions.includes(saisie));
    expect(porteurs.map((role) => role.code)).toEqual(['manager']);
  });

  it('n’accorde le rôle Employé qu’en portée propre', () => {
    const employe = SYSTEM_ROLES.find((role) => role.code === 'employee');
    expect(employe?.allowedScopes).toEqual([SCOPES.PROPRE]);
  });
});
