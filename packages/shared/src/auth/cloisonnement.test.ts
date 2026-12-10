import { describe, expect, it } from 'vitest';
import {
  DOMAINES_RESERVES_TENANT,
  estDomaineReserveTenant,
  estRolePlateforme,
  messageDeRefusCloisonnement,
  verifierPermissionEnPortee,
  verifierPermissionsDuRole,
} from './cloisonnement';
import { DOMAINS, PERMISSIONS, SCOPES, SYSTEM_ROLES, permissionDomain } from './permissions';

/**
 * Cloisonnement plateforme / entreprise (HRP-022, CA-2).
 *
 * Ce qui est éprouvé ici n'est pas un refus d'API mais la règle elle-même :
 * elle doit pouvoir se lire et se contredire sans base. Le refus à l'écriture
 * (`roles.service`) et le refus à l'exécution (`permission.guard`) en sont
 * deux applications, et ils se trompent ensemble si celle-ci se trompe.
 */
describe('Cloisonnement plateforme / entreprise', () => {
  it('réserve au tenant tous les domaines sauf celui de la plateforme', () => {
    expect(DOMAINES_RESERVES_TENANT).not.toContain(DOMAINS.PLATEFORME);
    expect(DOMAINES_RESERVES_TENANT).toContain(DOMAINS.EMPLOYES);
    expect(DOMAINES_RESERVES_TENANT).toContain(DOMAINS.CONGES);
    expect(DOMAINES_RESERVES_TENANT).toContain(DOMAINS.PERFORMANCE);
    expect(DOMAINES_RESERVES_TENANT).toContain(DOMAINS.PRIMES);

    // Un domaine ajouté demain est réservé au tenant sans que personne y
    // pense : c'est l'intérêt de le déduire au lieu de le recopier.
    expect(DOMAINES_RESERVES_TENANT.length).toBe(Object.values(DOMAINS).length - 1);
    expect(estDomaineReserveTenant('un-domaine-qui-naitra-plus-tard')).toBe(true);
    expect(estDomaineReserveTenant(DOMAINS.PLATEFORME)).toBe(false);
  });

  describe('une permission RH ne s’exerce pas en portée plateforme', () => {
    it('refuse la consultation d’un dossier employé en portée plateforme', () => {
      const refus = verifierPermissionEnPortee(
        PERMISSIONS.EMPLOYES_FICHE_CONSULTER,
        SCOPES.PLATEFORME,
      );

      expect(refus).toEqual({
        reason: 'permission-tenant-en-portee-plateforme',
        permission: PERMISSIONS.EMPLOYES_FICHE_CONSULTER,
        domaine: DOMAINS.EMPLOYES,
      });
    });

    it('refuse **toutes** les permissions non plateforme, une à une', () => {
      const passees = Object.values(PERMISSIONS)
        .filter((permission) => permissionDomain(permission) !== DOMAINS.PLATEFORME)
        .filter((permission) => verifierPermissionEnPortee(permission, SCOPES.PLATEFORME) === null);

      expect(passees).toEqual([]);
    });

    it('laisse passer une permission d’exploitation en portée plateforme', () => {
      expect(
        verifierPermissionEnPortee(PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE, SCOPES.PLATEFORME),
      ).toBeNull();
    });
  });

  describe('une permission d’exploitation ne s’exerce pas dans une entreprise', () => {
    it.each([SCOPES.ENTREPRISE, SCOPES.DEPARTEMENT, SCOPES.PROPRE])(
      'refuse en portée %s',
      (scope) => {
        expect(
          verifierPermissionEnPortee(PERMISSIONS.PLATEFORME_ENTREPRISE_SUSPENDRE, scope),
        ).toEqual({
          reason: 'permission-plateforme-hors-plateforme',
          permission: PERMISSIONS.PLATEFORME_ENTREPRISE_SUSPENDRE,
        });
      },
    );
  });

  describe('permissions d’un rôle', () => {
    it('accepte le catalogue des rôles système tel qu’il est livré', () => {
      const fautifs = SYSTEM_ROLES.filter(
        (role) => verifierPermissionsDuRole(role, role.permissions) !== null,
      ).map((role) => role.code);

      expect(fautifs).toEqual([]);
    });

    it('refuse une permission RH glissée dans le rôle opérateur', () => {
      const refus = verifierPermissionsDuRole({ allowedScopes: [SCOPES.PLATEFORME] }, [
        PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE,
        PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
      ]);

      expect(refus?.reason).toBe('permission-tenant-en-portee-plateforme');
      expect(messageDeRefusCloisonnement(refus!)).toContain('employes');
    });

    it('refuse une permission de console sur un rôle d’entreprise', () => {
      const refus = verifierPermissionsDuRole({ allowedScopes: [SCOPES.ENTREPRISE] }, [
        PERMISSIONS.PLATEFORME_ENTREPRISE_SUSPENDRE,
      ]);

      expect(refus?.reason).toBe('permission-plateforme-hors-plateforme');
    });

    /**
     * Le cas le plus insidieux : un rôle attribuable des deux côtés. Il n'a
     * besoin d'aucune permission interdite pour ouvrir la brèche — il suffit
     * de l'attribuer deux fois.
     */
    it('refuse un rôle à la fois de plateforme et d’entreprise', () => {
      const refus = verifierPermissionsDuRole(
        { allowedScopes: [SCOPES.PLATEFORME, SCOPES.ENTREPRISE] },
        [PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE],
      );

      expect(refus?.reason).toBe('portees-melangees');
    });

    it('reconnaît un rôle de plateforme à ses portées', () => {
      expect(estRolePlateforme([SCOPES.PLATEFORME])).toBe(true);
      expect(estRolePlateforme([SCOPES.ENTREPRISE])).toBe(false);
    });
  });
});
