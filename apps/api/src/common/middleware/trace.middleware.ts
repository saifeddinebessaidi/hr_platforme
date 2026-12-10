import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { newTraceId, runWithTrace } from '../trace/trace-context';

/** En-tête de corrélation renvoyé au client, à citer dans un rapport d'incident. */
export const TRACE_HEADER = 'x-trace-id';

/**
 * Ouvre un contexte de corrélation pour la durée de la requête (HRP-008).
 * Le `traceId` est renvoyé en en-tête et repris dans toute réponse d'erreur,
 * ce qui relie ce que voit l'utilisateur à ce qu'enregistre le serveur.
 */
@Injectable()
export class TraceMiddleware implements NestMiddleware {
  use(_request: Request, response: Response, next: NextFunction): void {
    const traceId = newTraceId();
    response.setHeader(TRACE_HEADER, traceId);
    runWithTrace({ traceId }, () => next());
  }
}
