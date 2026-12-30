import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { DelegationsService } from './delegation.service';
import { jourCourant } from './solde.service';

const logger = createLogger('delegations-worker');
const PERIODE_MS = 24 * 60 * 60 * 1000;

/**
 * Annonce des délégations qui prennent effet (HRP-127, `CA-5`).
 *
 * **Elle n'expire rien** : l'état d'une délégation se lit sur ses dates à
 * chaque résolution et à chaque décision. Cette tâche ne fait que prévenir,
 * le jour venu, le délégataire et l'équipe d'une délégation créée d'avance.
 * Sa sélection est un **état** — « commencée, en cours, pas encore
 * annoncée » —, jamais « commence aujourd'hui » : trois jours d'arrêt se
 * rattrapent en une passe (`HRP-038`, `HRP-046`).
 */
@Injectable()
export class DelegationsWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | null = null;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly delegations: DelegationsService,
  ) {}

  onModuleInit(): void {
    if (!tachesDeFondActives()) return;
    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('DelegationsWorker', () => this.tick()),
      PERIODE_MS,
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
    } catch (cause: unknown) {
      logger.error('passage des délégations en échec', { error: (cause as Error).message });
    } finally {
      this.enCours = false;
    }
  }

  async executer(): Promise<{ annoncees: number }> {
    const aujourdhui = new Date(`${jourCourant()}T00:00:00Z`);
    const dues = await runWithoutTenant(
      'annonce des délégations de validation (HRP-127)',
      async () =>
        await this.prisma.db.delegation.findMany({
          where: {
            effectNotifiedAt: null,
            revokedAt: null,
            startsOn: { lte: aujourdhui },
            endsOn: { gte: aujourdhui },
          },
          select: { id: true, tenantId: true },
        }),
    );

    let annoncees = 0;
    for (const delegation of dues) {
      await runWithTenant(delegation.tenantId, async () => {
        if (await this.delegations.annoncerPriseDEffet(delegation.id)) annoncees += 1;
      });
    }
    return { annoncees };
  }
}
