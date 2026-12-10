import { Injectable } from '@nestjs/common';
import {
  NOTIFICATION_RESSOURCE_INDISPONIBLE,
  cheminDeLaNotification,
  grantedScope,
  notificationDefinition,
  paginate,
  toSkipTake,
  type EffectiveRights,
  type NotificationType,
  type Paginated,
  type PaginationQuery,
  type Permission,
} from '@hrp/shared';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { getEnv } from '../config/env';
import { MailService } from '../mail/mail.service';
import type { PieceJointeCourriel } from '../mail/mail.types';
import { createLogger } from '../common/logger/logger';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('notifications');

/**
 * Notifications applicatives (HRP-028), et leur double par courriel
 * (HRP-066, `EXI-SOC-05`).
 *
 * Service générique, appelé par les congés, la performance, les postes et les
 * primes. Il existe avant eux pour la même raison que le journal d'audit :
 * poser la notification après coup obligerait à rouvrir chaque module.
 *
 * Trois règles qu'aucun appelant n'a à connaître :
 *
 *  • **aucune phrase n'y entre** — une clé et des variables, prises dans le
 *    catalogue partagé (`CA-3`) ;
 *  • **le destinataire est filtré sur sa permission** (`CA-2`) : avertir
 *    quelqu'un d'une action qu'il ne peut pas ouvrir, c'est lui révéler
 *    qu'elle existe et le laisser devant une porte fermée ;
 *  • **le rejeu ne duplique rien** (`CA-4`), l'index partiel s'en charge en
 *    base plutôt qu'une lecture préalable qui laisserait passer les
 *    concurrences ;
 *  • **le courriel part avec la notification** quand le type en déclare un
 *    (`HRP-066`). Écrit au point d'appel, il aurait été oublié au cinquième
 *    déclencheur, et les deux canaux auraient fini par ne plus couvrir les
 *    mêmes événements. Le type décide, le service exécute — exactement comme
 *    pour la permission du destinataire.
 *
 * Le courriel ne reçoit **aucune variable de la notification** : le catalogue
 * lui donne trois textes fixes et un lien. Le motif d'un refus et le type d'un
 * congé ne peuvent donc pas s'y glisser, faute de chemin pour les y mettre
 * (`HRP-029`, `HRP-066`, `CA-2`).
 */

export interface EnvoiNotification {
  type: NotificationType;
  /** Comptes visés. Ceux qui n'ont pas la permission sont écartés (`CA-2`). */
  destinataires: readonly string[];
  /** Variables du message, conformes au catalogue. Jamais de phrase. */
  variables?: Record<string, string | number> | undefined;
  /** Ressource concernée. Entre dans la clé de déduplication. */
  resourceId?: string | null | undefined;
  /**
   * `HRP-129`, `CA-5` — une pièce jointe au courriel, pour **un seul**
   * destinataire : elle est calculée sur son périmètre, la donner à un
   * second serait exactement la fuite que le ticket interdit.
   *
   * Avec elle, un échec de mise en file **remonte** au lieu d'être tu : un
   * export qu'on croirait parti serait tracé sans avoir eu lieu.
   */
  pieceJointe?: PieceJointeCourriel | undefined;
}

export interface RapportEnvoi {
  /** Notifications effectivement créées. */
  delivrees: number;
  /** Destinataires écartés faute de permission (`CA-2`). */
  sansPermission: number;
  /** Doublons absorbés par la déduplication (`CA-4`). */
  dedupliquees: number;
}

/** Vérifie qu'une ressource visée existe encore (`CA-5`). */
export type ResolveurRessource = (resourceId: string) => Promise<boolean>;

/** Une notification telle qu'elle est relue. */
export interface NotificationLue {
  id: string;
  type: string;
  messageKey: string;
  variables: Record<string, unknown> | null;
  resourceType: string;
  resourceId: string | null;
  createdAt: Date;
  readAt: Date | null;
}

export interface NotificationOuverte extends NotificationLue {
  /** `false` quand la ressource a disparu ou est sortie du périmètre. */
  accessible: boolean;
  /** Renseignée seulement quand la ressource n'est pas accessible. */
  messageIndisponible?: string;
}

@Injectable()
export class NotificationService {
  /**
   * Résolveurs par type de ressource, enregistrés par les modules métier
   * (`CA-5`). Un type sans résolveur est réputé accessible : ce service ne
   * connaît pas les tables des modules qui n'existent pas encore, et refuser
   * par défaut rendrait toute notification inouvrable.
   */
  private readonly resolveurs = new Map<string, ResolveurRessource>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly attributions: RoleAssignmentService,
    private readonly mail: MailService,
  ) {}

  /** Branche la vérification d'existence d'un type de ressource (`CA-5`). */
  enregistrerResolveur(resourceType: string, resolveur: ResolveurRessource): void {
    this.resolveurs.set(resourceType, resolveur);
  }

  /**
   * Émet une notification pour chaque destinataire habilité.
   *
   * Un seul `createMany` : la déduplication est portée par l'index partiel
   * `notification_non_lue_unique`, et non par une lecture préalable — deux
   * émissions simultanées du même événement passeraient entre les mailles
   * d'un « vérifier puis insérer ».
   */
  async envoyer(envoi: EnvoiNotification): Promise<RapportEnvoi> {
    const definition = notificationDefinition(envoi.type);
    const destinataires = [...new Set(envoi.destinataires)];

    if (envoi.pieceJointe && (destinataires.length !== 1 || !definition.courriel)) {
      throw new Error('Une pièce jointe part vers un seul destinataire, par un type à courriel.');
    }

    if (destinataires.length === 0) {
      return { delivrees: 0, sansPermission: 0, dedupliquees: 0 };
    }

    const droits = await this.attributions.effectiveRightsForMany(destinataires);
    const habilites = destinataires.filter((userId) =>
      this.peutRecevoir(droits.get(userId), definition.permission),
    );

    if (habilites.length === 0) {
      logger.info('Notification sans destinataire habilité', {
        type: envoi.type,
        ecartes: destinataires.length,
      });
      return { delivrees: 0, sansPermission: destinataires.length, dedupliquees: 0 };
    }

    // Le tenant vient de la portée, jamais d'un paramètre. Il est répété dans
    // les données parce que Prisma l'exige au niveau des types ; l'extension
    // d'isolation y réinscrit de toute façon celui de la portée (HRP-011).
    const tenantId = requireTenantId();

    const { count } = await this.prisma.db.notification.createMany({
      data: habilites.map((recipientUserId) => ({
        tenantId,
        recipientUserId,
        type: envoi.type,
        messageKey: definition.messageKey,
        resourceType: definition.resourceType,
        resourceId: envoi.resourceId ?? null,
        ...(envoi.variables ? { variables: envoi.variables } : {}),
      })),
      skipDuplicates: true,
    });

    /*
     * Le courriel suit, **hors de la transaction d'écriture** et sans jamais
     * faire échouer l'envoi applicatif : une panne du service de messagerie
     * ne doit pas priver quelqu'un de sa notification dans l'application,
     * qui est le canal de référence (`EXI-SOC-05`).
     *
     * Il n'est envoyé qu'aux destinataires **retenus** — ceux que la
     * permission a écartés ne doivent pas apprendre par courriel l'existence
     * de ce qu'on vient de leur cacher.
     */
    await this.doublerParCourriel(envoi, definition, habilites, tenantId);

    return {
      delivrees: count,
      sansPermission: destinataires.length - habilites.length,
      dedupliquees: habilites.length - count,
    };
  }

  /**
   * Le courriel qui double la notification, quand le type en déclare un.
   *
   * **Un seul appel pour tous les déclencheurs** : écrit au point d'appel, il
   * aurait été oublié au cinquième, et les deux canaux auraient fini par ne
   * plus couvrir les mêmes événements.
   *
   * Le contenu vient **du catalogue**, pas de l'envoi : trois textes fixes et
   * un lien. Aucune variable de la notification n'y passe, si bien qu'un
   * motif de refus ou un type de congé ne peut pas s'y glisser — la règle de
   * `HRP-029` tient par construction et non par relecture.
   *
   * Un échec est **journalisé et avalé** : la notification est déjà écrite,
   * et la relancer parce que le serveur de courriel tousse créerait un
   * doublon côté application.
   */
  private async doublerParCourriel(
    envoi: EnvoiNotification,
    definition: ReturnType<typeof notificationDefinition>,
    destinataires: readonly string[],
    tenantId: string,
  ): Promise<void> {
    const courriel = definition.courriel;
    if (!courriel || destinataires.length === 0) return;

    try {
      const comptes = await this.prisma.db.user.findMany({
        where: { id: { in: [...destinataires] } },
        select: { id: true, email: true, employee: { select: { firstName: true } } },
      });

      const lien = new URL(
        cheminDeLaNotification(definition.resourceType, envoi.resourceId ?? null),
        getEnv().APP_URL,
      ).toString();

      await this.mail.enqueueBulk(
        'notification-plateforme',
        tenantId,
        comptes.map((compte) => ({
          recipient: compte.email,
          vars: {
            // Le prénom du dossier quand il existe ; sinon rien de plus que
            // ce qu'un en-tête de courriel porte déjà.
            prenom: compte.employee?.firstName ?? '',
            sujet: courriel.sujet,
            phrase: courriel.phrase,
            action: courriel.action,
            lien,
          },
          ...(envoi.pieceJointe ? { pieceJointe: envoi.pieceJointe } : {}),
        })),
      );
    } catch (erreur) {
      if (envoi.pieceJointe) throw erreur;
      logger.error('Échec de la mise en file du courriel de notification', {
        type: envoi.type,
        error: (erreur as Error).message,
      });
    }
  }

  /** Notifications d'un compte, les plus récentes d'abord. */
  async lister(
    destinataireId: string,
    pagination: PaginationQuery,
    options: { seulementNonLues?: boolean } = {},
  ): Promise<Paginated<NotificationLue>> {
    const where = {
      recipientUserId: destinataireId,
      ...(options.seulementNonLues ? { readAt: null } : {}),
    };

    const [items, total] = await this.prisma.db.$transaction([
      this.prisma.db.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toSkipTake(pagination),
      }),
      this.prisma.db.notification.count({ where }),
    ]);

    return paginate(items.map(enNotificationLue), total, pagination);
  }

  /** Compteur de la pastille (`HRP-030`, CA-1). */
  async compterNonLues(destinataireId: string): Promise<number> {
    return this.prisma.db.notification.count({
      where: { recipientUserId: destinataireId, readAt: null },
    });
  }

  /**
   * Marque une notification lue et dit si sa ressource est encore atteignable.
   *
   * La notification n'est **pas** supprimée quand la ressource a disparu
   * (`CA-5`) : le destinataire l'a peut-être déjà vue, et la faire disparaître
   * lui laisserait croire qu'il a rêvé. Il reçoit un message explicite.
   */
  async ouvrir(notificationId: string, destinataireId: string): Promise<NotificationOuverte> {
    const notification = await this.prisma.db.notification.findFirst({
      where: { id: notificationId, recipientUserId: destinataireId },
    });

    // Inexistante, d'une autre entreprise, ou adressée à quelqu'un d'autre :
    // 404 dans les trois cas (`HRP-030`, CA-4).
    if (!notification) throw ApiException.notFound('notification');

    // Le même horodatage est écrit et rendu : sans cela, deux ouvertures
    // successives rendraient deux dates différentes pour un seul fait, et la
    // seconde ne correspondrait à rien de ce qui est en base.
    const lu = notification.readAt ?? new Date();

    if (!notification.readAt) {
      await this.prisma.db.notification.update({
        where: { id: notification.id },
        data: { readAt: lu },
      });
    }

    const accessible = await this.ressourceAccessible(
      notification.type as NotificationType,
      notification.resourceType,
      notification.resourceId,
      destinataireId,
    );

    return {
      ...enNotificationLue({ ...notification, readAt: lu }),
      accessible,
      ...(accessible ? {} : { messageIndisponible: NOTIFICATION_RESSOURCE_INDISPONIBLE }),
    };
  }

  /** Marque toutes les notifications d'un compte comme lues. */
  async toutMarquerLu(destinataireId: string): Promise<number> {
    const { count } = await this.prisma.db.notification.updateMany({
      where: { recipientUserId: destinataireId, readAt: null },
      data: { readAt: new Date() },
    });
    return count;
  }

  private peutRecevoir(droits: EffectiveRights | undefined, permission: Permission): boolean {
    if (!droits) return false;
    return grantedScope(droits, permission) !== undefined;
  }

  /**
   * La ressource est-elle encore ouvrable par ce destinataire ?
   *
   * Deux causes d'indisponibilité, et les deux comptent : la ressource a
   * disparu, ou le destinataire a perdu la permission entre l'émission et la
   * lecture — un manager qui change d'équipe, un rôle retiré.
   */
  private async ressourceAccessible(
    type: NotificationType,
    resourceType: string,
    resourceId: string | null,
    destinataireId: string,
  ): Promise<boolean> {
    const definition = notificationDefinition(type);
    const droits = await this.attributions.effectiveRightsFor(destinataireId);
    if (!this.peutRecevoir(droits, definition.permission)) return false;

    if (!resourceId) return true;

    const resolveur = this.resolveurs.get(resourceType);
    if (!resolveur) return true;

    try {
      return await resolveur(resourceId);
    } catch (error) {
      // Un résolveur en panne ne doit pas transformer l'ouverture d'une
      // notification en erreur serveur : on annonce l'indisponibilité.
      logger.error('Résolveur de ressource en échec', {
        resourceType,
        error: (error as Error).message,
      });
      return false;
    }
  }
}

/** Ligne Prisma → notification relue. */
function enNotificationLue(ligne: {
  id: string;
  type: string;
  messageKey: string;
  variables: unknown;
  resourceType: string;
  resourceId: string | null;
  createdAt: Date;
  readAt: Date | null;
}): NotificationLue {
  return {
    id: ligne.id,
    type: ligne.type,
    messageKey: ligne.messageKey,
    variables: (ligne.variables ?? null) as Record<string, unknown> | null,
    resourceType: ligne.resourceType,
    resourceId: ligne.resourceId,
    createdAt: ligne.createdAt,
    readAt: ligne.readAt,
  };
}
