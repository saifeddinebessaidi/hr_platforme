import { Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  notificationsQuerySchema,
  type NotificationOuverteResponse,
  type NotificationResponse,
  type NotificationsPage,
  type NotificationsQueryInput,
  type ToutLireResponse,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { NotificationService } from './notification.service';

/**
 * Notifications de l'utilisateur connecté (HRP-030).
 *
 * **Aucun identifiant de destinataire n'est accepté**, nulle part : il est
 * déduit de la session, comme pour « Mon espace » (`RG-SEC-02`). Un paramètre
 * « pour qui ? » serait l'outil rêvé pour lire la boîte de quelqu'un d'autre,
 * et aucune vérification postérieure ne vaut une porte qui n'existe pas.
 */
@Controller('notifications')
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  /** Liste du destinataire, les plus récentes d'abord, et son compteur. */
  @Get()
  @RequierePermission(PERMISSIONS.MOI_NOTIFICATIONS_CONSULTER)
  async lister(
    @Query(zodPipe(notificationsQuerySchema)) query: NotificationsQueryInput,
    @Req() request: Request,
  ): Promise<NotificationsPage> {
    const destinataire = this.destinataire(request);

    const [page, nonLues] = await Promise.all([
      this.notifications.lister(
        destinataire,
        { page: query.page, pageSize: query.pageSize },
        { seulementNonLues: query.nonLues },
      ),
      this.notifications.compterNonLues(destinataire),
    ]);

    return { ...page, items: page.items.map(enReponse), nonLues };
  }

  /**
   * Marque une notification lue et dit si sa ressource est encore atteignable.
   *
   * `PATCH` et non `POST` : c'est une modification d'une ressource existante,
   * et le même appel répété produit le même état — ouvrir deux fois la même
   * notification ne doit rien casser.
   */
  @Patch(':id/lue')
  @RequierePermission(PERMISSIONS.MOI_NOTIFICATIONS_CONSULTER)
  async ouvrir(
    @Param('id') id: string,
    @Req() request: Request,
  ): Promise<NotificationOuverteResponse> {
    const ouverte = await this.notifications.ouvrir(id, this.destinataire(request));

    return {
      id: ouverte.id,
      type: ouverte.type,
      messageKey: ouverte.messageKey,
      variables: (ouverte.variables ?? null) as Record<string, string | number> | null,
      resourceType: ouverte.resourceType,
      resourceId: ouverte.resourceId,
      createdAt: ouverte.createdAt.toISOString(),
      readAt: ouverte.readAt?.toISOString() ?? null,
      accessible: ouverte.accessible,
      ...(ouverte.messageIndisponible ? { messageIndisponible: ouverte.messageIndisponible } : {}),
    };
  }

  /** Marque tout comme lu (`CA-3`). */
  @Post('tout-lire')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.MOI_NOTIFICATIONS_CONSULTER)
  async toutLire(@Req() request: Request): Promise<ToutLireResponse> {
    return { marquees: await this.notifications.toutMarquerLu(this.destinataire(request)) };
  }

  /**
   * Destinataire de la requête : celui de la session, et lui seul.
   *
   * La garde a déjà refusé les appels sans session ; l'absence serait une
   * anomalie de câblage, pas un cas métier.
   */
  private destinataire(request: Request): string {
    if (!request.auth) throw ApiException.unauthenticated();
    return request.auth.userId;
  }
}

function enReponse(notification: {
  id: string;
  type: string;
  messageKey: string;
  variables: unknown;
  resourceType: string;
  resourceId: string | null;
  createdAt: Date;
  readAt: Date | null;
}): NotificationResponse {
  return {
    id: notification.id,
    type: notification.type,
    messageKey: notification.messageKey,
    variables: (notification.variables ?? null) as Record<string, string | number> | null,
    resourceType: notification.resourceType,
    resourceId: notification.resourceId,
    createdAt: notification.createdAt.toISOString(),
    readAt: notification.readAt?.toISOString() ?? null,
  };
}
