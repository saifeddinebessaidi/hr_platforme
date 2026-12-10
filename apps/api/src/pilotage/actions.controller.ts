import { Controller, Get, Req } from '@nestjs/common';
import { PERMISSIONS, type ActionsDuJour } from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { ActionsPilotageService } from './actions.service';

/**
 * « À traiter aujourd'hui » — le centre d'actions des RH.
 *
 * **Un appel et non quatre** (`HRP-069`, `HRP-096`, même arbitrage) : quatre
 * appels auraient permis d'afficher « rien à faire » sur trois sections
 * pendant que la quatrième chargeait encore — exactement le message qu'on ne
 * veut jamais lire à tort.
 *
 * La route déclare `employes.actions.consulter`, accordée aux rôles RH ; sa
 * **portée** est celle qui s'applique à toutes les lectures (`HRP-017`), et
 * chaque section reste gardée par la permission de sa donnée.
 */
@Controller('pilotage/actions')
export class ActionsPilotageController {
  constructor(private readonly actions: ActionsPilotageService) {}

  @Get()
  @RequierePermission(PERMISSIONS.EMPLOYES_ACTIONS_CONSULTER)
  async duJour(@Req() requete: Request): Promise<ActionsDuJour> {
    return this.actions.duJour({
      rights: requete.auth?.rights ?? new Map(),
      modulesActifs: requete.auth?.modulesActifs ?? [],
      userId: requete.auth?.userId ?? null,
    });
  }
}
