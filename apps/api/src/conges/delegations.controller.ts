import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  creerDelegationPourAutruiSchema,
  creerDelegationSchema,
  type CreerDelegationInput,
  type CreerDelegationPourAutruiInput,
  type Delegation,
} from '@hrp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { DelegationsService } from './delegation.service';

const idSchema = z.string().uuid();

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}

/**
 * Délégations de validation des congés (HRP-127, `EXI-CON-06`).
 *
 * **Deux portes, deux populations** (`HRP-017`, une permission par route) :
 * `conges.delegation.gerer` désigne **son** remplaçant — le délégant est
 * l'appelant, aucun champ ne le désigne, si bien qu'on ne délègue pas
 * l'équipe d'un autre par une requête écrite à la main (`HRP-060`, même
 * forme) ; `conges.delegation.administrer` tient celles de toute
 * l'entreprise, pour le manager parti sans avoir prévu.
 */
@Controller('conges/delegations')
export class DelegationsCongeController {
  constructor(private readonly delegations: DelegationsService) {}

  /** Les miennes, données ou reçues. */
  @Get()
  @RequierePermission(PERMISSIONS.CONGES_DELEGATION_GERER)
  async miennes(@Req() requete: Request): Promise<Delegation[]> {
    return this.delegations.miennes(acteur(requete));
  }

  @Post()
  @RequierePermission(PERMISSIONS.CONGES_DELEGATION_GERER)
  async creer(
    @Body(zodPipe(creerDelegationSchema)) corps: CreerDelegationInput,
    @Req() requete: Request,
  ): Promise<Delegation> {
    return this.delegations.creerPourSoi(corps, acteur(requete));
  }

  /** `CA-6` — révocation anticipée, par le délégant. */
  @Post(':id/revoquer')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.CONGES_DELEGATION_GERER)
  async revoquer(@Param('id') id: string, @Req() requete: Request): Promise<Delegation> {
    return this.delegations.revoquer(idSchema.parse(id), acteur(requete), false);
  }

  @Get('entreprise')
  @RequierePermission(PERMISSIONS.CONGES_DELEGATION_ADMINISTRER)
  async entreprise(@Req() requete: Request): Promise<Delegation[]> {
    return this.delegations.entreprise(acteur(requete));
  }

  @Post('entreprise')
  @RequierePermission(PERMISSIONS.CONGES_DELEGATION_ADMINISTRER)
  async creerPourAutrui(
    @Body(zodPipe(creerDelegationPourAutruiSchema)) corps: CreerDelegationPourAutruiInput,
    @Req() requete: Request,
  ): Promise<Delegation> {
    return this.delegations.creerPourAutrui(corps, acteur(requete));
  }

  @Post('entreprise/:id/revoquer')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.CONGES_DELEGATION_ADMINISTRER)
  async revoquerPourAutrui(@Param('id') id: string, @Req() requete: Request): Promise<Delegation> {
    return this.delegations.revoquer(idSchema.parse(id), acteur(requete), true);
  }
}
