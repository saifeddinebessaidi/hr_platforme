import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { tap } from 'rxjs';
import type { Observable } from 'rxjs';
import { createLogger } from '../logger/logger';

const logger = createLogger('http');

/**
 * Journalise chaque requête aboutie au niveau `info` (HRP-008).
 * Les requêtes en erreur sont journalisées par `AllExceptionsFilter`, qui
 * dispose du code d'erreur.
 *
 * Ni le corps, ni la chaîne de requête ne sont journalisés : ils contiennent
 * des données RH. Seuls méthode, chemin, statut et durée le sont.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const startedAt = process.hrtime.bigint();

    return next.handle().pipe(
      tap(() => {
        const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        const status = http.getResponse<Response>().statusCode;
        logger.info(`${request.method} ${routeOf(request)} → ${status}`, {
          method: request.method,
          path: routeOf(request),
          status,
          durationMs: Math.round(durationMs),
        });
      }),
    );
  }
}

/**
 * Chemin de route sans chaîne de requête : `?q=Dupont` est une donnée
 * personnelle et n'a rien à faire dans un journal.
 */
function routeOf(request: Request): string {
  const [path] = request.originalUrl.split('?');
  return path ?? request.originalUrl;
}
