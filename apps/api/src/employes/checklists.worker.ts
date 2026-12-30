import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { ChecklistService } from './checklist.service';

const logger = createLogger('employes');

/** Tâches en retard traitées par passage. Borne la durée d'un cycle. */
export const TAILLE_DE_LOT_CHECKLISTS = 500;

/** Intervalle entre deux passages. */
export const INTERVALLE_CHECKLISTS_MS = 24 * 60 * 60 * 1000;

/**
 * Rappel des tâches de checklist échues (HRP-055, `CA-3`).
 *
 * La sélection est « **échue et pas faite** », jamais « échue aujourd'hui » —
 * même règle que la tâche des départs (`HRP-038`) et pour la même raison :
 * trois jours d'arrêt se rattrapent en une passe, et une tâche cochée entre
 * deux passages sort d'elle-même de la sélection, sans drapeau à tenir.
 *
 * La **non-duplication vient de la table des notifications** (`HRP-028`) :
 * l'index partiel y absorbe le rejeu tant que la notification n'est pas lue.
 * Tenir ici un second registre de ce qui a déjà été envoyé ferait deux
 * vérités sur la même question.
 *
 * Les tâches **automatiques sont exclues** : personne ne peut les cocher, et
 * rappeler quelqu'un d'un geste qu'il n'a pas le droit de faire ne sert qu'à
 * user l'attention.
 */
export interface RapportDeRappels {
  /** Tâches échues examinées. */
  examinees: number;
  /** Rappels effectivement émis — moins nombreux : tous n'ont pas de compte. */
  rappels: number;
}

@Injectable()
export class ChecklistsWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly checklists: ChecklistService,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `rappelerLesTachesEchues` directement : une minuterie
    // y rendrait les résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('ChecklistsWorker', () => this.tick()),
      INTERVALLE_CHECKLISTS_MS,
    );
    this.minuterie.unref();
    logger.info('Tâche des checklists démarrée', { intervalleMs: INTERVALLE_CHECKLISTS_MS });
  }

  onModuleDestroy(): void {
    if (this.minuterie) clearInterval(this.minuterie);
  }

  private async tick(): Promise<void> {
    if (this.enCours) return;
    this.enCours = true;
    try {
      await this.rappelerLesTachesEchues();
    } catch (erreur) {
      logger.error('Échec d’un passage de la tâche des checklists', {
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
   * la tâche des départs — mais chaque rappel part **dans la portée de son
   * entreprise** : c'est elle qui donne son `tenant_id` à la notification.
   */
  async rappelerLesTachesEchues(
    maintenant: Date = new Date(),
    taille: number = TAILLE_DE_LOT_CHECKLISTS,
  ): Promise<RapportDeRappels> {
    const entreprises = await runWithoutTenant('rappels de checklist (HRP-055)', async () =>
      this.prisma.db.$queryRawUnsafe<{ tenant_id: string }[]>(
        `SELECT DISTINCT t."tenant_id"
           FROM "checklist_task" t
          WHERE t."status" = 'A_FAIRE' AND t."automatic" = false AND t."due_date" < $1::date
          LIMIT $2::int`,
        maintenant.toISOString().slice(0, 10),
        taille,
      ),
    );

    let examinees = 0;
    let rappels = 0;

    for (const { tenant_id: tenantId } of entreprises) {
      await runWithTenant(tenantId, async () => {
        const taches = await this.checklists.tachesEnRetard(maintenant);
        examinees += taches.length;

        for (const tache of taches.slice(0, taille)) {
          if (await this.checklists.rappelerUneTache(tache)) rappels += 1;
        }
      });
    }

    if (examinees > 0) logger.info('Tâches de checklist en retard', { examinees, rappels });

    return { examinees, rappels };
  }
}
