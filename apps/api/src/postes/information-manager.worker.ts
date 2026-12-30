import { NOTIFICATION_TYPES } from '@hrp/shared';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('postes');

/** Intervalle entre deux passages. */
export const INTERVALLE_INFORMATION_MANAGER_MS = 24 * 60 * 60 * 1000;

export interface RapportInformationManager {
  /** Managers effectivement informés. */
  informes: number;
  /** Candidatures échues dont l'auteur n'a aucun manager : rien n'est posé. */
  sansManager: number;
}

/**
 * Information différée du manager (HRP-112, `CA-5`).
 *
 * C'est l'arbitrage central du ticket, et il tient en une phrase : **oui, le
 * manager est informé ; non, pas le jour même**. Informer immédiatement
 * aurait fait de la mobilité interne un geste qu'on n'ose pas — on en parle à
 * son responsable *avant* d'avoir postulé, ou on ne postule pas —, et ne
 * jamais l'informer aurait fait découvrir le départ d'un collaborateur par
 * son remplacement. Le délai est la réponse, et l'employé le connaît
 * **avant** de décider (`CA-4`).
 *
 * Cinq décisions portent cette tâche.
 *
 * **L'échéance est figée sur la ligne**, calculée à la soumission : relire la
 * politique au moment d'envoyer aurait pu avancer une date déjà promise
 * (`HRP-078`, même instantané).
 *
 * **La sélection est un état, jamais une date d'anniversaire** : « échue et
 * pas encore faite », jamais « échue aujourd'hui » (`HRP-038`, `HRP-046`,
 * `HRP-058`, `HRP-093`). Un serveur arrêté une semaine rattrape tout en une
 * passe, et une candidature déjà traitée sort de la sélection d'elle-même —
 * il n'y a pas de drapeau à tenir à côté.
 *
 * **On réserve d'abord, on envoie ensuite** (`HRP-046`, `HRP-066`) : l'ordre
 * inverse laisserait deux passages simultanés prévenir deux fois. La
 * réservation est conditionnée à `managerNotifiedAt IS NULL` et tranchée **en
 * base** par un `updateMany` atomique (`HRP-062`, même technique).
 *
 * **Le manager informé est celui du jour, pas celui de la soumission.**
 * Écart délibéré avec l'instantané de `HRP-078`, et pour la raison de
 * `HRP-091` : une évaluation est un acte passé, une information est un fait
 * présent — prévenir quelqu'un qui a quitté l'entreprise entre-temps n'aurait
 * prévenu personne. C'est aussi pourquoi la candidature annonce une **date**
 * et non un nom (`CA-4`) : promettre « votre manager » est tenable, promettre
 * « Untel » ne l'est pas.
 *
 * **Sans manager, rien n'est posé.** La candidature reste dans la sélection,
 * et le jour où un responsable est nommé il est informé — à l'inverse d'un
 * compte manquant qu'on aurait pu croire définitif (`HRP-093`, même
 * arbitrage, même raison : consommer l'échéance pour personne ferait manquer
 * l'information à celui qui arrive).
 *
 * **L'entrée d'audit n'a aucun acteur** (`HRP-038`, `HRP-063`, `HRP-093`) :
 * personne ne décide le jour dit, l'échéance était fixée à la soumission. Et
 * elle existe, à l'inverse des rappels qui n'en méritaient pas : « son
 * manager a-t-il été averti, et quand ? » est exactement ce qu'un salarié
 * qui s'estime pénalisé vient vérifier.
 */
@Injectable()
export class InformationManagerWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `executer` directement : une minuterie y rendrait
    // les résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('InformationManagerWorker', () => this.tick()),
      INTERVALLE_INFORMATION_MANAGER_MS,
    );
    this.minuterie.unref();
    logger.info('Tâche d’information des managers démarrée', {
      intervalleMs: INTERVALLE_INFORMATION_MANAGER_MS,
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
      logger.error('Échec d’un passage de la tâche d’information des managers', {
        error: (erreur as Error).message,
      });
    } finally {
      this.enCours = false;
    }
  }

  /** Un passage, toutes entreprises confondues. */
  async executer(aujourdhui = jourCourant()): Promise<RapportInformationManager> {
    const dues = await runWithoutTenant(
      'information différée des managers (HRP-112)',
      async () =>
        await this.prisma.db.internalApplication.findMany({
          where: {
            managerNotifiedAt: null,
            // Bornes incluses : le jour dit, l'information part (`HRP-046`,
            // une échéance est **atteinte**, pas dépassée).
            managerNotifyOn: { lte: versDate(aujourdhui) },
          },
          select: {
            id: true,
            tenantId: true,
            employeeId: true,
            jobRequest: { select: { title: true } },
          },
        }),
    );

    const rapport: RapportInformationManager = { informes: 0, sansManager: 0 };

    for (const candidature of dues) {
      await runWithTenant(candidature.tenantId, async () => {
        await this.traiter(candidature, rapport);
      });
    }

    if (rapport.informes > 0) logger.info('Managers informés d’une candidature', { ...rapport });
    return rapport;
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private async traiter(
    candidature: {
      id: string;
      employeeId: string;
      jobRequest: { title: string };
    },
    rapport: RapportInformationManager,
  ): Promise<void> {
    const employe = await this.dossier(candidature.employeeId);
    const managerUserId =
      employe?.manager?.userId == null ? null : (employe.manager.userId as string);

    // Personne à prévenir : l'échéance n'est pas consommée, et le jour où un
    // responsable est nommé l'information part.
    if (managerUserId === null) {
      rapport.sansManager += 1;
      return;
    }

    const reserve = await this.reserver(candidature.id);
    if (!reserve) return;

    // Hors transaction (`HRP-060`) : une panne du service de notification ne
    // doit pas défaire une réservation déjà consignée — et l'entrée d'audit
    // reste la preuve que l'information était due ce jour-là.
    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.POSTES_CANDIDATURE_EQUIPE,
      destinataires: [managerUserId],
      variables: {
        collaborateur: `${employe?.firstName ?? ''} ${employe?.lastName ?? ''}`.trim(),
        poste: candidature.jobRequest.title,
      },
      resourceId: candidature.id,
    });

    rapport.informes += 1;
  }

  /**
   * Pose l'horodatage **et** la trace, dans la même transaction (`HRP-026`).
   *
   * `updateMany` conditionné à `managerNotifiedAt: null` : deux passages
   * simultanés ne peuvent pas informer deux fois, et c'est la base qui
   * tranche, pas un verrou applicatif (`HRP-062`).
   */
  private async reserver(candidatureId: string): Promise<boolean> {
    return this.prisma.db.$transaction(async (tx) => {
      const pose = await tx.internalApplication.updateMany({
        where: { id: candidatureId, managerNotifiedAt: null },
        data: { managerNotifiedAt: new Date() },
      });
      if (pose.count === 0) return false;

      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.INFORMER_MANAGER,
          resourceType: AUDIT_RESOURCES.CANDIDATURE_INTERNE,
          resourceId: candidatureId,
          // Aucun acteur : l'échéance était fixée à la soumission.
          actorUserId: null,
          before: null,
          after: {},
        },
        tx,
      );

      return true;
    });
  }

  /**
   * Le dossier et son manager **du jour**, hors portée : une tâche n'a pas
   * d'attribution (`HRP-038`, `HRP-093`).
   */
  private async dossier(employeId: string): Promise<DossierLu | null> {
    return runWithoutAuthzScope(async () => {
      const trouve = await this.prisma.db.employee.findFirst({
        where: { id: employeId },
        select: {
          firstName: true,
          lastName: true,
          manager: { select: { userId: true } },
        },
      });
      return trouve;
    });
  }
}

interface DossierLu {
  firstName: string;
  lastName: string;
  manager: { userId: string | null } | null;
}

function versDate(jourCivil: string): Date {
  return new Date(`${jourCivil}T00:00:00.000Z`);
}

function jourCourant(): string {
  return new Date().toISOString().slice(0, 10);
}
