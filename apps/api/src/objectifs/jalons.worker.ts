import { NOTIFICATION_TYPES } from '@hrp/shared';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('objectifs');

/** Intervalle entre deux passages : quotidien, comme les autres rappels. */
export const INTERVALLE_JALONS_ECHUS_MS = 24 * 60 * 60 * 1000;

export interface RapportJalonsEchus {
  notifies: number;
  dejaPris: number;
}

/**
 * `HRP-126`, `CA-4` — les jalons échus et non atteints.
 *
 * **La sélection est un état, jamais une date d'anniversaire** (`HRP-038`,
 * `HRP-046`, `HRP-093`) : « échu, non atteint, pas encore signalé » — un
 * serveur arrêté une semaine rattrape en une passe, et un jalon signalé
 * sort de la sélection de lui-même. **On réserve d'abord, on envoie
 * ensuite** (`HRP-046`, `HRP-062`) : un `updateMany` conditionné sur
 * `overdue_notified_at IS NULL` fait qu'un jalon ne se signale qu'une fois,
 * même sous deux passes simultanées.
 *
 * L'employé **et** son manager du jour, par deux types (`HRP-046`). Aucune
 * entrée d'audit (`HRP-093`) : un rappel est le fonctionnement normal du
 * produit, et la colonne réservée **est** la trace.
 */
@Injectable()
export class JalonsEchusWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  onModuleInit(): void {
    if (!tachesDeFondActives()) return;
    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('JalonsEchusWorker', () => this.tick()),
      INTERVALLE_JALONS_ECHUS_MS,
    );
    this.minuterie.unref();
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
      logger.error('Échec d’un passage de la tâche des jalons échus', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  async executer(aujourdhui = new Date().toISOString().slice(0, 10)): Promise<RapportJalonsEchus> {
    const jalons = await runWithoutTenant(
      'jalons d’objectifs échus (HRP-126)',
      async () =>
        await this.prisma.db.objectiveMilestone.findMany({
          where: {
            status: 'A_FAIRE',
            overdueNotifiedAt: null,
            // Échu : l'échéance est **passée**, la veille au plus tard
            // (`jalonEchu`) — le jour même, il ne l'est pas encore.
            dueOn: { lt: new Date(`${aujourdhui}T00:00:00.000Z`) },
            objective: { status: 'EN_COURS' },
          },
          select: { id: true, tenantId: true },
          orderBy: { id: 'asc' },
        }),
    );

    const rapport: RapportJalonsEchus = { notifies: 0, dejaPris: 0 };
    for (const jalon of jalons) {
      await runWithTenant(jalon.tenantId, async () => {
        await this.signaler(jalon.id, rapport);
      });
    }
    if (rapport.notifies > 0) logger.info('Jalons échus signalés', { ...rapport });
    return rapport;
  }

  private async signaler(jalonId: string, rapport: RapportJalonsEchus): Promise<void> {
    const { count } = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.objectiveMilestone.updateMany({
          where: { id: jalonId, overdueNotifiedAt: null, status: 'A_FAIRE' },
          data: { overdueNotifiedAt: new Date() },
        }),
    );
    if (count !== 1) {
      rapport.dejaPris += 1;
      return;
    }

    const jalon = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.objectiveMilestone.findUnique({
          where: { id: jalonId },
          select: {
            label: true,
            objectiveId: true,
            objective: {
              select: {
                employeeId: true,
                employee: {
                  select: {
                    userId: true,
                    firstName: true,
                    lastName: true,
                    manager: { select: { userId: true } },
                  },
                },
              },
            },
          },
        }),
    );
    if (!jalon) return;
    const employe = jalon.objective.employee;

    if (employe.userId !== null) {
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.PERFORMANCE_JALON_ECHU,
        destinataires: [employe.userId],
        resourceId: jalon.objectiveId,
        variables: { jalon: jalon.label },
      });
    }
    const manager = employe.manager?.userId ?? null;
    if (manager !== null) {
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.PERFORMANCE_JALON_ECHU_EQUIPE,
        destinataires: [manager],
        resourceId: jalon.objective.employeeId,
        variables: { employe: `${employe.firstName} ${employe.lastName}`, jalon: jalon.label },
      });
    }
    rapport.notifies += 1;
  }
}
