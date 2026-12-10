import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { Observable, type Subscription } from 'rxjs';
import { runWithAuthzScope } from './authz-context';

/**
 * Ouvre la portée d'autorisation autour du handler (HRP-017).
 *
 * Pourquoi un intercepteur et pas la garde : une garde renvoie un booléen,
 * elle ne **contient** pas l'exécution du handler. Elle ne peut donc pas
 * ouvrir un contexte asynchrone qui couvrirait les requêtes de la route. Un
 * intercepteur, lui, enveloppe le handler — c'est le seul endroit du cycle
 * NestJS où la portée peut être ouverte pour toute la durée du traitement.
 *
 * L'abonnement est fait **à l'intérieur** du contexte, et non la seule
 * construction de l'observable : `next.handle()` est paresseux, le handler ne
 * s'exécute qu'à l'abonnement. Ouvrir le contexte autour de la construction
 * seule le refermerait avant que la moindre requête ne parte — la même
 * subtilité que `runInScope` côté isolation tenant (`HRP-011`).
 */
@Injectable()
export class AuthzScopeInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const portee = context.switchToHttp().getRequest<Request>().authz;
    if (!portee) return next.handle();

    return new Observable((abonne) => {
      let abonnement: Subscription | undefined;
      runWithAuthzScope(portee, () => {
        abonnement = next.handle().subscribe(abonne);
      });
      return () => abonnement?.unsubscribe();
    });
  }
}
