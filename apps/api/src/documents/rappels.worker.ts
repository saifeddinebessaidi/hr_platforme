import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  HORIZON_RAPPELS,
  NOTIFICATION_TYPES,
  PERMISSIONS,
  POLITIQUES_RAPPEL,
  STATUT_TERMINAL,
  echeancesAtteintes,
  type CategorieDocument,
  type DestinataireRappel,
} from '@hrp/shared';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('documents');

/** Documents examinés par passage. Borne la durée d'un cycle. */
export const TAILLE_DE_LOT_RAPPELS = 500;

/** Intervalle entre deux passages. */
export const INTERVALLE_RAPPELS_MS = 12 * 60 * 60 * 1000;

/**
 * Rappels d'expiration (HRP-046).
 *
 * **Idempotente par construction** : chaque rappel s'inscrit sous la clé
 * `(document, échéance)`, unique en base. Une seconde passe le lendemain
 * retombe sur la même ligne et n'écrit rien (`CA-2`) — il n'y a pas de
 * « vérifier puis envoyer », qui laisserait passer deux exécutions
 * simultanées.
 *
 * Elle **rattrape** : une échéance est reconnue dès qu'elle est atteinte, pas
 * seulement le jour exact. Trois jours d'arrêt feraient sinon manquer
 * l'échéance à trente jours — précisément le rappel qu'on ne peut pas perdre.
 *
 * Et elle se tait pour les **partis** (`CA-5`) : prévenir du renouvellement du
 * contrat de quelqu'un qui a quitté l'entreprise ferait ouvrir un dossier
 * clos.
 */

/** Ce qu'un passage a fait. */
export interface RapportDeRappels {
  examines: number;
  rappels: number;
  /** Destinataires effectivement notifiés, tous rappels confondus. */
  notifies: number;
}

/** Un document échéant, tel que la sélection le rend. */
interface DocumentEcheant {
  id: string;
  tenantId: string;
  title: string;
  category: string;
  expiresOn: Date | null;
  employee: {
    id: string;
    firstName: string;
    lastName: string;
    status: string;
    userId: string | null;
    managerId: string | null;
  };
}

/** `Date` → date civile. */
function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

@Injectable()
export class RappelsWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie?: ReturnType<typeof setInterval>;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `envoyerLesRappels` directement : une minuterie y
    // rendrait les résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('RappelsWorker', () => this.tick()),
      INTERVALLE_RAPPELS_MS,
    );
    this.minuterie.unref();
    logger.info('Tâche des rappels de documents démarrée', {
      intervalleMs: INTERVALLE_RAPPELS_MS,
    });
  }

  onModuleDestroy(): void {
    if (this.minuterie) clearInterval(this.minuterie);
  }

  private async tick(): Promise<void> {
    if (this.enCours) return;
    this.enCours = true;
    try {
      await this.envoyerLesRappels();
    } catch (erreur) {
      logger.error('Échec d’un passage de la tâche des rappels', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  /**
   * Examine les documents qui expirent dans l'horizon et envoie ce qui est dû.
   *
   * La sélection est faite **hors portée tenant** — une tâche n'appartient à
   * aucune entreprise — puis chaque document est traité **sous la portée de la
   * sienne**, pour que la notification atterrisse dans le bon journal et chez
   * les bons destinataires (`HRP-011`).
   */
  async envoyerLesRappels(
    maintenant = new Date(),
    taille = TAILLE_DE_LOT_RAPPELS,
  ): Promise<RapportDeRappels> {
    const aujourdhui = jour(maintenant);
    const horizon = new Date(maintenant.getTime());
    horizon.setUTCDate(horizon.getUTCDate() + HORIZON_RAPPELS);

    const echeants = (await runWithoutTenant('tâche des rappels de documents (HRP-046)', () =>
      this.prisma.db.employeeDocument.findMany({
        where: {
          expiresOn: { not: null, lte: horizon },
          // `CA-5` — un dossier clos ne reçoit plus de rappel.
          employee: { status: { not: STATUT_TERMINAL } },
        },
        orderBy: [{ expiresOn: 'asc' }, { id: 'asc' }],
        take: taille,
        select: {
          id: true,
          tenantId: true,
          title: true,
          category: true,
          expiresOn: true,
          employee: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              status: true,
              userId: true,
              managerId: true,
            },
          },
        },
      }),
    )) as DocumentEcheant[];

    let rappels = 0;
    let notifies = 0;

    for (const document of echeants) {
      const resultat = await runWithTenant(document.tenantId, () =>
        this.traiterUnDocument(document, aujourdhui),
      );
      rappels += resultat.rappels;
      notifies += resultat.notifies;
    }

    if (rappels > 0) {
      logger.info('Rappels d’expiration envoyés', { examines: echeants.length, rappels, notifies });
    }

    return { examines: echeants.length, rappels, notifies };
  }

  /** Les échéances dues de ce document, envoyées une fois chacune. */
  private async traiterUnDocument(
    document: DocumentEcheant,
    aujourdhui: string,
  ): Promise<{ rappels: number; notifies: number }> {
    const politique = POLITIQUES_RAPPEL[document.category as CategorieDocument];
    if (document.expiresOn === null || politique.echeances.length === 0) {
      return { rappels: 0, notifies: 0 };
    }

    const dues = echeancesAtteintes(jour(document.expiresOn), aujourdhui, politique.echeances);

    let rappels = 0;
    let notifies = 0;

    for (const echeance of dues) {
      // **La réservation d'abord.** L'unicité `(document, échéance)` fait
      // office de verrou : si elle échoue, un autre passage s'en est déjà
      // chargé, et rien n'est envoyé. L'ordre inverse enverrait avant de
      // savoir s'il fallait.
      const reserve = await this.prisma.db.documentReminder.createMany({
        data: [{ tenantId: document.tenantId, documentId: document.id, daysBefore: echeance }],
        skipDuplicates: true,
      });
      if (reserve.count === 0) continue;

      rappels += 1;
      notifies += await this.prevenir(document, politique.destinataires, echeance);
    }

    return { rappels, notifies };
  }

  /** Émet les notifications d'une échéance, par destinataire déclaré. */
  private async prevenir(
    document: DocumentEcheant,
    destinataires: readonly DestinataireRappel[],
    echeance: number,
  ): Promise<number> {
    let delivrees = 0;

    if (destinataires.includes('RH')) {
      const rh = await this.comptesAvecPermission(PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER);
      const rapport = await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.EMPLOYES_DOCUMENT_EXPIRE,
        destinataires: rh,
        resourceId: document.id,
        variables: {
          employe: `${document.employee.firstName} ${document.employee.lastName}`,
          document: document.title,
          jours: echeance,
        },
      });
      delivrees += rapport.delivrees;
    }

    // `CA-4` — le texte de l'employé ne porte ni titre ni catégorie : « votre
    // titre de séjour expire » en dirait déjà trop dans une liste lue
    // par-dessus l'épaule.
    if (destinataires.includes('EMPLOYE') && document.employee.userId !== null) {
      const rapport = await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.MOI_DOCUMENT_EXPIRE,
        destinataires: [document.employee.userId],
        resourceId: document.id,
        variables: { jours: echeance },
      });
      delivrees += rapport.delivrees;
    }

    if (destinataires.includes('MANAGER') && document.employee.managerId !== null) {
      const manager = await this.prisma.db.employee.findFirst({
        where: { id: document.employee.managerId },
        select: { userId: true },
      });
      if (manager?.userId) {
        const rapport = await this.notifications.envoyer({
          type: NOTIFICATION_TYPES.EMPLOYES_DOCUMENT_EXPIRE,
          destinataires: [manager.userId],
          resourceId: document.id,
          variables: {
            employe: `${document.employee.firstName} ${document.employee.lastName}`,
            document: document.title,
            jours: echeance,
          },
        });
        delivrees += rapport.delivrees;
      }
    }

    return delivrees;
  }

  /**
   * Comptes de l'entreprise détenant une permission, par leurs rôles.
   *
   * Le rôle Employé **implicite** n'y figure pas : il n'existe pas en base
   * (`HRP-016`). C'est sans effet ici — les permissions cherchées sont des
   * droits RH, qu'aucun rôle implicite n'accorde —, mais la limite mérite
   * d'être connue avant qu'on s'en serve pour autre chose.
   */
  private async comptesAvecPermission(permission: string): Promise<string[]> {
    const attributions = await this.prisma.db.roleAssignment.findMany({
      where: { role: { permissions: { some: { permissionCode: permission } } } },
      select: { userId: true },
    });
    return [...new Set(attributions.map((ligne) => ligne.userId))];
  }
}
