import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLES, SCOPES, systemRole, type Permission, type Scope } from './permissions';
import { computeEffectiveRights, effectiveRoles, type AssignedRole } from './rights';

function attribution(code: keyof typeof ROLES, scope: Scope, scopeRef?: string): AssignedRole {
  const definition = systemRole(ROLES[code]);
  return {
    roleCode: definition.code,
    scope,
    ...(scopeRef === undefined ? {} : { scopeRef }),
    permissions: definition.permissions,
  };
}

function portee(attributions: readonly AssignedRole[], permission: Permission): Scope | undefined {
  return computeEffectiveRights(attributions).get(permission)?.scope;
}

const DEPARTEMENT_A = '01930000-0000-7000-8000-00000000d001';
const DEPARTEMENT_B = '01930000-0000-7000-8000-00000000d002';

/**
 * Résolution des droits effectifs (HRP-016).
 *
 * Jeu de cas limites (`HRP-100`, `CA-5`) :
 *
 * | Nature       | Cas éprouvé                                               |
 * | ------------ | --------------------------------------------------------- |
 * | Valeur nulle | rien n'est accordé hors du catalogue des rôles attribués   |
 * | Borne        | la portée la plus large l'emporte, références abandonnées  |
 * | Borne        | rôle Employé implicite, et son exclusion explicite         |
 * | Ordre        | le résultat ne dépend pas de l'ordre des attributions       |
 * | Arrondi      | sans objet : aucune arithmétique                            |
 * | Concurrence  | sans objet : fonction pure, recalculée à chaque requête     |
 *
 * La dernière ligne n'est pas une case vide : `HRP-024` a posé qu'un
 * changement de rôle prend effet **sans reconnexion** précisément parce que
 * rien n'est mis en cache ici. C'est ce qui rend la question de la concurrence
 * sans objet, et c'est une propriété qu'un cache ajouté plus tard casserait.
 */
describe('droits effectifs (HRP-016)', () => {
  // CA-1
  it('retient la portée la plus large pour une permission commune', () => {
    const cumul = [
      attribution('MANAGER', SCOPES.EQUIPE_DIRECTE),
      attribution('HR_MANAGER', SCOPES.ENTREPRISE),
    ];

    expect(portee(cumul, PERMISSIONS.CONGES_DEMANDE_VALIDER)).toBe(SCOPES.ENTREPRISE);
  });

  it('ne dépend pas de l’ordre des attributions', () => {
    const permission = PERMISSIONS.CONGES_DEMANDE_VALIDER;
    const manager = attribution('MANAGER', SCOPES.EQUIPE_DIRECTE);
    const rh = attribution('HR_MANAGER', SCOPES.ENTREPRISE);

    expect(portee([manager, rh], permission)).toBe(portee([rh, manager], permission));
  });

  it('additionne les permissions des rôles cumulés', () => {
    const droits = computeEffectiveRights([
      attribution('MANAGER', SCOPES.EQUIPE_DIRECTE),
      attribution('FINANCE_APPROVER', SCOPES.ENTREPRISE),
    ]);

    expect(droits.has(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)).toBe(true);
    expect(droits.has(PERMISSIONS.PRIMES_PRIME_APPROUVER)).toBe(true);
  });

  it('laisse à sa portée propre une permission qu’un seul rôle accorde', () => {
    const cumul = [
      attribution('MANAGER', SCOPES.EQUIPE_DIRECTE),
      attribution('HR_MANAGER', SCOPES.ENTREPRISE),
    ];

    expect(portee(cumul, PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)).toBe(SCOPES.EQUIPE_DIRECTE);
  });

  // CA-4
  it('ajoute le rôle Employé en portée propre à tout utilisateur', () => {
    const droits = computeEffectiveRights([]);

    expect(droits.get(PERMISSIONS.MOI_DOSSIER_CONSULTER)?.scope).toBe(SCOPES.PROPRE);
    expect(droits.get(PERMISSIONS.CONGES_DEMANDE_SOUMETTRE)?.scope).toBe(SCOPES.PROPRE);
  });

  it('laisse le rôle Employé implicite derrière un rôle plus large', () => {
    const droits = computeEffectiveRights([attribution('HR_MANAGER', SCOPES.ENTREPRISE)]);

    expect(droits.get(PERMISSIONS.CONGES_DEMANDE_CONSULTER)?.scope).toBe(SCOPES.ENTREPRISE);
    // Mon espace reste propre : aucun rôle ne l'élargit.
    expect(droits.get(PERMISSIONS.MOI_DOSSIER_CONSULTER)?.scope).toBe(SCOPES.PROPRE);
  });

  it('n’ajoute pas le rôle Employé quand l’appelant l’exclut', () => {
    const droits = computeEffectiveRights([], { includeImplicitEmployee: false });
    expect(droits.size).toBe(0);
  });

  it('cumule les références de deux attributions de même portée', () => {
    const droits = computeEffectiveRights([
      attribution('HR_OFFICER', SCOPES.DEPARTEMENT, DEPARTEMENT_A),
      attribution('HR_OFFICER', SCOPES.DEPARTEMENT, DEPARTEMENT_B),
    ]);

    expect(droits.get(PERMISSIONS.EMPLOYES_FICHE_CONSULTER)?.scopeRefs).toEqual([
      DEPARTEMENT_A,
      DEPARTEMENT_B,
    ]);
  });

  it('abandonne les références quand une portée plus large l’emporte', () => {
    const droits = computeEffectiveRights([
      attribution('HR_OFFICER', SCOPES.DEPARTEMENT, DEPARTEMENT_A),
      attribution('HR_MANAGER', SCOPES.ENTREPRISE),
    ]);

    const acquis = droits.get(PERMISSIONS.EMPLOYES_FICHE_CONSULTER);
    expect(acquis?.scope).toBe(SCOPES.ENTREPRISE);
    expect(acquis?.scopeRefs).toEqual([]);
  });

  it('n’accorde rien hors du catalogue des rôles attribués', () => {
    const droits = computeEffectiveRights([attribution('EMPLOYEE', SCOPES.PROPRE)]);
    expect(droits.has(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER)).toBe(false);
    expect(droits.has(PERMISSIONS.SECURITE_JOURNAL_CONSULTER)).toBe(false);
  });
});

describe('rôles effectifs', () => {
  it('ajoute le rôle Employé et dédoublonne', () => {
    const roles = effectiveRoles([
      attribution('MANAGER', SCOPES.EQUIPE_DIRECTE),
      attribution('MANAGER', SCOPES.SOUS_ARBRE),
    ]);

    expect([...roles].sort()).toEqual([ROLES.EMPLOYEE, ROLES.MANAGER].sort());
  });

  it('laisse l’opérateur plateforme hors du rôle Employé', () => {
    const roles = effectiveRoles([attribution('OPERATOR', SCOPES.PLATEFORME)], {
      includeImplicitEmployee: false,
    });

    expect(roles).toEqual([ROLES.OPERATOR]);
  });
});
