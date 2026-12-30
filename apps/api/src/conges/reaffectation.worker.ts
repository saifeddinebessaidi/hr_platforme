import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { NOTIFICATION_TYPES, type TravailEnAttente } from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import type { CollecteurDeReaffectation } from '../users/desactivation.service';
import { ResolveurValideur } from './valideur.service';

const logger = createLogger('conges');

/** Intervalle entre deux passages. */
export const INTERVALLE_REAFFECTATION_MS = 24 * 60 * 60 * 1000;

/**
 * Ce qu'un compte coupé laisse en plan côté congés (`HRP-025`, `CA-5`).
 *
 * Il **ne réaffecte rien** — c'est le contrat du collecteur, et le ticket
 * `HRP-025` l'a posé pour une raison qui tient toujours : couper un accès est
 * souvent un geste d'urgence, et il ne doit pas déclencher d'écriture
 * métier. Il signale ; la tâche ci-dessous ré-aiguille, plus tard et à froid.
 */
@Injectable()
export class CollecteurCongesReaffectation implements CollecteurDeReaffectation {
  readonly domaine = 'conges';

  constructor(private readonly prisma: PrismaService) {}

  async enAttentePour(userId: string): Promise<readonly TravailEnAttente[]> {
    const nombre = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.leaveRequest.count({
          where: { approverUserId: userId, status: 'PENDING' },
        }),
    );

    return nombre === 0 ? [] : [{ domaine: this.domaine, type: 'demande_conge', nombre }];
  }
}

export interface RapportReaffectation {
  /** Demandes renvoyées aux RH. */
  reaffectees: number;
}

/**
 * Réaffectation des demandes dont le valideur a été coupé (HRP-063, `CA-5`).
 *
 * **Une tâche et non un effet de la coupure.** `HRP-025` a tranché : couper
 * un accès est souvent un geste d'urgence, et il ne doit rien écrire d'autre
 * que ce qu'il ferme. La coupure *signale* (le collecteur ci-dessus), et le
 * ré-aiguillage se fait à froid — ce qui a l'avantage de rattraper aussi les
 * comptes désactivés par un autre chemin que `DesactivationService.couper`,
 * ou avant que ce ticket n'existe.
 *
 * **Vers la population RH, jamais vers une personne.** Choisir un nom serait
 * la décision humaine que `HRP-025` refuse de prendre à la place de
 * quelqu'un ; renvoyer à « les RH » ne choisit personne et rend la demande
 * visible dans leur file (`HRP-062`). C'est exactement ce que `CA-5`
 * demande : réaffectée et signalée, pas attribuée.
 *
 * **La sélection est « valideur inutilisable », jamais « coupé hier ».** Un
 * serveur arrêté trois jours rattrape tout en une passe, et une demande déjà
 * ré-aiguillée sort de la sélection d'elle-même — `approver_user_id` étant
 * devenu nul, elle n'a plus de valideur à vérifier. Même raisonnement que la
 * tâche des départs (`HRP-038`).
 */
@Injectable()
export class ReaffectationValideurWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly valideurs: ResolveurValideur,
    private readonly notifications: NotificationService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `executer` directement : une minuterie y rendrait
    // les résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('ReaffectationValideurWorker', () => this.tick()),
      INTERVALLE_REAFFECTATION_MS,
    );
    this.minuterie.unref();
    logger.info('Tâche de réaffectation des valideurs démarrée', {
      intervalleMs: INTERVALLE_REAFFECTATION_MS,
    });
  }

  onModuleDestroy(): void {
    if (this.minuterie) clearInterval(this.minuterie);
  }

  private async tick(): Promise<void> {
    if (this.enCours) return;
    this.enCours = true;
    try {
      await this.executer();
    } catch (erreur) {
      logger.error('Échec d’un passage de la tâche de réaffectation', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  /**
   * Un passage, toutes entreprises confondues.
   *
   * La **sélection** est transverse — exemption d'isolation déclarée, comme
   * la tâche d'acquisition — mais chaque entreprise est traitée **dans sa
   * portée** : c'est elle qui donne son `tenant_id` à l'entrée d'audit et
   * qui décide de qui sont les RH.
   */
  async executer(): Promise<RapportReaffectation> {
    const orphelines = await runWithoutTenant(
      'réaffectation des valideurs de congés (HRP-063)',
      async () =>
        await this.prisma.db.leaveRequest.findMany({
          where: {
            status: 'PENDING',
            approverUserId: { not: null },
            approver: { status: { not: 'ACTIVE' } },
          },
          select: { id: true, tenantId: true, approverUserId: true, employeeId: true },
        }),
    );

    let reaffectees = 0;
    for (const demande of orphelines) {
      await runWithTenant(demande.tenantId, async () => {
        await this.reaffecter(demande.id, demande.approverUserId);
        reaffectees += 1;
      });
    }

    if (reaffectees > 0) logger.info('Demandes de congé réaffectées aux RH', { reaffectees });
    return { reaffectees };
  }

  /**
   * Une demande renvoyée aux RH.
   *
   * L'entrée d'audit n'a **aucun acteur** — comme le départ d'un employé
   * (`HRP-038`) : personne n'a réaffecté, un compte a été coupé et la
   * conséquence s'applique le jour où la tâche passe.
   */
  private async reaffecter(id: string, ancienValideur: string | null): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const touchees = await tx.leaveRequest.updateMany({
        // Le statut est dans le `where` : une demande tranchée entre la
        // sélection et l'écriture ne doit pas être ré-aiguillée après coup.
        where: { id, status: 'PENDING' },
        data: { approverUserId: null, approverSource: 'HR' },
      });
      if (touchees.count === 0) return;

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.REAFFECTER,
          resourceType: AUDIT_RESOURCES.DEMANDE_CONGE,
          resourceId: id,
          actorUserId: null,
          before: { valideurSource: 'MANAGER', valideurId: ancienValideur ?? '' },
          after: { valideurSource: 'RH' },
        },
        tx,
      );
    });

    // Hors transaction : une panne du service de notification ne doit pas
    // laisser la demande sur un compte fermé.
    const destinataires = await this.valideurs.candidatsRh();
    if (destinataires.length === 0) return;

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.CONGES_DEMANDE_REAFFECTEE,
      destinataires,
      resourceId: id,
    });
  }
}
