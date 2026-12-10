import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { readSessionCookie } from './session-cookie';
import { SessionService } from './session.service';

/**
 * Résout la session du cookie et renseigne `request.auth` (HRP-013).
 *
 * Elle s'exécute **avant** `TenantContextMiddleware`, qui ouvre la portée
 * d'isolation à partir de cet acteur. Une requête sans cookie valide traverse
 * sans acteur : aucune portée n'est ouverte, et toute requête en base échoue —
 * le défaut est le refus (HRP-011, CA-4).
 *
 * Elle ne refuse rien elle-même : refuser est le rôle du `PermissionGuard`
 * (`HRP-017`). Un middleware qui renverrait 401 rendrait tout endpoint public
 * impossible.
 *
 * Elle charge aussi les **droits effectifs** de l'acteur, en une passe avec
 * ses rôles : la garde les lit à chaque requête, et c'est ici qu'ils coûtent
 * le moins cher.
 */
@Injectable()
export class SessionMiddleware implements NestMiddleware {
  constructor(
    private readonly sessions: SessionService,
    private readonly attributions: RoleAssignmentService,
  ) {}

  async use(request: Request, _response: Response, next: NextFunction): Promise<void> {
    const token = readSessionCookie(request);
    if (!token) {
      next();
      return;
    }

    const acteur = await this.sessions.validate(token);
    if (acteur) {
      const { roles, rights } = await this.attributions.contexteAutorisation(
        acteur.tenantId,
        acteur.userId,
      );

      request.auth = {
        tenantId: acteur.tenantId,
        userId: acteur.userId,
        sessionId: acteur.sessionId,
        roles,
        rights,
        mfaSetupRequired: acteur.mfaSetupRequired,
        tenantStatus: acteur.tenantStatus,
        modulesActifs: acteur.modulesActifs,
      };
    }

    next();
  }
}
