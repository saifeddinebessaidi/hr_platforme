import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { EffectiveRights, ModuleOptionnel, TenantStatus } from '@hrp/shared';
import type { NextFunction, Request, Response } from 'express';
import { setTraceActor } from '../trace/trace-context';
import { runWithTenant } from './tenant-context';

/**
 * Acteur authentifié, posé sur la requête par l'authentification (`HRP-012`).
 *
 * Il est déclaré ici pour que l'isolation n'attende pas l'authentification
 * pour être en place : tant que personne ne renseigne `request.auth`, aucune
 * portée tenant n'est ouverte et **toute** requête en base échoue. Le défaut
 * est donc le refus, jamais « voir toutes les entreprises ».
 */
export interface AuthenticatedActor {
  /**
   * Entreprise de l'acteur. `null` pour un compte opérateur plateforme, qui
   * n'appartient à aucune entreprise : aucune portée tenant n'est alors
   * ouverte, et toute requête RH échoue par construction (`HRP-022`, CA-1).
   */
  tenantId: string | null;
  userId: string;
  sessionId: string;
  roles: readonly string[];
  /**
   * Droits effectifs : permission → portée la plus large accordée (`HRP-016`).
   *
   * Calculés **une fois** par le middleware de session, à partir des mêmes
   * attributions que les rôles. La garde d'autorisation (`HRP-017`) s'en sert
   * à chaque requête ; les recharger derrière le middleware doublerait la
   * lecture sans rien apprendre de plus.
   */
  rights: EffectiveRights;
  /**
   * Session ouverte à un compte tenu de configurer sa double authentification
   * et qui ne l'a pas fait (`HRP-015`, CA-5). La garde ne lui ouvre que les
   * endpoints de configuration.
   */
  mfaSetupRequired: boolean;
  /**
   * État d'exploitation de l'entreprise (`HRP-021`). `null` hors entreprise.
   *
   * La garde s'en sert pour refuser toute requête RH d'une entreprise
   * suspendue, avec un code distinct de celui d'un droit manquant.
   */
  tenantStatus: TenantStatus | null;
  /**
   * Modules souscrits (`HRP-021`). Un endpoint dont le domaine n'y figure pas
   * est fermé, quels que soient les droits de l'acteur.
   */
  modulesActifs: readonly ModuleOptionnel[];
}

declare module 'express' {
  interface Request {
    auth?: AuthenticatedActor;
  }
}

/**
 * Ouvre la portée tenant pour la durée de la requête (HRP-011).
 *
 * Le tenant vient **de la session**, jamais d'un en-tête ni d'un paramètre :
 * un client qui pourrait choisir son tenant n'aurait aucune isolation.
 */
@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  use(request: Request, _response: Response, next: NextFunction): void {
    const actor = request.auth;

    if (!actor && request.service) {
      // Appel par jeton de service (`HRP-134`, `CA-5`) : le tenant vient **du
      // jeton**, comme il vient d'ordinaire de la session — jamais d'un
      // paramètre. Aucun compte, aucun rôle : rien ne s'exerce au nom de
      // quelqu'un.
      setTraceActor({ tenantId: request.service.tenantId });
      runWithTenant(request.service.tenantId, () => next(), { roles: [] });
      return;
    }

    if (!actor) {
      // Route publique ou requête non authentifiée : aucune portée ouverte.
      // Les endpoints publics ne touchent pas de table cloisonnée ; s'ils le
      // faisaient, l'appel échouerait, ce qui est le comportement voulu.
      next();
      return;
    }

    setTraceActor({
      userId: actor.userId,
      ...(actor.tenantId ? { tenantId: actor.tenantId } : {}),
    });

    if (actor.tenantId === null) {
      // Opérateur plateforme : aucune portée tenant n'existe pour lui. Il
      // traverse sans portée, donc toute requête sur une table cloisonnée
      // échoue — c'est le cloisonnement exigé par `HRP-022`, obtenu par
      // construction plutôt que par une liste de vérifications.
      next();
      return;
    }

    runWithTenant(actor.tenantId, () => next(), {
      userId: actor.userId,
      roles: actor.roles,
    });
  }
}
