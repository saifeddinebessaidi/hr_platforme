import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createLogger } from '../../common/logger/logger';
import { tachesDeFondActives } from '../../common/taches/taches-de-fond';
import { runWithoutTenant } from '../../common/tenant/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { ExtractionCompetencesService } from './extraction.service';

const logger = createLogger('extraction-competences-expiration');

/** Une fois par jour : l'expiration se compte en jours (`HRP-130`). */
export const INTERVALLE_EXPIRATION_PROPOSITIONS_MS = 24 * 60 * 60 * 1000;

/**
 * Expiration des propositions non tranchées.
 *
 * **Aucune entrée au journal** (`HRP-093`, même arbitrage) : une expiration
 * est le fonctionnement normal du produit, pas un acte — elle efface un
 * extrait, elle n'écrit rien sur personne.
 */
@Injectable()
export class ExtractionCompetencesWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | null = null;
  private enCours = false;

  constructor(
    private readonly extractions: ExtractionCompetencesService,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    if (!tachesDeFondActives()) return;
    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('ExtractionCompetencesWorker', () => this.tick()),
      INTERVALLE_EXPIRATION_PROPOSITIONS_MS,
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
      logger.error('Échec de l’expiration des propositions d’extraction', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  async executer(maintenant = new Date()): Promise<number> {
    const expirees = await runWithoutTenant(
      'expiration des propositions d’extraction de toutes les entreprises',
      async () => await this.extractions.expirer(maintenant),
    );
    if (expirees > 0) logger.info('Propositions d’extraction expirées', { expirees });
    return expirees;
  }
}
