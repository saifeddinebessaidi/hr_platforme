import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ERROR_CODES,
  isPlatformPermission,
  isSensitivePermission,
  moduleRequisPour,
  type PerimetreJetonService,
  type Permission,
} from '@hrp/shared';
import type { Request } from 'express';
import { JETON_SERVICE_METADATA } from '../integrations/jeton-service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { suivreEcritureAudit } from '../common/audit/audit-log';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { MFA_SETUP_ALLOWED } from '../auth/mfa-setup.decorator';
import {
  PERMISSION_METADATA,
  PUBLIC_METADATA,
  SESSION_ONLY_METADATA,
} from './permission.decorator';
import type { PorteeAccordee } from './scope-condition';
import { ScopeService } from './scope.service';

const logger = createLogger('authz');

declare module 'express' {
  interface Request {
    /**
     * Portée d'autorisation calculée par la garde pour cette requête.
     * L'intercepteur l'ouvre ensuite dans le contexte asynchrone, d'où
     * l'extension Prisma la lit.
     */
    authz?: PorteeAccordee;
  }
}

/**
 * Garde d'autorisation globale (HRP-017).
 *
 * **Refus par défaut** : elle s'applique à toutes les routes, et un handler
 * qui ne déclare rien est inaccessible (`CA-1`). C'est la règle non
 * négociable du ticket, et la raison pour laquelle cette garde est enregistrée
 * globalement plutôt que posée endpoint par endpoint — une garde qu'il faut
 * penser à mettre ne protège que ce à quoi on a pensé.
 *
 * Elle absorbe la garde de session provisoire de `HRP-013` et la contrainte de
 * configuration MFA de `HRP-015` : les trois questions se posent dans l'ordre,
 * au même endroit, et aucune route ne peut en sauter une.
 *
 * Elle ne décide que de l'**accès à l'endpoint**. Sur quelles lignes la
 * permission s'exerce est posé par l'extension Prisma, à partir de la portée
 * que cette garde publie sur la requête.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly scopes: ScopeService,
    private readonly audit: AuditService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();

    if (this.marqueur(PUBLIC_METADATA, context)) {
      return true;
    }

    // `HRP-134` — l'API de service n'est ouverte qu'à un jeton, et un jeton
    // n'ouvre que l'API de service. Les deux sens sont tenus ici, avant la
    // question de la session : un appel par jeton n'en porte pas.
    const perimetre = this.reflector.getAllAndOverride<PerimetreJetonService | undefined>(
      JETON_SERVICE_METADATA,
      [context.getHandler(), context.getClass()],
    );
    if (perimetre !== undefined) {
      return this.appelDeService(request, context, perimetre);
    }
    if (request.service) {
      // `CA-3` — un jeton valide hors de son périmètre : 403, et consigné.
      this.refuserService(request, context, 'route hors de l’API de service');
    }
    if (request.serviceRefus) {
      throw ApiException.unauthenticated();
    }

    if (!request.auth) {
      // 401 : il manque une session, pas un droit. Le navigateur doit aller
      // se connecter, pas afficher « accès refusé ».
      throw ApiException.unauthenticated();
    }

    if (request.auth.mfaSetupRequired && !this.marqueur(MFA_SETUP_ALLOWED, context)) {
      // 403 et non 401 : la session est valide, c'est l'accès qui est
      // suspendu. Un 401 ferait effacer le cookie au navigateur et renverrait
      // l'utilisateur à la connexion, d'où il reviendrait au même endroit —
      // une boucle, pas une protection (HRP-015, CA-5).
      throw new ApiException(
        ERROR_CODES.FORBIDDEN,
        'Multi-factor authentication must be configured first',
      );
    }

    if (this.marqueur(SESSION_ONLY_METADATA, context)) {
      return true;
    }

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(
      PERMISSION_METADATA,
      [context.getHandler(), context.getClass()],
    );

    if (!permission) {
      // Le cœur de `CA-1`. L'endpoint existe, l'utilisateur est authentifié,
      // et il est refusé parce que **personne n'a dit qui pouvait l'appeler**.
      this.refuser(request, context, null, 'aucune permission déclarée sur l’endpoint');
    }

    // L'entreprise est suspendue : rien de RH ne s'ouvre, quels que soient
    // les droits (`HRP-021`, CA-1). Le contrôle est **ici** et non dans un
    // intercepteur séparé, parce que c'est ici que se trouve déjà la seule
    // question qui le déclenche — « cet endpoint touche-t-il aux données de
    // l'entreprise ? » —, et que la réponse est précisément « il exige une
    // permission ». Les routes publiques et les routes de pure session
    // (contexte, déconnexion) restent ouvertes : ce sont elles qui permettent
    // au web d'expliquer la situation plutôt que d'afficher une page blanche.
    if (request.auth.tenantStatus !== null && request.auth.tenantStatus !== 'ACTIVE') {
      logger.warn('Accès refusé — entreprise suspendue', {
        tenantId: request.auth.tenantId,
        userId: request.auth.userId,
        statut: request.auth.tenantStatus,
        ressource: `${request.method} ${routeDe(context, request)}`,
      });
      throw ApiException.tenantSuspendu();
    }

    // Module non souscrit : refusé avant même de regarder les droits. Un
    // Propriétaire détient `conges.*` par son rôle ; l'offre décide si le
    // module existe chez lui. Déduit du domaine de la permission, donc sans
    // liste d'endpoints à tenir à jour (`HRP-021`).
    //
    // **Seulement pour une session d'entreprise** : un compte opérateur
    // n'appartient à aucune entreprise, donc à aucune offre. Lui répondre
    // « module non souscrit » répondrait à une question qu'il n'a pas posée,
    // et surtout court-circuiterait le cloisonnement de `HRP-022` — sa
    // tentative d'accès RH doit être refusée *pour ce qu'elle est* et partir
    // au journal d'audit de la plateforme.
    const module = moduleRequisPour(permission);
    if (
      module !== null &&
      request.auth.tenantId !== null &&
      !request.auth.modulesActifs.includes(module)
    ) {
      throw ApiException.moduleInactif(module);
    }

    const accorde = this.scopes.conditionPour(permission, {
      userId: request.auth.userId,
      tenantId: request.auth.tenantId,
      rights: request.auth.rights,
    });

    if (!accorde) {
      this.refuser(request, context, permission, 'permission non détenue');
    }

    if (accorde.condition.kind === 'aucun') {
      // Portée `PLATEFORME` à l'intérieur d'une entreprise : un droit
      // d'exploitation du SaaS n'ouvre aucune ligne RH d'un client
      // (`HRP-022`). Refusé ici plutôt que traduit en condition vide, pour que
      // la trace dise ce qui s'est passé.
      this.refuser(request, context, permission, 'portée sans accès aux données de l’entreprise');
    }

    request.authz = accorde;
    return true;
  }

  /**
   * `HRP-134` — un jeton absent, inconnu, expiré ou révoqué répond **401**
   * (`CA-4`), un jeton valide sans le périmètre de la route **403** (`CA-3`).
   * Aucune portée d'attribution n'est posée : un jeton n'appartient à
   * personne, il lit son entreprise, que le contexte ouvert par le
   * middleware borne déjà (`CA-5`).
   */
  private appelDeService(
    request: Request,
    context: ExecutionContext,
    perimetre: PerimetreJetonService,
  ): true {
    const appelant = request.service;
    if (!appelant) {
      const refus = request.serviceRefus;
      if (refus?.jetonId !== undefined && refus.tenantId !== undefined) {
        // Un jeton qu'on connaît et qu'on refuse a une entreprise : l'incident
        // lui appartient. Un jeton inconnu n'en a aucune, il reste un `warn`.
        suivreEcritureAudit(
          this.audit.consignerDetache({
            resourceType: AUDIT_RESOURCES.JETON_SERVICE,
            resourceId: refus.jetonId,
            action: AUDIT_ACTIONS.APPEL_SERVICE_REFUSE,
            tenantId: refus.tenantId,
            actorUserId: null,
            reason: `jeton ${refus.motif === 'EXPIRE' ? 'expiré' : 'révoqué'} — ${request.method} ${routeDe(context, request)}`,
          }),
          'integrations.jeton.refuse',
        );
      }
      logger.warn('Appel de service refusé', {
        motif: refus?.motif ?? 'ABSENT',
        ressource: `${request.method} ${routeDe(context, request)}`,
      });
      throw ApiException.unauthenticated();
    }

    if (!appelant.perimetres.includes(perimetre)) {
      this.refuserService(request, context, `périmètre ${perimetre} non porté`);
    }

    if (appelant.tenantStatus !== 'ACTIVE') {
      throw ApiException.tenantSuspendu();
    }

    return true;
  }

  private refuserService(request: Request, context: ExecutionContext, motif: string): never {
    const appelant = request.service as NonNullable<Request['service']>;
    const ressource = `${request.method} ${routeDe(context, request)}`;
    logger.warn('Appel de service hors périmètre', { jetonId: appelant.jetonId, ressource, motif });
    suivreEcritureAudit(
      this.audit.consignerDetache({
        resourceType: AUDIT_RESOURCES.JETON_SERVICE,
        resourceId: appelant.jetonId,
        action: AUDIT_ACTIONS.APPEL_SERVICE_REFUSE,
        tenantId: appelant.tenantId,
        actorUserId: null,
        reason: `hors périmètre — ${ressource.slice(0, 200)} : ${motif}`,
      }),
      'integrations.jeton.hors_perimetre',
    );
    throw ApiException.forbidden('Out of service token scope');
  }

  private marqueur(cle: string, context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean>(cle, [context.getHandler(), context.getClass()]) ??
      false
    );
  }

  /**
   * Journalise le refus et le lève (`CA-4`).
   *
   * En `warn` et dans les journaux techniques, **pas** dans le journal d'audit
   * métier : un refus d'autorisation est un incident d'exploitation, pas un
   * acte RH opposable. Y verser chaque tentative noierait le journal que
   * `HRP-027` donne à lire au client.
   *
   * **Deux exceptions**, et les deux portent sur ce qui ne relève plus de
   * l'incident ordinaire : l'opérateur plateforme qui vise une ressource RH
   * (`HRP-022`), et le refus d'une **permission sensible** — un export de
   * l'annuaire, un salaire, le journal lui-même (`HRP-042`, TST-027).
   * Celles-là sont des tentatives d'accès à du confidentiel, et c'est un fait
   * que le client doit pouvoir retrouver six mois plus tard.
   *
   * Des identifiants, une permission, une route. Jamais de nom, d'adresse ni
   * de corps de requête (HRP-008).
   */
  private refuser(
    request: Request,
    context: ExecutionContext,
    permission: Permission | null,
    motif: string,
  ): never {
    const acteur = request.auth as NonNullable<Request['auth']>;
    const ressource = `${request.method} ${routeDe(context, request)}`;

    logger.warn('Accès refusé', {
      userId: acteur.userId,
      tenantId: acteur.tenantId,
      permission,
      ressource,
      motif,
    });

    // Un **opérateur plateforme** qui vise une ressource RH ne relève pas de
    // l'incident d'exploitation ordinaire : c'est la seule promesse que
    // `HRP-022` fait au client — l'éditeur n'entre pas chez lui — et une
    // promesse qui ne laisse de trace que dans les journaux techniques,
    // effacés par la rotation, ne se vérifie pas six mois plus tard. Elle part
    // donc aussi au journal métier (`CA-4` du ticket, DoD).
    //
    // Détachée et hors portée tenant : il n'y a pas de transaction à laquelle
    // la rattacher — la requête est refusée — et l'opérateur n'ouvre aucune
    // entreprise. L'entrée est donc une entrée de **plateforme**,
    // `tenant_id` nul, visible de l'éditeur et d'aucun client : le journal
    // d'une entreprise ne doit pas se remplir des gestes d'un tiers.
    // Refus d'une permission sensible par un compte d'entreprise (`TST-027`).
    // Rattaché au tenant de l'acteur : c'est **son** journal que la question
    // concerne — « qui a tenté d'exporter l'annuaire, et quand ? ».
    if (acteur.tenantId !== null && permission !== null && isSensitivePermission(permission)) {
      suivreEcritureAudit(
        this.audit.consignerDetache({
          resourceType: AUDIT_RESOURCES.ENDPOINT,
          resourceId: ressource.slice(0, 64),
          action: AUDIT_ACTIONS.ACCES_REFUSE,
          tenantId: acteur.tenantId,
          actorUserId: acteur.userId,
          actorRoles: acteur.roles,
          reason: `permission sensible refusée — ${permission} : ${motif}`,
        }),
        'authz.sensible.acces_refuse',
      );
    }

    if (acteur.tenantId === null && permission !== null && !isPlatformPermission(permission)) {
      suivreEcritureAudit(
        this.audit.consignerDetache({
          resourceType: AUDIT_RESOURCES.ENDPOINT,
          resourceId: ressource.slice(0, 64),
          action: AUDIT_ACTIONS.ACCES_REFUSE,
          tenantId: null,
          actorUserId: acteur.userId,
          actorRoles: acteur.roles,
          reason: `opérateur plateforme — ${permission} : ${motif}`,
        }),
        'authz.plateforme.acces_rh_refuse',
      );
    }

    throw ApiException.forbidden();
  }
}

/**
 * Route visée, telle qu'elle est déclarée — `/employes/:id` et non
 * `/employes/0193…`. Un journal ne doit pas devenir l'endroit où l'on retrouve
 * les identifiants que l'on vient de refuser.
 */
function routeDe(context: ExecutionContext, request: Request): string {
  const route = (request as { route?: { path?: string } }).route?.path;
  return route ?? `${context.getClass().name}.${context.getHandler().name}`;
}
