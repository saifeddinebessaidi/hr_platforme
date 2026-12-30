import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PERMISSION_DE_LA_PORTE, type DefinitionRapport, type PorteRapport } from '@hrp/shared';
import { runWithAuthzScope, runWithoutAuthzScope } from '../../authz/authz-context';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { ScopeService } from '../../authz/scope.service';
import { createLogger } from '../../common/logger/logger';
import { ReveilDeFile } from '../../common/taches/reveil-de-file';
import { tachesDeFondActives } from '../../common/taches/taches-de-fond';
import {
  requireTenantId,
  runWithTenant,
  runWithoutTenant,
} from '../../common/tenant/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { GenerateurRapportsService, relireDefinition } from './generateur.service';

const logger = createLogger('rapports');

/** Une exécution réclamée et restée en cours au-delà est une passe tuée. */
export const DUREE_MAX_EXECUTION_MS = 60 * 60 * 1000;
/** Par passe : une file chargée ne monopolise pas le processus. */
const EXECUTIONS_PAR_PASSE = 3;

export interface RapportPassageExecutions {
  terminees: number;
  echecs: number;
  interrompues: number;
  effacees: number;
}

/**
 * `HRP-132`, `CA-6` — les rapports composés calculés en tâche de fond.
 *
 * **Au nom du demandeur, sous sa porte** (`CA-3`) — exactement comme les
 * rapports planifiés (`HRP-129`) : ses droits sont **relus** au moment du
 * calcul, la portée de la permission de la porte qu'il a empruntée est posée
 * par `runWithAuthzScope`, et un compte coupé ou qui a perdu la porte entre
 * la demande et le calcul n'obtient rien. Il n'existe aucun chemin par
 * lequel le périmètre d'un autre entrerait.
 *
 * **Réclamer avant de calculer** (`HRP-046`, `HRP-062`) : un `updateMany`
 * conditionné au statut fait qu'une exécution n'est calculée qu'une fois,
 * même par deux processus. Une passe tuée laisse une exécution `EN_COURS`,
 * que la passe suivante déclare interrompue au-delà d'une heure plutôt que
 * de la laisser promettre un résultat qui ne viendra pas.
 *
 * **Le résultat s'efface au bout d'un jour** : c'est un chiffre calculé sur
 * un périmètre à un instant, et le conserver plus longtemps aurait fait de
 * la table un second registre — celui qu'on relit des semaines plus tard en
 * croyant lire l'état présent.
 */
@Injectable()
export class ExecutionsRapportWorker implements OnModuleInit, OnModuleDestroy {
  /**
   * Réveillée par la demande : quelqu'un attend devant son écran.
   * Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
   */
  private readonly reveil = new ReveilDeFile(() =>
    this.prisma.bases.pourChaque('ExecutionsRapportWorker', () => this.tick()),
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly attributions: RoleAssignmentService,
    private readonly scopes: ScopeService,
    private readonly generateur: GenerateurRapportsService,
  ) {}

  onModuleInit(): void {
    if (process.env['NODE_ENV'] === 'test') return;
    this.generateur.surMiseEnFile(() => this.reveil.signaler());
    this.reveil.demarrer({ rattrapage: tachesDeFondActives() });
  }

  onModuleDestroy(): void {
    this.reveil.arreter();
  }

  private async tick(): Promise<void> {
    try {
      const { terminees, echecs } = await this.executer();
      // Passe pleine : il en reste peut-être, la suite n'attend pas une heure.
      if (terminees + echecs >= EXECUTIONS_PAR_PASSE) this.reveil.signaler();
    } catch (erreur) {
      logger.error('Échec d’un passage de la tâche des rapports composés', {
        error: (erreur as Error).message,
      });
    }
  }

  async executer(maintenant = new Date()): Promise<RapportPassageExecutions> {
    const rapport: RapportPassageExecutions = {
      terminees: 0,
      echecs: 0,
      interrompues: 0,
      effacees: 0,
    };

    await runWithoutTenant('exécutions de rapports composés (HRP-132)', async () => {
      const effacees = await this.prisma.db.composedReportRun.deleteMany({
        where: { expiresAt: { lt: maintenant } },
      });
      rapport.effacees = effacees.count;

      const interrompues = await this.prisma.db.composedReportRun.updateMany({
        where: {
          status: 'EN_COURS',
          startedAt: { lt: new Date(maintenant.getTime() - DUREE_MAX_EXECUTION_MS) },
        },
        data: { status: 'ECHEC', finishedAt: maintenant, lastError: 'INTERROMPUE' },
      });
      rapport.interrompues = interrompues.count;
    });

    for (let i = 0; i < EXECUTIONS_PAR_PASSE; i++) {
      const issue = await this.executerUne();
      if (issue === null) break;
      if (issue === 'TERMINEE') rapport.terminees++;
      if (issue === 'ECHEC') rapport.echecs++;
    }

    if (rapport.terminees + rapport.echecs + rapport.interrompues > 0) {
      logger.info('Rapports composés calculés', { ...rapport });
    }
    return rapport;
  }

  private async executerUne(): Promise<'TERMINEE' | 'ECHEC' | 'RECLAMEE' | null> {
    const suivante = await runWithoutTenant(
      'prochaine exécution de rapport composé (HRP-132)',
      async () =>
        await this.prisma.db.composedReportRun.findFirst({
          where: { status: 'EN_ATTENTE' },
          orderBy: { createdAt: 'asc' },
          select: { id: true, tenantId: true },
        }),
    );
    if (!suivante) return null;

    return runWithTenant(suivante.tenantId, async () => {
      const { count } = await runWithoutAuthzScope(
        async () =>
          await this.prisma.db.composedReportRun.updateMany({
            where: { id: suivante.id, status: 'EN_ATTENTE' },
            data: { status: 'EN_COURS', startedAt: new Date() },
          }),
      );
      // Réclamée par une autre passe : ce n'est pas un échec, on passe.
      if (count !== 1) return 'RECLAMEE';

      try {
        await this.calculer(suivante.id);
        return 'TERMINEE';
      } catch (erreur) {
        await runWithoutAuthzScope(
          async () =>
            await this.prisma.db.composedReportRun.update({
              where: { id: suivante.id },
              data: {
                status: 'ECHEC',
                finishedAt: new Date(),
                lastError: motifDEchec(erreur),
              },
            }),
        );
        logger.warn('Rapport composé en échec', {
          executionId: suivante.id,
          error: (erreur as Error).message,
        });
        return 'ECHEC';
      }
    });
  }

  private async calculer(id: string): Promise<void> {
    const execution = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.composedReportRun.findUniqueOrThrow({
          where: { id },
          select: {
            gate: true,
            definition: true,
            requestedByUserId: true,
            requestedBy: { select: { status: true } },
          },
        }),
    );
    const porte = execution.gate as PorteRapport;
    const definition: DefinitionRapport = relireDefinition(execution.definition);

    if (execution.requestedBy.status !== 'ACTIVE') throw new EchecExecution('COMPTE_INACTIF');
    const droits = await this.attributions.effectiveRightsFor(execution.requestedByUserId);
    const portee = this.scopes.conditionPour(PERMISSION_DE_LA_PORTE[porte], {
      userId: execution.requestedByUserId,
      tenantId: requireTenantId(),
      rights: droits,
    });
    if (!portee) throw new EchecExecution('PERMISSION');

    // `await` à l'intérieur : une promesse Prisma rendue sans être attendue
    // repasserait par la portée qu'on croit avoir posée (piège
    // `runWithoutAuthzScope`, `HRP-092`).
    const resultat = await runWithAuthzScope(
      portee,
      async () => await this.generateur.composer(definition, porte, droits),
    );

    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.composedReportRun.update({
          where: { id },
          data: GenerateurRapportsService.terminer(resultat, new Date()),
        }),
    );
  }
}

/** Un échec nommé — le motif part en base, jamais un message technique libre. */
class EchecExecution extends Error {
  constructor(readonly motif: 'COMPTE_INACTIF' | 'PERMISSION') {
    super(motif);
  }
}

function motifDEchec(erreur: unknown): string {
  if (erreur instanceof EchecExecution) return erreur.motif;
  return 'CALCUL';
}
