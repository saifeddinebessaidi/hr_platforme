import { Injectable } from '@nestjs/common';
import { grantedScope, type EffectiveRights, type Permission } from '@hrp/shared';
import { runWithoutAuthzScope } from './authz-context';
import { HierarchyService } from './hierarchy.service';
import { conditionPourPortee, type PorteeAccordee } from './scope-condition';

/**
 * Service de portée (HRP-017).
 *
 * Il répond à « cet utilisateur détient-il cette permission, et sur quelles
 * lignes ? ». La première moitié de la réponse vient des droits effectifs
 * calculés par `HRP-016` ; la seconde est traduite ici en condition de
 * requête, que l'extension Prisma posera.
 *
 * Il ne refuse rien lui-même : il renvoie `undefined` quand la permission
 * n'est pas détenue, et c'est la garde qui en tire un 403 et une trace.
 */

/** L'appelant, tel que la session l'a établi. */
export interface ActeurAutorise {
  userId: string;
  /** `null` pour un compte opérateur plateforme (`HRP-022`). */
  tenantId: string | null;
  /** Droits effectifs, calculés une fois par requête (`HRP-016`). */
  rights: EffectiveRights;
}

@Injectable()
export class ScopeService {
  constructor(private readonly hierarchie: HierarchyService) {}

  /**
   * Portée accordée à `permission` pour `acteur`, ou `undefined`.
   *
   * Le périmètre d'employés n'est **pas** résolu ici : il est enfermé dans une
   * promesse mémoïsée que l'extension Prisma déclenchera si — et seulement si
   * — la requête touche un modèle porté. Un endpoint qui ne lit que des tables
   * du socle ne déclenche donc aucune requête hiérarchique.
   */
  conditionPour(permission: Permission, acteur: ActeurAutorise): PorteeAccordee | undefined {
    const accorde = grantedScope(acteur.rights, permission);
    if (!accorde) return undefined;

    const employes = memoiser(() =>
      // Hors portée d'autorisation : la résolution du périmètre ne doit pas
      // être filtrée par la portée qu'elle sert à construire.
      runWithoutAuthzScope(() =>
        this.hierarchie.perimetre(accorde.scope, acteur.userId, accorde.scopeRefs),
      ),
    );

    return {
      permission,
      portee: accorde.scope,
      refs: accorde.scopeRefs,
      condition: conditionPourPortee(permission, accorde.scope, accorde.scopeRefs, employes),
    };
  }
}

/**
 * Mémoïse une promesse.
 *
 * Une page qui lit trois modèles portés ne doit dérouler le sous-arbre
 * hiérarchique qu'une fois. L'échec n'est pas mémoïsé : une erreur de base
 * transitoire ne doit pas condamner la requête entière à la même erreur.
 */
function memoiser<T>(fabrique: () => Promise<T>): () => Promise<T> {
  let encours: Promise<T> | undefined;

  return () => {
    if (!encours) {
      encours = fabrique().catch((erreur: unknown) => {
        encours = undefined;
        throw erreur;
      });
    }
    return encours;
  };
}
