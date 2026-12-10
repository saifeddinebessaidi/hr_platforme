import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import {
  ERROR_CODES,
  FENETRE_APPELS_SERVICE_MS,
  NOTIFICATION_TYPES,
  PERMISSIONS,
  QUOTA_APPELS_SERVICE,
} from '@hrp/shared';
import type { Request } from 'express';
import { catchError, from, mergeMap, throwError, type Observable } from 'rxjs';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { FixedWindowCounter } from '../common/rate-limit/fixed-window';
import { NotificationService } from '../notifications/notification.service';
import { PopulationService } from '../workflow/population.service';
import type { AppelantService } from './jeton-service';
import { JetonsServiceService } from './jetons-service.service';

const logger = createLogger('integrations');

/** Les paramètres d'appel qu'on recopie à la trace : des dates et un curseur, rien de nominatif. */
const PARAMETRES_TRACES = ['du', 'au', 'format', 'apres', 'limite'] as const;

/**
 * Ce que tout appel de l'API de service traverse (`HRP-134`) — posé sur ses
 * contrôleurs, si bien qu'une route de service ajoutée demain est limitée et
 * tracée sans que personne y pense.
 *
 * - **`CA-9`** : un quota **par jeton** et non par adresse — un système de
 *   paie tourne souvent derrière la sortie unique d'un hébergeur, et c'est le
 *   jeton qui désigne le client. Au premier dépassement d'une fenêtre, les
 *   administrateurs sont prévenus ; les suivants ne répètent pas l'alerte,
 *   et l'index partiel des notifications (`HRP-028`) la déduplique encore
 *   tant qu'elle n'est pas lue.
 * - **`CA-6`** : une trace par appel, **avant** que la réponse parte — avec
 *   le jeton, la route et le volume rendu ; un appel qui échoue est tracé
 *   aussi, avec son code. Un échec d'écriture au journal fait échouer
 *   l'appel : une lecture sans trace n'est pas un succès (`HRP-042`).
 *
 * Le compteur vit en mémoire de processus, comme celui de `HRP-101` : il se
 * multiplierait par le nombre d'instances (`HRP-138`).
 */
@Injectable()
export class AppelServiceInterceptor implements NestInterceptor {
  private readonly appels = new FixedWindowCounter(FENETRE_APPELS_SERVICE_MS);

  constructor(
    private readonly audit: AuditService,
    private readonly jetons: JetonsServiceService,
    private readonly population: PopulationService,
    private readonly notifications: NotificationService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const appelant = request.service;
    if (!appelant) return next.handle();

    const route = `${request.method} ${(request as { route?: { path?: string } }).route?.path ?? request.path}`;
    const appels = this.appels.hit(appelant.jetonId);

    if (appels > QUOTA_APPELS_SERVICE) {
      return from(this.limiter(appelant, route, appels === QUOTA_APPELS_SERVICE + 1)).pipe(
        mergeMap(() =>
          throwError(() => new ApiException(ERROR_CODES.RATE_LIMITED, 'Too many requests')),
        ),
      );
    }

    return next.handle().pipe(
      mergeMap(async (valeur: unknown) => {
        await this.tracer(appelant, route, request, 'OK');
        await this.jetons.noterUsage(appelant.jetonId);
        return valeur;
      }),
      catchError((erreur: unknown) =>
        from(
          this.tracer(
            appelant,
            route,
            request,
            erreur instanceof ApiException ? erreur.code : ERROR_CODES.INTERNAL_ERROR,
          ),
        ).pipe(mergeMap(() => throwError(() => erreur))),
      ),
    );
  }

  private async tracer(
    appelant: AppelantService,
    route: string,
    request: Request,
    statut: string,
  ): Promise<void> {
    const parametres: Record<string, string> = {};
    for (const cle of PARAMETRES_TRACES) {
      const valeur = request.query[cle];
      if (typeof valeur === 'string') parametres[cle] = valeur.slice(0, 200);
    }

    await this.audit.consigner({
      action: AUDIT_ACTIONS.APPEL_SERVICE,
      resourceType: AUDIT_RESOURCES.JETON_SERVICE,
      resourceId: appelant.jetonId,
      actorUserId: null,
      after: {
        jeton: appelant.nom,
        route: route.slice(0, 200),
        statut,
        volume: request.volumeService ?? 0,
        parametres,
      },
    });
  }

  /** `CA-9` — refus, trace, et une alerte par fenêtre. */
  private async limiter(appelant: AppelantService, route: string, premier: boolean): Promise<void> {
    logger.warn('Jeton de service limité en débit', {
      jetonId: appelant.jetonId,
      quota: QUOTA_APPELS_SERVICE,
    });
    if (!premier) return;

    await this.audit.consigner({
      action: AUDIT_ACTIONS.APPEL_SERVICE_LIMITE,
      resourceType: AUDIT_RESOURCES.JETON_SERVICE,
      resourceId: appelant.jetonId,
      actorUserId: null,
      after: { jeton: appelant.nom, route: route.slice(0, 200), quota: QUOTA_APPELS_SERVICE },
    });

    try {
      const destinataires = await this.population.detenteursEntreprise(
        PERMISSIONS.ADMINISTRATION_INTEGRATION_GERER,
      );
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.INTEGRATIONS_JETON_LIMITE,
        destinataires,
        resourceId: appelant.jetonId,
        variables: { jeton: appelant.nom },
      });
    } catch (erreur) {
      // Une alerte qui échoue ne lève pas la limite : le refus tient, et
      // l'entrée d'audit ci-dessus reste la trace du dépassement.
      logger.error('Alerte de dépassement non envoyée', {
        jetonId: appelant.jetonId,
        error: erreur instanceof Error ? erreur.message : String(erreur),
      });
    }
  }
}
