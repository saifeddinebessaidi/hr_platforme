import { Body, Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  inviterSchema,
  type InvitationEnvoyee,
  type InvitationsResponse,
  type InviterInput,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { InvitationService } from './invitation.service';

/**
 * Invitations émises par l'entreprise (HRP-023).
 *
 * L'écran d'administration qui s'en sert est `HRP-024` ; ces deux endpoints
 * existent avant lui parce que la console opérateur (`HRP-020`) et l'import
 * CSV (`HRP-047`) les appelleront aussi.
 */
@Controller('utilisateurs/invitations')
export class InvitationController {
  constructor(private readonly invitations: InvitationService) {}

  /**
   * Invite un lot d'adresses (`CA-1`).
   *
   * Toujours un lot, même pour une adresse : deux endpoints — un pour
   * l'unité, un pour la masse — divergeraient à la première règle ajoutée.
   */
  @Post()
  @HttpCode(201)
  @RequierePermission(PERMISSIONS.ADMINISTRATION_UTILISATEUR_CREER)
  async inviter(
    @Body(zodPipe(inviterSchema)) body: InviterInput,
    @Req() request: Request,
  ): Promise<InvitationsResponse> {
    return this.invitations.inviter(body.invitations, request.auth?.userId ?? null);
  }

  /** Renvoie une invitation en attente : l'ancien lien meurt (`CA-4`). */
  @Post(':id/renvoyer')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.ADMINISTRATION_UTILISATEUR_CREER)
  async renvoyer(@Param('id') id: string, @Req() request: Request): Promise<InvitationEnvoyee> {
    return this.invitations.renvoyer(id, request.auth?.userId ?? null);
  }
}
