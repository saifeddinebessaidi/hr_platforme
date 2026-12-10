import { Injectable, type NestMiddleware } from '@nestjs/common';
import { ERROR_CODES, ERROR_STATUS } from '@hrp/shared';
import type { NextFunction, Request, Response } from 'express';
import { API_PREFIX } from '../common/api.constants';
import { FixedWindowCounter } from '../common/rate-limit/fixed-window';
import {
  FENETRE_JETON_MS,
  QUOTA_JETON_PAR_FENETRE,
} from '../common/rate-limit/limite-debit.decorator';
import { SEGMENT_SERVICE, jetonPresente } from './jeton-service';
import { JetonsServiceService } from './jetons-service.service';
import { getTraceId } from '../common/trace/trace-context';

const PREFIXE_SERVICE = `/${API_PREFIX}/${SEGMENT_SERVICE}/`;

const METHODES_LECTURE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Authentifie un jeton de service (`HRP-134`) — **après** la session et
 * **avant** l'isolation, qu'il ouvre à partir du jeton exactement comme la
 * session l'ouvre à partir du compte (`HRP-011`, `CA-5`).
 *
 * Trois règles :
 *
 * - **Un appel par jeton n'est jamais un appel d'utilisateur** : présenter un
 *   jeton efface l'acteur que le cookie aurait posé. Les deux ensemble
 *   feraient deux identités pour une requête, et la garde aurait à choisir.
 * - **L'espace de service est en lecture seule par déclaration** (`CA-8`) :
 *   toute autre méthode y reçoit 405 avant même l'authentification — ce
 *   n'est pas un droit qui manque, c'est une écriture qui n'existe pas.
 * - **Il ne refuse rien d'autre** (`HRP-013`, même partage) : un jeton refusé
 *   est noté sur la requête, et c'est la garde qui répond 401 ou 403 selon la
 *   route visée.
 *
 * Les échecs se comptent **par adresse** : un jeton tiré au hasard ne se
 * devine pas, mais « très improbable » n'est pas « borné » (`HRP-101`), et
 * chaque essai coûte une lecture en base.
 */
@Injectable()
export class JetonServiceMiddleware implements NestMiddleware {
  private readonly echecs = new FixedWindowCounter(FENETRE_JETON_MS);

  constructor(private readonly jetons: JetonsServiceService) {}

  async use(request: Request, reponse: Response, next: NextFunction): Promise<void> {
    if (request.originalUrl.startsWith(PREFIXE_SERVICE) && !METHODES_LECTURE.has(request.method)) {
      // Répondu ici, dans le format unique des erreurs (`HRP-007`) : aucune
      // route n'existe sous cette méthode, et l'on ne veut pas d'un 404 qui
      // laisserait chercher une écriture ailleurs.
      reponse.setHeader('Allow', 'GET, HEAD');
      reponse.status(ERROR_STATUS[ERROR_CODES.METHOD_NOT_ALLOWED]).json({
        code: ERROR_CODES.METHOD_NOT_ALLOWED,
        message: 'The service API is read-only',
        traceId: getTraceId(),
      });
      return;
    }

    const valeur = jetonPresente(request);
    if (valeur === null) {
      next();
      return;
    }

    delete request.auth;

    const adresse = `ip:${request.ip ?? request.socket.remoteAddress ?? 'inconnue'}`;
    if (this.echecs.hit(adresse, Date.now()) > QUOTA_JETON_PAR_FENETRE * 5) {
      // Au-delà, on ne lit plus la base : le seuil compte toutes les
      // présentations, et seules celles qui réussissent le remettent à zéro.
      request.serviceRefus = { motif: 'TROP_D_ECHECS' };
      next();
      return;
    }

    const resultat = await this.jetons.authentifier(valeur);
    if ('appelant' in resultat) {
      this.echecs.reset(adresse);
      request.service = resultat.appelant;
    } else {
      request.serviceRefus = resultat.refus;
    }
    next();
  }
}
