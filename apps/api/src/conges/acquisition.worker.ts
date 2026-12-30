import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { SoldeCongesService } from './solde.service';

const logger = createLogger('conges');

/** Intervalle entre deux passages. */
export const INTERVALLE_ACQUISITION_MS = 24 * 60 * 60 * 1000;

/**
 * Acquisition des droits et clôture de l'année (HRP-058, `CA-5`, `CA-6`).
 *
 * **Quotidienne, bien que l'acquisition soit mensuelle ou annuelle.** La
 * période est portée par la ligne écrite, pas par la fréquence du réveil :
 * repasser chaque jour ne crée rien de plus — la clé unique s'en charge — et
 * c'est exactement ce qui fait qu'un serveur arrêté trois jours rattrape tout
 * en une passe. Une tâche mensuelle manquerait son unique créneau.
 *
 * La **clôture de l'année** se fait au premier passage de la nouvelle année,
 * sur l'année écoulée : attendre le 31 décembre à minuit ferait dépendre une
 * perte de jours de la ponctualité d'un `setInterval`.
 */
export interface RapportAcquisition {
  /** Mouvements d'acquisition écrits. */
  acquisitions: number;
  /** Mouvements de perte écrits à la clôture de l'année précédente. */
  pertes: number;
}

@Injectable()
export class AcquisitionWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly soldes: SoldeCongesService,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `executer` directement : une minuterie y rendrait
    // les résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('AcquisitionWorker', () => this.tick()),
      INTERVALLE_ACQUISITION_MS,
    );
    this.minuterie.unref();
    logger.info('Tâche d’acquisition des congés démarrée', {
      intervalleMs: INTERVALLE_ACQUISITION_MS,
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
      logger.error('Échec d’un passage de la tâche d’acquisition', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  /**
   * Un passage, toutes entreprises confondues.
   *
   * La **sélection des entreprises** est transverse — exemption d'isolation
   * déclarée, comme la tâche des départs — mais chaque entreprise est traitée
   * **dans sa portée** : c'est elle qui donne son `tenant_id` aux mouvements
   * écrits.
   *
   * Seules les entreprises qui ont une règle d'acquisition sont visitées : en
   * visiter d'autres reviendrait à dérouler leurs effectifs pour n'écrire
   * rien.
   */
  async executer(maintenant: Date = new Date()): Promise<RapportAcquisition> {
    const aujourdhui = maintenant.toISOString().slice(0, 10);
    const anneePrecedente = Number(aujourdhui.slice(0, 4)) - 1;

    const entreprises = await runWithoutTenant('acquisition des congés (HRP-058)', async () =>
      this.prisma.db.$queryRawUnsafe<{ tenant_id: string }[]>(
        `SELECT DISTINCT r."tenant_id" FROM "leave_accrual_rule" r`,
      ),
    );

    let acquisitions = 0;
    let pertes = 0;

    for (const { tenant_id: tenantId } of entreprises) {
      await runWithTenant(tenantId, async () => {
        acquisitions += await this.soldes.acquerir(aujourdhui);
        // Rejouée chaque jour sans conséquence : la clé de période absorbe le
        // rejeu, exactement comme l'acquisition.
        pertes += await this.soldes.cloturerLAnnee(anneePrecedente);
      });
    }

    if (acquisitions > 0 || pertes > 0) {
      logger.info('Acquisition de congés', { acquisitions, pertes });
    }

    return { acquisitions, pertes };
  }
}
