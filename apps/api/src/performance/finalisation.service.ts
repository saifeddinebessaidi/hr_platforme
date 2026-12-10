import { Injectable } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  REFUS_CALIBRATION,
  REFUS_EVALUATION,
  marquageCloture,
  verdictFinalisation,
  type EvaluationArretee,
  type RapportCloture,
} from '@hrp/shared';
import {
  AUDIT_ACTIONS,
  AUDIT_RESOURCES,
  type EntreeAudit,
  type Valeurs,
} from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { retenuesAvantFinalisation } from './retenue';
import { ScoreService } from './score.service';
import { STATUT_EVALUATION } from './statuts';

type ClientTransaction = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];

/**
 * Finalisation et verrouillage d'une évaluation (HRP-086, `RG-EVA-06`,
 * `RG-EVA-08`, `EXI-PER-06`, `CA-EVA-04`).
 *
 * Six décisions portent ce service.
 *
 * **Finaliser n'est pas soumettre.** La soumission est l'acte du manager —
 * il rend sa copie ; la finalisation est celui des RH, ou la conséquence
 * d'une clôture. C'est elle qui fait d'un document de travail un **acte de
 * gestion** : le score devient la base d'une recommandation de prime
 * (`HRP-120`) et d'un rapport, et l'évalué peut le lire (`RG-EVA-08`). Les
 * confondre aurait laissé le rédacteur arrêter la pièce qui juge quelqu'un.
 *
 * **Un seul chemin d'écriture pour les deux portes** (`HRP-062`, même
 * engagement) : l'acte des RH et la clôture de campagne passent tous deux
 * par `finaliserDans`. Deux méthodes auraient fini par ne plus figer le même
 * score ni auditer de la même façon — et c'est précisément la trace que
 * `CA-EVA-04` vient relire.
 *
 * **Le verrou est posé deux fois**, service et base (`HRP-035`, `HRP-063`,
 * `HRP-075`). Le service refuse en **409** et dit pourquoi ; un déclencheur
 * refuse toute écriture sur une évaluation arrêtée, parce que le ticket dit
 * « sans exception de rôle » et qu'une exception de rôle est exactement ce
 * qu'une couche applicative finit par se ménager. Le seul changement que la
 * base laisse passer est **le statut** : c'est la porte de la réouverture
 * (`HRP-087`), la seule que `RG-EVA-06` laisse ouverte.
 *
 * **L'ordre d'écriture n'est pas indifférent** : le score se fige **avant**
 * que le statut passe à finalisée. Dans l'autre sens, le déclencheur aurait
 * refusé l'écriture du score sur une évaluation déjà verrouillée — le verrou
 * aurait fonctionné contre le geste qui le pose.
 *
 * **La concurrence se tranche par le statut** (`HRP-062`, `HRP-082`, même
 * technique) : `updateMany` conditionné à `SUBMITTED`, atomique en base. Deux
 * responsables qui finalisent au même instant ne peuvent pas passer tous les
 * deux, et le second lit « c'est déjà fait » plutôt que de poser un second
 * horodatage.
 *
 * **Non réalisée n'est pas finalisée** (`CA-6`). Les deux gestes ont leur
 * verbe au journal : compter comme faites des évaluations que personne n'a
 * rendues fausserait le seul chiffre que les RH regardent après une
 * campagne.
 */
@Injectable()
export class FinalisationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scores: ScoreService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  // -------------------------------------------------------------------------
  // L'acte des RH — CA-1, CA-3, CA-4
  // -------------------------------------------------------------------------

  /**
   * Finalise une évaluation soumise (`CA-1`, `CA-3`).
   *
   * **Aucun filtre par évaluateur** : les RH ne sont pas dans la relation que
   * `HRP-081` pose pour la saisie, et la portée n'a rien à dire ici —
   * `Evaluation` n'entre pas dans `SCOPED_MODELS`. Ce qui tient l'accès est
   * la permission `performance.evaluation.finaliser`, qu'aucun manager ne
   * détient.
   */
  async finaliser(id: string): Promise<EvaluationArretee> {
    const evaluation = await this.charger(id);
    const statut = STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE';
    const verdict = verdictFinalisation(statut);

    // **Deux refus et non un** (`HRP-085`, même forme) : « déjà arrêtée » se
    // corrige par une réouverture, « non soumise » en attendant le manager.
    if (verdict === 'DEJA_ARRETEE') {
      throw ApiException.conflict(`evaluation ${id} is already closed`, [
        { field: 'statut', rule: REFUS_EVALUATION.EVALUATION_DEJA_ARRETEE, params: { statut } },
      ]);
    }
    if (verdict !== 'FINALISABLE') {
      throw ApiException.conflict(`evaluation ${id} has not been submitted`, [
        { field: 'statut', rule: REFUS_EVALUATION.EVALUATION_NON_SOUMISE, params: { statut } },
      ]);
    }

    const arretee = await this.prisma.db.$transaction(async (tx) => {
      // `HRP-135` — **dans** la transaction : une validation N+2 ou une
      // session de calibration ne doit pas être contournée par une
      // finalisation lancée entre deux lectures. 409 et non 403 : c'est la
      // situation qui s'oppose, et elle se dénoue en attendant.
      const motif = (await retenuesAvantFinalisation(tx, [evaluation.id])).get(evaluation.id);
      if (motif) {
        throw ApiException.conflict(`evaluation ${id} is held before finalisation`, [
          {
            field: 'statut',
            rule:
              motif === 'VALIDATION_ATTENDUE'
                ? REFUS_CALIBRATION.VALIDATION_ATTENDUE
                : REFUS_CALIBRATION.EN_CALIBRATION,
          },
        ]);
      }
      return this.finaliserDans(tx, evaluation);
    });

    await this.notifier(evaluation);
    return arretee;
  }

  // -------------------------------------------------------------------------
  // La clôture de campagne — CA-5, CA-6
  // -------------------------------------------------------------------------

  /**
   * Range les évaluations d'une campagne qu'on clôture (`CA-5`, `CA-6`).
   *
   * **Dans la transaction de la clôture** : une campagne marquée close dont
   * les évaluations seraient restées en l'état décrirait un fait qui n'a pas
   * eu lieu (`HRP-026`). Le tri lui-même est une fonction pure
   * (`marquageCloture`), éprouvée sans base.
   *
   * Les notifications partent **après**, par `notifierCloture` : une panne
   * du service de messagerie ne doit pas faire perdre la clôture
   * (`HRP-060`, même arbitrage).
   */
  async cloturerDans(
    tx: ClientTransaction,
    campagneId: string,
    politique: { finalisationAutomatique: boolean },
  ): Promise<{ rapport: RapportCloture; aNotifier: readonly EvaluationChargee[] }> {
    const evaluations = (await tx.evaluation.findMany({
      where: { campaignId: campagneId },
      select: SELECTION,
    })) as EvaluationChargee[];

    const candidates = evaluations.filter(
      (evaluation) =>
        marquageCloture(STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE', politique) ===
        'FINALISER',
    );
    // `HRP-135` — la clôture ne contourne ni la validation N+2 ni une
    // session de calibration ouverte : ces copies restent soumises, et le
    // rapport les compte plutôt que de les taire.
    const retenues = await retenuesAvantFinalisation(
      tx,
      candidates.map((evaluation) => evaluation.id),
    );
    const aFinaliser = candidates.filter((evaluation) => !retenues.has(evaluation.id));
    const aMarquer = evaluations.filter(
      (evaluation) =>
        marquageCloture(STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE', politique) ===
        'MARQUER_NON_REALISEE',
    );

    for (const evaluation of aFinaliser) {
      await this.finaliserDans(tx, evaluation);
    }

    if (aMarquer.length > 0) {
      // **Un seul `UPDATE`** : mille évaluations jamais rendues ne valent pas
      // mille allers-retours, et aucune d'elles ne porte de score à figer.
      await tx.evaluation.updateMany({
        where: { id: { in: aMarquer.map((evaluation) => evaluation.id) } },
        data: { status: 'NOT_COMPLETED' },
      });

      // Une trace **par dossier** : c'est là qu'on viendra chercher « son
      // évaluation de 2027 a-t-elle été faite ? », et une entrée unique
      // portant mille identifiants ne se retrouverait sur le dossier de
      // personne.
      await this.audit.consignerPlusieurs(
        aMarquer.map((evaluation) => ({
          resourceType: AUDIT_RESOURCES.EVALUATION,
          resourceId: evaluation.id,
          action: AUDIT_ACTIONS.MARQUER_NON_REALISEE,
          before: { statut: STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE' } as Valeurs,
          after: { statut: 'NON_REALISEE', campagneId } as unknown as Valeurs,
        })) satisfies EntreeAudit[],
        tx as never,
      );
    }

    return {
      rapport: {
        finalisees: aFinaliser.length,
        nonRealisees: aMarquer.length,
        notifies: politique.finalisationAutomatique ? destinataires(aFinaliser).length : 0,
        retenues: retenues.size,
      },
      aNotifier: aFinaliser,
    };
  }

  /** `CA-4` — prévenir les évalués, **hors** de la transaction de clôture. */
  async notifierCloture(evaluations: readonly EvaluationChargee[]): Promise<void> {
    for (const evaluation of evaluations) {
      await this.notifier(evaluation);
    }
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * L'écriture, une seule fois pour les deux portes (`CA-1`).
   *
   * Le score est figé **avant** le statut : l'inverse se heurterait au
   * déclencheur qui verrouille une évaluation arrêtée. Il n'est recalculé
   * que s'il manque — la soumission l'a déjà figé (`HRP-082`), et le
   * recalculer ici aurait daté d'une clôture un calcul fait en janvier.
   */
  private async finaliserDans(
    tx: ClientTransaction,
    evaluation: EvaluationChargee,
  ): Promise<EvaluationArretee> {
    const score =
      evaluation.scoreHundredths ??
      (await this.scores.enregistrerDans(tx, evaluation.id)).scoreCentiemes;

    const finaliseeLe = new Date();
    const ecrites = await tx.evaluation.updateMany({
      // `CA-1` — conditionné au statut de départ : deux finalisations
      // simultanées ne peuvent pas passer toutes les deux (`HRP-062`).
      where: { id: evaluation.id, status: 'SUBMITTED' },
      data: { status: 'FINALIZED', finalizedAt: finaliseeLe },
    });

    if (ecrites.count === 0) {
      throw ApiException.conflict(`evaluation ${evaluation.id} is already closed`, [
        { field: 'statut', rule: REFUS_EVALUATION.EVALUATION_DEJA_ARRETEE },
      ]);
    }

    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.EVALUATION,
        resourceId: evaluation.id,
        action: AUDIT_ACTIONS.FINALISER,
        before: { statut: 'SOUMISE' } as unknown as Valeurs,
        // Le score **figé** voyage avec la trace : « sur quel chiffre a-t-on
        // arrêté cette évaluation ? » est la première question d'une
        // contestation, et la chercher dans une seconde entrée obligerait à
        // recoller deux lignes.
        after: {
          statut: 'FINALISEE',
          scoreCentiemes: score,
          campagneId: evaluation.campaignId,
          finaliseeLe: finaliseeLe.toISOString(),
        } as unknown as Valeurs,
      },
      tx as never,
    );

    return {
      id: evaluation.id,
      statut: 'FINALISEE',
      finaliseeLe: finaliseeLe.toISOString(),
      scoreCentiemes: score,
    };
  }

  /**
   * `CA-4`, `RG-EVA-08` — « si la politique de campagne l'autorise ».
   *
   * La condition est lue sur la **campagne** et non sur l'entreprise, et un
   * évalué sans compte n'est pas une erreur : un dossier existe souvent
   * avant l'invitation (`HRP-038`).
   */
  private async notifier(evaluation: EvaluationChargee): Promise<void> {
    if (!evaluation.campaign.resultsVisibleToEmployee) return;
    const destinataire = evaluation.employee.userId;
    if (!destinataire) return;

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_DISPONIBLE,
      destinataires: [destinataire],
      resourceId: evaluation.id,
      variables: { campagne: evaluation.campaign.name },
    });
  }

  private async charger(id: string): Promise<EvaluationChargee> {
    const evaluation = await this.prisma.db.evaluation.findFirst({
      where: { id },
      select: SELECTION,
    });
    // Pas de 403 ici : qui n'a pas la permission n'a pas atteint ce service
    // (`HRP-017`), et une évaluation d'une autre entreprise est **404**
    // (`HRP-011`).
    if (!evaluation) throw ApiException.notFound('evaluation');
    return evaluation as EvaluationChargee;
  }
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

const SELECTION = {
  id: true,
  status: true,
  campaignId: true,
  scoreHundredths: true,
  employee: { select: { userId: true } },
  campaign: { select: { name: true, resultsVisibleToEmployee: true } },
} as const;

export interface EvaluationChargee {
  id: string;
  status: string;
  campaignId: string;
  scoreHundredths: number | null;
  employee: { userId: string | null };
  campaign: { name: string; resultsVisibleToEmployee: boolean };
}

function destinataires(evaluations: readonly EvaluationChargee[]): readonly string[] {
  return evaluations
    .filter((evaluation) => evaluation.campaign.resultsVisibleToEmployee)
    .map((evaluation) => evaluation.employee.userId)
    .filter((userId): userId is string => userId !== null);
}
