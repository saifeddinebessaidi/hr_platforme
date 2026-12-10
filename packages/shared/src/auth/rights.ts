/**
 * Calcul des droits effectifs d'un utilisateur (HRP-016, CA-1 et CA-4).
 *
 * Écrit comme une **fonction pure** sur des attributions déjà chargées :
 * aucune base, aucune session. C'est ce qui permet d'éprouver le cumul
 * d'attributions cas par cas, et de réutiliser le même calcul côté web pour
 * afficher ou masquer une action.
 *
 * L'application à l'exécution — traduire une portée en condition de requête —
 * est le ticket `HRP-017`.
 */

import {
  ROLES,
  SCOPES,
  findSystemRole,
  scopeRequiresReference,
  widestScope,
  type Permission,
  type Scope,
} from './permissions';

/** Une attribution chargée : un rôle, sa portée, ses permissions. */
export interface AssignedRole {
  roleCode: string;
  scope: Scope;
  /** Département ou site visé, pour les portées qui en exigent un. */
  scopeRef?: string | null;
  permissions: readonly Permission[];
}

/** Portée retenue pour une permission, et ce qui la justifie. */
export interface GrantedScope {
  scope: Scope;
  /**
   * Références de portée accumulées pour cette permission : les départements
   * ou sites qui l'accordent. Vide quand la portée retenue n'en exige pas.
   */
  scopeRefs: readonly string[];
}

export type EffectiveRights = ReadonlyMap<Permission, GrantedScope>;

/**
 * Rôle Employé implicite, ajouté à **tout utilisateur actif** (`CA-4`).
 *
 * Un responsable RH est aussi quelqu'un qui pose des congés : sans cette
 * règle, il faudrait penser à attribuer le rôle Employé à chaque compte, et
 * l'oubli se verrait le jour où la personne cherche son propre solde.
 */
export function implicitEmployeeAssignment(): AssignedRole {
  const employe = findSystemRole(ROLES.EMPLOYEE);
  return {
    roleCode: ROLES.EMPLOYEE,
    scope: SCOPES.PROPRE,
    permissions: employe?.permissions ?? [],
  };
}

/**
 * Fusionne des attributions en droits effectifs.
 *
 * Les permissions **s'additionnent** ; pour une même permission, la portée la
 * plus large l'emporte (`CA-1`). Deux attributions de même portée restreinte
 * cumulent leurs références : un chargé RH de deux départements les voit tous
 * les deux.
 *
 * @param assignments attributions explicites de l'utilisateur
 * @param options.includeImplicitEmployee ajoute le rôle Employé (défaut : vrai)
 */
export function computeEffectiveRights(
  assignments: readonly AssignedRole[],
  options: { includeImplicitEmployee?: boolean } = {},
): EffectiveRights {
  const toutes =
    options.includeImplicitEmployee === false
      ? assignments
      : [...assignments, implicitEmployeeAssignment()];

  const droits = new Map<Permission, { scope: Scope; scopeRefs: Set<string> }>();

  for (const attribution of toutes) {
    for (const permission of attribution.permissions) {
      const acquis = droits.get(permission);

      if (!acquis) {
        droits.set(permission, {
          scope: attribution.scope,
          scopeRefs: referencesDe(attribution),
        });
        continue;
      }

      const retenue = widestScope(acquis.scope, attribution.scope);

      if (retenue !== acquis.scope) {
        // Une portée plus large emporte : les références de l'ancienne portée
        // ne veulent plus rien dire — « le département X » n'est pas une
        // restriction de « l'entreprise ».
        droits.set(permission, { scope: retenue, scopeRefs: referencesDe(attribution) });
        continue;
      }

      if (attribution.scope === acquis.scope) {
        for (const reference of referencesDe(attribution)) {
          acquis.scopeRefs.add(reference);
        }
      }
    }
  }

  return new Map(
    [...droits].map(([permission, acquis]) => [
      permission,
      { scope: acquis.scope, scopeRefs: [...acquis.scopeRefs] },
    ]),
  );
}

function referencesDe(attribution: AssignedRole): Set<string> {
  return scopeRequiresReference(attribution.scope) && attribution.scopeRef
    ? new Set([attribution.scopeRef])
    : new Set<string>();
}

/**
 * Droits effectifs d'un compte opérateur plateforme (`HRP-019`, `HRP-022`).
 *
 * Ils viennent du **catalogue**, et non de la base, parce qu'un opérateur n'a
 * aucune attribution : les rôles et leurs attributions sont cloisonnés par
 * entreprise (`HRP-018`), et l'opérateur n'appartient à aucune. Les lui
 * accorder en base supposerait soit un rôle sans entreprise — une exception
 * dans le modèle d'isolation — soit de le rattacher à un client, ce qui est
 * exactement ce que `HRP-022` interdit.
 *
 * Le rôle Employé implicite est exclu : un opérateur n'est l'employé d'aucune
 * entreprise, et le lui ajouter lui donnerait des permissions RH — sans
 * effet, puisqu'il n'a pas de portée tenant, mais le refus doit être lisible
 * dans les droits eux-mêmes, pas seulement dans ses conséquences.
 */
export function platformOperatorRights(): EffectiveRights {
  const operateur = findSystemRole(ROLES.OPERATOR);

  return computeEffectiveRights(
    [
      {
        roleCode: ROLES.OPERATOR,
        scope: SCOPES.PLATEFORME,
        permissions: operateur?.permissions ?? [],
      },
    ],
    { includeImplicitEmployee: false },
  );
}

/** Portée accordée pour une permission, ou `undefined` si elle ne l'est pas. */
export function grantedScope(
  rights: EffectiveRights,
  permission: Permission,
): GrantedScope | undefined {
  return rights.get(permission);
}

/**
 * Rôles distincts d'un ensemble d'attributions, rôle Employé implicite compris.
 *
 * `includeImplicitEmployee: false` sert le compte opérateur plateforme, qui
 * n'est l'employé d'aucune entreprise (`HRP-022`).
 */
export function effectiveRoles(
  assignments: readonly AssignedRole[],
  options: { includeImplicitEmployee?: boolean } = {},
): readonly string[] {
  const codes = new Set(assignments.map((a) => a.roleCode));
  if (options.includeImplicitEmployee !== false) {
    codes.add(ROLES.EMPLOYEE);
  }
  return [...codes];
}
