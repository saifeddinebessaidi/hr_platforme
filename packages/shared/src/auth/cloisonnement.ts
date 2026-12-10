/**
 * Cloisonnement de la plateforme et des entreprises clientes (HRP-022).
 *
 * La documentation produit dit de l'Opérateur plateforme qu'il n'a « aucun
 * accès courant aux données RH clients ». Ce fichier est la traduction de
 * cette phrase en règles **pures**, exerçables sans base ni session, et
 * appliquées à trois endroits : le catalogue des rôles, l'écriture des
 * permissions d'un rôle, et la garde d'autorisation.
 *
 * Le principe tient en une phrase : **une portée `PLATEFORME` et un domaine
 * RH ne se rencontrent jamais**. Ni dans un rôle, ni dans une attribution, ni
 * à l'exécution. L'inverse vaut aussi — une permission `plateforme.*` hors
 * portée plateforme exposerait la console depuis une entreprise cliente.
 */

import {
  DOMAINS,
  SCOPES,
  isPlatformPermission,
  permissionDomain,
  type Domain,
  type Permission,
  type Scope,
} from './permissions';

/**
 * Domaines **réservés au tenant** : tous, sauf celui de la plateforme.
 *
 * Dérivés plutôt qu'énumérés. Une liste recopiée se périme au premier domaine
 * ajouté, et son défaut serait alors « attribuable à la plateforme » — le
 * mauvais côté. Ici, un domaine nouveau est réservé au tenant tant que
 * personne ne l'a explicitement nommé `plateforme`.
 */
export const DOMAINES_RESERVES_TENANT: readonly Domain[] = Object.values(DOMAINS).filter(
  (domaine) => domaine !== DOMAINS.PLATEFORME,
);

/** Un domaine dont les permissions ne s'exercent qu'à l'intérieur d'une entreprise. */
export function estDomaineReserveTenant(domaine: Domain | string): boolean {
  return domaine !== DOMAINS.PLATEFORME;
}

/**
 * Un rôle de portée plateforme : celui dont les attributions peuvent s'exercer
 * hors de toute entreprise.
 */
export function estRolePlateforme(allowedScopes: readonly Scope[]): boolean {
  return allowedScopes.includes(SCOPES.PLATEFORME);
}

/** Motif de refus. Le message affiché est fabriqué par l'appelant. */
export type RefusCloisonnement =
  | {
      reason: 'permission-tenant-en-portee-plateforme';
      permission: Permission;
      domaine: Domain;
    }
  | { reason: 'permission-plateforme-hors-plateforme'; permission: Permission }
  | { reason: 'portees-melangees'; allowedScopes: readonly Scope[] };

/**
 * Une permission peut-elle s'exercer dans cette portée ?
 *
 * C'est la même règle que `conditionPourPortee` applique à l'exécution
 * (`HRP-017`), énoncée ici à l'écriture : ce qui serait refusé à chaque
 * requête n'a pas à pouvoir s'enregistrer.
 */
export function verifierPermissionEnPortee(
  permission: Permission,
  scope: Scope,
): RefusCloisonnement | null {
  const plateforme = isPlatformPermission(permission);

  if (scope === SCOPES.PLATEFORME && !plateforme) {
    return {
      reason: 'permission-tenant-en-portee-plateforme',
      permission,
      domaine: permissionDomain(permission),
    };
  }

  if (scope !== SCOPES.PLATEFORME && plateforme) {
    return { reason: 'permission-plateforme-hors-plateforme', permission };
  }

  return null;
}

/**
 * Vérifie le jeu de permissions d'un rôle contre ses portées permises (`CA-2`).
 *
 * Un rôle qui admet la portée plateforme ne peut admettre qu'elle : un rôle
 * attribuable à la fois hors entreprise et dans une entreprise serait
 * exactement le trou que ce ticket ferme — il suffirait de l'attribuer deux
 * fois pour recoller les deux moitiés.
 */
export function verifierPermissionsDuRole(
  role: { allowedScopes: readonly Scope[] },
  permissions: readonly Permission[],
): RefusCloisonnement | null {
  if (estRolePlateforme(role.allowedScopes) && role.allowedScopes.length > 1) {
    return { reason: 'portees-melangees', allowedScopes: role.allowedScopes };
  }

  // La portée de référence est celle du rôle : plateforme s'il l'admet, une
  // portée d'entreprise sinon. `ENTREPRISE` tient lieu de représentante — la
  // règle ne distingue pas les portées internes entre elles.
  const portee = estRolePlateforme(role.allowedScopes) ? SCOPES.PLATEFORME : SCOPES.ENTREPRISE;

  for (const permission of permissions) {
    const refus = verifierPermissionEnPortee(permission, portee);
    if (refus) return refus;
  }

  return null;
}

/** Message technique du refus, journalisé et renvoyé comme message d'erreur. */
export function messageDeRefusCloisonnement(refus: RefusCloisonnement): string {
  switch (refus.reason) {
    case 'permission-tenant-en-portee-plateforme':
      return `permission "${refus.permission}" du domaine "${refus.domaine}", réservé aux entreprises, sur un rôle de portée plateforme`;
    case 'permission-plateforme-hors-plateforme':
      return `permission "${refus.permission}" d’exploitation de la plateforme sur un rôle d’entreprise`;
    case 'portees-melangees':
      return `rôle à la fois de plateforme et d’entreprise (portées : ${refus.allowedScopes.join(', ')})`;
  }
}
