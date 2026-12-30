import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { RapportRetention } from '@hrp/shared';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { RetentionService } from './retention.service';

const logger = createLogger('confidentialite');

/** Intervalle entre deux passages. Une purge se mesure en années, pas en heures. */
export const INTERVALLE_MS = 24 * 60 * 60 * 1000;

/**
 * Application des durées de conservation (`HRP-099`, `CA-1`).
 *
 * Quatre décisions portent cette tâche.
 *
 * **Elle ne parcourt que les entreprises qui ont réglé quelque chose.** Une
 * entreprise sans ligne de politique n'a rien décidé, et une entreprise qui
 * n'a rien décidé ne doit rien perdre : la sélection part donc de
 * `retention_policy` et non de la liste des entreprises — ce qui, au
 * passage, fait d'un premier déploiement une tâche qui ne touche à rien.
 *
 * **Chaque entreprise est traitée dans sa portée.** La sélection est
 * transverse — exemption déclarée, comme la file de courriels et les départs
 * (`HRP-038`) — mais le **traitement** se fait sous `runWithTenant` : c'est
 * lui qui donne son `tenant_id` au journal, et une entrée posée hors portée
 * serait une entrée de plateforme dans le journal d'un client (`HRP-022`).
 *
 * **Un échec sur une entreprise n'arrête pas les autres.** Une contrainte
 * inattendue sur un dossier ne doit pas suspendre la purge de tout le parc ;
 * elle est journalisée en `error` et le passage continue — le rattrapage est
 * acquis, la sélection étant « échu et pas encore traité ».
 *
 * **Elle est bornée par catégorie et par passage** (`TAILLE_DE_LOT`) : dix
 * ans d'historique se purgent en plusieurs nuits plutôt qu'en une
 * transaction d'une heure.
 */
@Injectable()
export class RetentionWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  /** Garde-fou : un passage lent ne doit pas en déclencher un second. */
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly retention: RetentionService,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `passer` directement : une minuterie y rendrait les
    // résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('RetentionWorker', () => this.tick()),
      INTERVALLE_MS,
    );
    this.minuterie.unref();
    logger.info('Tâche de rétention démarrée', { intervalleMs: INTERVALLE_MS });
  }

  onModuleDestroy(): void {
    if (this.minuterie) clearInterval(this.minuterie);
  }

  private async tick(): Promise<void> {
    if (this.enCours) return;
    this.enCours = true;
    try {
      await this.passer();
    } catch (erreur) {
      logger.error('Échec d’un passage de la tâche de rétention', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  /** Un passage, toutes entreprises réglées confondues. */
  async passer(maintenant: Date = new Date()): Promise<readonly RapportRetention[]> {
    const entreprises = await this.entreprisesReglees();
    const rapports: RapportRetention[] = [];

    for (const tenantId of entreprises) {
      try {
        rapports.push(await runWithTenant(tenantId, () => this.retention.appliquer(maintenant)));
      } catch (erreur) {
        logger.error('Rétention en échec pour une entreprise', {
          tenantId,
          error: (erreur as Error).message,
        });
      }
    }

    const total = rapports.reduce((somme, rapport) => somme + rapport.total, 0);
    if (total > 0) logger.info('Rétention appliquée', { entreprises: rapports.length, total });

    return rapports;
  }

  /** Les entreprises qui ont réglé au moins une durée. */
  private async entreprisesReglees(): Promise<readonly string[]> {
    const lignes = await runWithoutTenant('application des durées de rétention', () =>
      this.prisma.db.retentionPolicy.findMany({
        distinct: ['tenantId'],
        orderBy: [{ tenantId: 'asc' }],
        select: { tenantId: true },
      }),
    );

    return lignes.map((ligne) => ligne.tenantId);
  }
}
