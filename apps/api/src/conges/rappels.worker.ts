import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  joursEcoules,
  rappelsDus,
  type NotificationType,
  type TypeRappel,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { requireTenantId, runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { jourCourant } from './solde.service';
import { ResolveurValideur } from './valideur.service';

const logger = createLogger('conges');

/** Intervalle entre deux passages. */
export const INTERVALLE_RAPPELS_MS = 24 * 60 * 60 * 1000;

/**
 * À qui s'adresse chaque rappel, et par quel type de notification.
 *
 * Une **table** et non trois branches : le jour où un quatrième rappel
 * s'ajoute, il s'ajoute ici et nulle part ailleurs — c'est le même arbitrage
 * que les trois gestes de décision (`HRP-062`).
 */
const RAPPELS: Readonly<Record<TypeRappel, { notification: NotificationType; versRh: boolean }>> = {
  RELANCE: { notification: NOTIFICATION_TYPES.CONGES_DEMANDE_RAPPEL, versRh: false },
  URGENCE: { notification: NOTIFICATION_TYPES.CONGES_DEMANDE_RAPPEL_URGENT, versRh: false },
  // `CA-4` — l'escalade ne relance pas le valideur, elle prévient les RH.
  ESCALADE: { notification: NOTIFICATION_TYPES.CONGES_DEMANDE_ESCALADE, versRh: true },
};

export interface RapportRappels {
  /** Rappels effectivement envoyés, tous types confondus. */
  envoyes: number;
  /** Rappels déjà partis lors d'un passage précédent (`CA-6`). */
  dejaEnvoyes: number;
}

/**
 * Rappels et escalades du circuit de congés (HRP-066, `EXI-SOC-05`).
 *
 * Quatre décisions portent cette tâche.
 *
 * **L'idempotence vient de la base** (`CA-6`), comme les rappels de documents
 * (`HRP-046`) : clé unique `(entreprise, demande, type)`, et on **réserve
 * d'abord, on envoie ensuite**. L'ordre inverse laisserait deux exécutions
 * simultanées passer entre les mailles — et deux exécutions simultanées, un
 * jour, il y en aura.
 *
 * **Pas l'index partiel des notifications** (`HRP-028`), qui ne déduplique
 * que tant que la notification n'est pas lue : un valideur qui ouvre sa
 * relance en recevrait une nouvelle le lendemain, et tous les jours suivants.
 * Ce qu'on retient ici n'est pas « non lu », c'est « déjà envoyé ».
 *
 * **La sélection est « en attente », jamais « soumise il y a exactement deux
 * jours »** : un serveur arrêté trois jours rattrape tout en une passe, et
 * une demande déjà rappelée sort de la sélection par sa clé unique. Même
 * raisonnement que la tâche des départs (`HRP-038`) et que l'acquisition
 * (`HRP-058`).
 *
 * **Seule l'escalade part au journal d'audit.** Une relance est un
 * fonctionnement normal du produit — comme un contrôle qui joue (`HRP-061`) —,
 * tandis qu'une demande qui change de main au bout de cinq jours est un fait
 * que les RH auront à expliquer. L'entrée n'a **aucun acteur** (`HRP-038`) :
 * personne ne l'a décidée, un délai s'est écoulé.
 */
@Injectable()
export class RappelsCongesWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditService,
    private readonly valideurs: ResolveurValideur,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `executer` directement : une minuterie y rendrait
    // les résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('RappelsCongesWorker', () => this.tick()),
      INTERVALLE_RAPPELS_MS,
    );
    this.minuterie.unref();
    logger.info('Tâche de rappel des demandes de congé démarrée', {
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
      await this.executer();
    } catch (erreur) {
      logger.error('Échec d’un passage de la tâche de rappel', {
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
   * les autres tâches — mais chaque demande est traitée **dans la portée de
   * son entreprise** : c'est elle qui donne son `tenant_id` à l'entrée
   * d'audit et qui décide de qui sont les RH.
   */
  async executer(aujourdhui = jourCourant()): Promise<RapportRappels> {
    const enAttente = await runWithoutTenant(
      'rappels des demandes de congé (HRP-066)',
      async () =>
        await this.prisma.db.leaveRequest.findMany({
          where: { status: 'PENDING' },
          select: {
            id: true,
            tenantId: true,
            employeeId: true,
            approverUserId: true,
            startDate: true,
            endDate: true,
            submittedAt: true,
            reminders: { select: { kind: true } },
          },
        }),
    );

    let envoyes = 0;
    let dejaEnvoyes = 0;

    for (const demande of enAttente) {
      const dus = rappelsDus(
        {
          soumiseLe: demande.submittedAt.toISOString(),
          debut: jour(demande.startDate),
        },
        aujourdhui,
      );
      if (dus.length === 0) continue;

      const deja = new Set(demande.reminders.map((rappel) => rappel.kind));

      await runWithTenant(demande.tenantId, async () => {
        for (const type of dus) {
          if (deja.has(type)) {
            dejaEnvoyes += 1;
            continue;
          }
          const parti = await this.envoyer(demande, type, aujourdhui);
          if (parti) envoyes += 1;
          else dejaEnvoyes += 1;
        }
      });
    }

    if (envoyes > 0) logger.info('Rappels de congés envoyés', { envoyes, dejaEnvoyes });
    return { envoyes, dejaEnvoyes };
  }

  /**
   * Un rappel : **réservé d'abord, envoyé ensuite** (`CA-6`).
   *
   * L'écriture de la ligne est la réservation ; si la clé unique la refuse,
   * c'est qu'un autre passage est arrivé le premier, et rien ne part. Le
   * détour par l'exception plutôt qu'une lecture préalable est volontaire :
   * c'est la base qui tranche, et elle seule peut le faire sans fenêtre
   * (`HRP-046`).
   */
  private async envoyer(
    demande: {
      id: string;
      employeeId: string;
      approverUserId: string | null;
      startDate: Date;
      endDate: Date;
      submittedAt: Date;
    },
    type: TypeRappel,
    aujourdhui: string,
  ): Promise<boolean> {
    const reserve = await this.reserver(demande.id, type);
    if (!reserve) return false;

    const regle = RAPPELS[type];
    const destinataires = regle.versRh
      ? await this.valideurs.candidatsRh()
      : await this.destinatairesDuValideur(demande.approverUserId);

    // Personne à prévenir : la réservation reste, et c'est voulu — rien ne
    // changera demain, et réessayer chaque jour n'enverrait rien de plus.
    if (destinataires.length === 0) return false;

    const jours = joursEcoules(demande.submittedAt.toISOString().slice(0, 10), aujourdhui);

    if (regle.versRh) await this.consignerLEscalade(demande.id, jours);

    /*
     * Les variables sont **exactement celles que le type déclare**
     * (`HRP-028`) : les variables d'un type sont son contrat, et en passer
     * de trop laisse croire qu'elles seront affichées.
     */
    const demandeur = await this.nomDuDemandeur(demande.employeeId);
    await this.notifications.envoyer({
      type: regle.notification,
      destinataires,
      resourceId: demande.id,
      variables:
        type === 'URGENCE'
          ? { demandeur, debut: jour(demande.startDate) }
          : type === 'ESCALADE'
            ? { demandeur, jours }
            : { demandeur, debut: jour(demande.startDate), fin: jour(demande.endDate), jours },
    });

    return true;
  }

  /** Écrit la réservation, ou dit qu'elle existait déjà. */
  private async reserver(demandeId: string, kind: TypeRappel): Promise<boolean> {
    try {
      await this.prisma.db.leaveRequestReminder.create({
        data: { tenantId: requireTenantId(), requestId: demandeId, kind },
        select: { id: true },
      });
      return true;
    } catch (erreur) {
      if (estViolationDUnicite(erreur)) return false;
      throw erreur;
    }
  }

  /**
   * Les destinataires d'une relance.
   *
   * Un valideur nommé, ou **la population RH** quand la cascade n'a désigné
   * personne (`HRP-063`) : une demande confiée aux RH qui tarde doit relancer
   * ceux qui l'auraient traitée, pas personne.
   */
  private async destinatairesDuValideur(valideurId: string | null): Promise<string[]> {
    return valideurId === null ? this.valideurs.candidatsRh() : [valideurId];
  }

  /**
   * L'escalade au journal d'audit (`CA-4`).
   *
   * **Aucun acteur** — comme le départ d'un employé (`HRP-038`) : personne ne
   * l'a décidée, un délai s'est écoulé. Action distincte, pour que
   * « pourquoi les RH ont-ils repris cette demande ? » ne se cherche pas
   * parmi les décisions.
   */
  private async consignerLEscalade(demandeId: string, jours: number): Promise<void> {
    await this.audit.consigner({
      action: AUDIT_ACTIONS.ESCALADER,
      resourceType: AUDIT_RESOURCES.DEMANDE_CONGE,
      resourceId: demandeId,
      actorUserId: null,
      before: null,
      after: { joursDAttente: jours },
    });
  }

  private async nomDuDemandeur(employeId: string): Promise<string> {
    const dossier = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findUnique({
          where: { id: employeId },
          select: { firstName: true, lastName: true },
        }),
    );
    return dossier ? `${dossier.firstName} ${dossier.lastName}` : '';
  }
}

const UNICITE_VIOLEE = 'P2002';

function estViolationDUnicite(erreur: unknown): boolean {
  return (
    typeof erreur === 'object' &&
    erreur !== null &&
    (erreur as { code?: unknown }).code === UNICITE_VIOLEE
  );
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}
