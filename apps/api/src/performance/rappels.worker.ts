import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  RAPPEL_VERS_RH,
  STATUTS_A_RENDRE,
  evaluationEnRetard,
  rappelDu,
  type CampagneARappeler,
  type ChargeEvaluateur,
  type NatureRappel,
  type NotificationType,
  type RappelDu,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { createLogger } from '../common/logger/logger';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { requireTenantId, runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import type { EvaluationReminderKind } from '../generated/prisma/enums';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { comptesQuiSupervisent } from './population-rh';
import { STATUT_BASE, STATUT_EVALUATION } from './statuts';

const logger = createLogger('performance');

/** Intervalle entre deux passages. */
export const INTERVALLE_RAPPELS_EVALUATION_MS = 24 * 60 * 60 * 1000;

/**
 * La nature d'un rappel, d'une langue à l'autre (`HRP-075`, même règle
 * partout) : français au contrat, anglais en base.
 */
const NATURE_EN_BASE: Readonly<Record<NatureRappel, EvaluationReminderKind>> = {
  MANUELLE: 'MANUAL',
  OUVERTURE: 'OPENING',
  ECHEANCE_PROCHE: 'DUE_SOON',
  ECHEANCE_DEPASSEE: 'OVERDUE',
};

const NATURE_DEPUIS_BASE: Readonly<Record<string, NatureRappel>> = {
  MANUAL: 'MANUELLE',
  OPENING: 'OUVERTURE',
  DUE_SOON: 'ECHEANCE_PROCHE',
  OVERDUE: 'ECHEANCE_DEPASSEE',
};

/**
 * Le type de notification de chaque nature.
 *
 * Une **table** et non trois branches : le jour où un quatrième rappel
 * s'ajoute, il s'ajoute ici et nulle part ailleurs (`HRP-066`, même
 * arbitrage). `MANUELLE` est celle de `HRP-092` — la tâche ne la produit
 * jamais, mais la table reste **totale** plutôt que partielle, pour qu'une
 * nature ajoutée demain ne tombe pas dans un `undefined` silencieux
 * (`HRP-080`, `HRP-088`).
 */
const NOTIFICATION_PAR_NATURE: Readonly<Record<NatureRappel, NotificationType>> = {
  MANUELLE: NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_RELANCE,
  OUVERTURE: NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_OUVERTURE,
  ECHEANCE_PROCHE: NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_ECHEANCE,
  ECHEANCE_DEPASSEE: NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_RETARD,
};

export interface RapportRappelsEvaluation {
  /** Rappels effectivement envoyés. */
  envoyes: number;
  /** Évaluateurs regardés et laissés tranquilles (`CA-4`, `CA-5`). */
  ignores: number;
  /** Évaluateurs à relancer mais sans compte : personne à prévenir. */
  sansDestinataire: number;
}

/**
 * Rappels automatiques aux évaluateurs en retard (HRP-093, `EXI-PER-08`).
 *
 * Cinq décisions portent cette tâche.
 *
 * **Le rappel est agrégé par évaluateur, et c'est une impossibilité de
 * structure.** La règle (`rappelDu`) ne prend pas une évaluation mais une
 * **charge** — un évaluateur et un compte de copies —, si bien qu'il
 * n'existe aucun chemin par lequel huit messages partiraient pour huit
 * copies en retard. C'est la différence entre un outil utile et un outil
 * qu'on filtre dans sa boîte de réception (`HRP-066`, `HRP-072`,
 * `HRP-090`, même technique).
 *
 * **L'idempotence vient de la base** (`CA-4`) : la clé unique
 * `(entreprise, campagne, évaluateur, jour)` posée par `HRP-092`, et on
 * **réserve d'abord, on envoie ensuite**. La nature n'entre pas dans la
 * clé — écart assumé avec la spécification du ticket, qui voulait
 * `(campagne, manager, type, date)` : celle-ci est **plus stricte**, `CA-4`
 * est donc tenu a fortiori, et l'autre aurait autorisé trois courriels le
 * même matin. Une relance manuelle envoyée ce matin ferme la journée pour
 * la tâche aussi.
 *
 * **La sélection est un état, jamais une date d'anniversaire** : « les
 * campagnes lancées », puis « ce qui reste à rendre ». Un serveur arrêté
 * une semaine rattrape tout en une passe, et un évaluateur déjà rappelé
 * sort de la sélection par sa clé (`HRP-038`, `HRP-046`, `HRP-058`, même
 * raisonnement).
 *
 * **Aucun acteur, aucun journal d'audit.** Un rappel est le fonctionnement
 * normal du produit, pas un acte métier (`HRP-061`, `HRP-066`) — seule
 * l'escalade des congés en méritait une, parce qu'elle change la demande de
 * main ; ici rien ne change, on écrit à quelqu'un. La ligne de rappel est
 * elle-même la trace, et elle porte `sentByUserId` nul : personne ne l'a
 * décidée le jour dit (`HRP-038`, `HRP-063`).
 *
 * **Un évaluateur sans compte n'est pas réservé.** À l'inverse des congés,
 * où la réservation reste quand les destinataires manquent : là-bas la
 * population RH peut s'être vidée un jour et se remplir le lendemain ; ici
 * c'est le dossier du manager qui n'a pas d'accès, et consommer sa journée
 * pour rien lui ferait manquer le rappel du jour où on le lui ouvre.
 */
@Injectable()
export class RappelsEvaluationWorker implements OnModuleInit, OnModuleDestroy {
  private minuterie: NodeJS.Timeout | undefined;
  private enCours = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `executer` directement : une minuterie y rendrait
    // les résultats dépendants du temps réel.
    if (!tachesDeFondActives()) return;

    this.minuterie = setInterval(
      // Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
      () => void this.prisma.bases.pourChaque('RappelsEvaluationWorker', () => this.tick()),
      INTERVALLE_RAPPELS_EVALUATION_MS,
    );
    this.minuterie.unref();
    logger.info('Tâche de rappel des évaluations démarrée', {
      intervalleMs: INTERVALLE_RAPPELS_EVALUATION_MS,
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
      logger.error('Échec d’un passage de la tâche de rappel des évaluations', {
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
   * les autres tâches — mais chaque campagne est traitée **dans la portée de
   * son entreprise** : c'est elle qui décide de qui sont les RH.
   */
  async executer(aujourdhui = jourCourant()): Promise<RapportRappelsEvaluation> {
    const campagnes = await runWithoutTenant(
      'rappels automatiques des évaluations (HRP-093)',
      async () =>
        await this.prisma.db.evaluationCampaign.findMany({
          // Une campagne en brouillon n'a rien distribué, une campagne close
          // n'attend plus rien de personne (`HRP-092`, même borne).
          where: { status: 'LAUNCHED' },
          select: {
            id: true,
            tenantId: true,
            name: true,
            opensOn: true,
            closesOn: true,
            reminderThresholds: true,
          },
        }),
    );

    const rapport: RapportRappelsEvaluation = { envoyes: 0, ignores: 0, sansDestinataire: 0 };

    for (const campagne of campagnes) {
      await runWithTenant(campagne.tenantId, async () => {
        await this.traiterLaCampagne(campagne, aujourdhui, rapport);
      });
    }

    if (rapport.envoyes > 0) logger.info('Rappels d’évaluation envoyés', { ...rapport });
    return rapport;
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private async traiterLaCampagne(
    campagne: {
      id: string;
      name: string;
      opensOn: Date;
      closesOn: Date;
      reminderThresholds: number[];
    },
    aujourdhui: string,
    rapport: RapportRappelsEvaluation,
  ): Promise<void> {
    const charges = await this.chargesDe(campagne.id, jour(campagne.closesOn), aujourdhui);
    if (charges.size === 0) return;

    const aRappeler: CampagneARappeler = {
      ouvertureLe: jour(campagne.opensOn),
      clotureLe: jour(campagne.closesOn),
      seuils: campagne.reminderThresholds,
    };

    for (const [evaluateurId, { charge, enRetard }] of charges) {
      const du = rappelDu(aRappeler, charge, aujourdhui);
      if (du === null) {
        rapport.ignores += 1;
        continue;
      }

      const destinataire = await this.compteDe(evaluateurId);
      // Personne à prévenir : la journée n'est pas consommée, et le jour où
      // un accès lui est ouvert le rappel part.
      if (destinataire === null) {
        rapport.sansDestinataire += 1;
        continue;
      }

      const reserve = await this.reserver(campagne.id, evaluateurId, du, {
        aujourdhui,
        aRendre: charge.aRendre,
        enRetard,
      });
      // La course perdue se lit sur la clé unique, jamais sur une relecture :
      // deux passages simultanés liraient tous deux « pas encore rappelé ».
      if (!reserve) {
        rapport.ignores += 1;
        continue;
      }

      await this.notifier(campagne, evaluateurId, destinataire, du, charge.aRendre, aujourdhui);
      rapport.envoyes += 1;
    }
  }

  /**
   * Ce que chaque évaluateur a encore à rendre, et ce qu'il a déjà reçu.
   *
   * **Les évaluations sont lues par la relation et non par la portée**
   * (`HRP-081`) : `Evaluation` n'est pas dans `SCOPED_MODELS`, et une tâche
   * n'a de toute façon aucune attribution — c'est l'isolation par entreprise
   * qui borne, et elle n'est jamais levée.
   */
  private async chargesDe(
    campaignId: string,
    clotureLe: string,
    aujourdhui: string,
  ): Promise<Map<string, { charge: ChargeEvaluateur; enRetard: number }>> {
    const evaluations = await this.prisma.db.evaluation.findMany({
      where: {
        campaignId,
        status: { in: STATUTS_A_RENDRE.map((statut) => STATUT_BASE[statut]) },
        // Sans évaluateur, il n'y a personne à relancer : l'évaluation se
        // reconfie sur le dossier (`HRP-088`, `HRP-092`, même constat).
        evaluatorId: { not: null },
      },
      select: { evaluatorId: true, status: true },
    });
    if (evaluations.length === 0) return new Map();

    const rappels = await this.prisma.db.evaluationReminder.findMany({
      where: { campaignId },
      select: { evaluatorId: true, kind: true, threshold: true, remindedOn: true },
      orderBy: { remindedOn: 'asc' },
    });

    const charges = new Map<string, { charge: ChargeEvaluateur; enRetard: number }>();

    for (const evaluation of evaluations) {
      const id = evaluation.evaluatorId;
      if (id === null) continue;

      const entree = charges.get(id) ?? {
        charge: {
          evaluateurId: id,
          aRendre: 0,
          dejaEnvoyees: [],
          seuilsCouverts: [],
          dernierRappelLe: null,
          derniereRelanceLe: null,
        },
        enRetard: 0,
      };

      entree.charge.aRendre += 1;
      const statut = STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE';
      if (evaluationEnRetard(statut, clotureLe, aujourdhui)) entree.enRetard += 1;
      charges.set(id, entree);
    }

    for (const rappel of rappels) {
      const entree = charges.get(rappel.evaluatorId);
      // Un évaluateur qui a tout rendu n'a plus de charge : sa trace ne sert
      // plus à rien ici, et `CA-5` est tenu d'entrée.
      if (!entree) continue;

      const nature = NATURE_DEPUIS_BASE[rappel.kind] ?? 'MANUELLE';
      const jourDuRappel = jour(rappel.remindedOn);

      entree.charge = {
        ...entree.charge,
        dejaEnvoyees: [...entree.charge.dejaEnvoyees, nature],
        seuilsCouverts:
          rappel.threshold === null
            ? entree.charge.seuilsCouverts
            : [...entree.charge.seuilsCouverts, rappel.threshold],
        // Les rappels arrivent triés par jour : le dernier lu est le plus
        // récent, et aucun tri ne se refait ici.
        dernierRappelLe: jourDuRappel,
        derniereRelanceLe:
          nature === 'ECHEANCE_DEPASSEE' ? jourDuRappel : entree.charge.derniereRelanceLe,
      };
    }

    return charges;
  }

  /** Écrit la réservation, ou dit qu'elle existait déjà (`CA-4`). */
  private async reserver(
    campaignId: string,
    evaluateurId: string,
    du: RappelDu,
    etat: { aujourdhui: string; aRendre: number; enRetard: number },
  ): Promise<boolean> {
    try {
      await this.prisma.db.evaluationReminder.create({
        data: {
          tenantId: requireTenantId(),
          campaignId,
          evaluatorId: evaluateurId,
          remindedOn: versDate(etat.aujourdhui),
          kind: NATURE_EN_BASE[du.nature],
          threshold: du.seuil,
          // Aucun acteur : personne ne l'a décidé le jour dit (`HRP-038`).
          sentByUserId: null,
          pending: etat.aRendre,
          overdue: etat.enRetard,
        },
        select: { id: true },
      });
      return true;
    } catch (erreur) {
      if (estDoublon(erreur)) return false;
      throw erreur;
    }
  }

  /**
   * L'envoi, **hors transaction** (`HRP-060`) : une panne du courrier ne
   * doit pas défaire la réservation, faute de quoi le rappel repartirait
   * demain comme si rien n'était parti.
   *
   * Les variables sont **exactement celles que le type déclare**
   * (`HRP-028`) : un compte et une date, jamais un évalué ni une note
   * (`CA-7`). Le courriel, lui, n'en porte aucune — le gabarit unique de
   * `HRP-066` n'a que trois textes fixes et un lien.
   */
  private async notifier(
    campagne: { id: string; name: string; closesOn: Date },
    evaluateurId: string,
    destinataire: string,
    du: RappelDu,
    aRendre: number,
    aujourdhui: string,
  ): Promise<void> {
    await this.notifications.envoyer({
      type: NOTIFICATION_PAR_NATURE[du.nature],
      destinataires: [destinataire],
      resourceId: campagne.id,
      variables:
        du.nature === 'ECHEANCE_DEPASSEE'
          ? { campagne: campagne.name, nombre: String(aRendre) }
          : {
              campagne: campagne.name,
              nombre: String(aRendre),
              echeance: jour(campagne.closesOn),
            },
    });

    // `CA-3` — passé l'échéance, les RH sont en copie. La table décide, pas
    // une condition sur la nature (`HRP-066`).
    if (!RAPPEL_VERS_RH[du.nature]) return;

    const rh = await comptesQuiSupervisent(this.prisma);
    if (rh.length === 0) {
      logger.warn('Retard d’évaluation sans destinataire RH', {
        campagneId: campagne.id,
        jour: aujourdhui,
      });
      return;
    }

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.PERFORMANCE_RAPPEL_RETARD_RH,
      destinataires: rh,
      resourceId: campagne.id,
      variables: {
        campagne: campagne.name,
        evaluateur: await this.nomDe(evaluateurId),
        nombre: String(aRendre),
      },
    });
  }

  /**
   * Le compte de l'évaluateur. Lu **hors portée** : il peut être rattaché
   * ailleurs que le périmètre évalué, et c'est précisément le cas que le
   * rappel doit couvrir (`HRP-092`, même lecture).
   */
  private async compteDe(employeId: string): Promise<string | null> {
    const ligne = await runWithoutAuthzScope(async () => {
      const trouve = await this.prisma.db.employee.findFirst({
        where: { id: employeId },
        select: { userId: true },
      });
      return trouve;
    });
    return ligne?.userId ?? null;
  }

  private async nomDe(employeId: string): Promise<string> {
    const ligne = await runWithoutAuthzScope(async () => {
      const trouve = await this.prisma.db.employee.findFirst({
        where: { id: employeId },
        select: { firstName: true, lastName: true },
      });
      return trouve;
    });
    return ligne ? `${ligne.firstName} ${ligne.lastName}` : '';
  }
}

// ---------------------------------------------------------------------------
// Outillage
// ---------------------------------------------------------------------------

function estDoublon(erreur: unknown): boolean {
  return (erreur as { code?: string } | undefined)?.code === 'P2002';
}

function versDate(jourCivil: string): Date {
  return new Date(`${jourCivil}T00:00:00.000Z`);
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

function jourCourant(): string {
  return new Date().toISOString().slice(0, 10);
}
