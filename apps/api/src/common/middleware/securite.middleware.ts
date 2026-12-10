import { entetesApi } from '@hrp/shared';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * Pose les en-têtes de sécurité sur **toute** réponse (`HRP-101`, `CA-3`).
 *
 * Middleware et non intercepteur, pour la même raison qui fait de la garde
 * d'autorisation une garde **globale** (`HRP-017`) : un intercepteur ne voit
 * que ce qui traverse le pipeline de Nest, là où une réponse d'erreur émise
 * en amont — corps trop volumineux, route inconnue, exception d'un autre
 * middleware — sort sans passer par lui. Ce sont précisément les réponses
 * qu'on oublie, et ce sont elles qu'un scanner regarde en premier.
 *
 * Il est posé **en tête de chaîne**, avant la corrélation elle-même : les
 * en-têtes doivent être écrits avant que quoi que ce soit puisse répondre.
 *
 * `X-Powered-By` est retiré ici plutôt qu'au démarrage : il n'ouvre aucune
 * faille, mais annoncer son moteur et sa version fait gagner du temps à qui
 * cherche une version vulnérable, et le dissimuler n'en coûte aucun.
 */
@Injectable()
export class SecuriteMiddleware implements NestMiddleware {
  /**
   * Calculé une fois : les valeurs sont constantes, et les recomposer à
   * chaque requête aurait été du travail par appel pour un résultat
   * identique.
   */
  private readonly entetes = Object.entries(entetesApi());

  use(_request: Request, response: Response, next: NextFunction): void {
    for (const [nom, valeur] of this.entetes) response.setHeader(nom, valeur);
    response.removeHeader('X-Powered-By');
    next();
  }
}
