import { Injectable } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  REFUS_MON_EVALUATION,
  motifFermeture,
  priseDeConnaissanceAJour,
  type CommentaireEvalue,
  type CommentaireEvalueInput,
  type CritereSaisie,
  type EchelleLue,
  type MesEvaluations,
  type MonEvaluation,
  type StatutEvaluation,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { comptesQuiSupervisent } from './population-rh';
import { ScoreService } from './score.service';
import { STATUT_EVALUATION } from './statuts';

/**
 * Mon évaluation, vue de l'évalué (HRP-090, `PERF-ME-001`, `RG-EVA-08`).
 *
 * Six décisions portent ce service.
 *
 * **Le filtre de visibilité est au serveur, et il choisit une forme.**
 * `motifFermeture` est appelée **avant** toute projection : une évaluation
 * close n'est pas une évaluation dont on a vidé les champs, c'est un
 * `MonEvaluationFermee`, qui n'a aucun champ où une note pourrait entrer.
 * `TST-019` cesse d'être une consigne de relecture (`HRP-072`, `HRP-066`,
 * même technique).
 *
 * **La relation décide, et elle est dans le `where`** (`HRP-081`,
 * `HRP-045`). L'évalué est résolu depuis la session (`HRP-068`) et le
 * `where` porte `employeeId` : l'évaluation d'autrui n'est pas lue puis
 * refusée, elle n'est **pas lue** — 404. Celle de l'intéressé, en revanche,
 * répond **403** quand elle n'est pas consultable : il sait que sa campagne
 * existe, la liste le lui a dit, et un 404 serait un mensonge envers qui en
 * connaît déjà la moitié (`HRP-085`, même partage). `Evaluation` reste hors
 * de `SCOPED_MODELS` — c'est la relation qui tient, pas la portée.
 *
 * **La prise de connaissance s'écrit dans la transaction qui l'audite**
 * (`HRP-026`), et **l'idempotence vient de la base** : l'index unique
 * `(entreprise, évaluation, cycle)` tranche deux clics simultanés, là où un
 * contrôle d'état aurait laissé passer les deux. Le conflit est **lu sur la
 * base**, pas deviné.
 *
 * **Les notifications partent après le commit** (`HRP-060`, `HRP-086`) :
 * une panne du service de courriel ne doit pas faire perdre un accusé de
 * lecture — c'est la pièce, pas l'avis, qui compte.
 *
 * **« Les RH » est une population, pas une personne** (`HRP-063`) : les
 * destinataires sont « qui détient `performance.evaluation.superviser` à
 * l'échelle de l'entreprise », rôles personnalisés compris (`HRP-098`), et
 * jamais un responsable désigné au hasard parmi quatre.
 *
 * **Le commentaire ne rouvre rien.** Il s'ajoute à une évaluation
 * finalisée, qui reste finalisée : le verrou de `HRP-086` porte sur la
 * copie — les notes et la synthèse —, pas sur les pièces qu'on y joint, et
 * la réponse du sujet n'est pas une modification de l'évaluation.
 */
@Injectable()
export class MonEvaluationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scores: ScoreService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * `CA-2`, `CA-3`, `CA-8` — mes évaluations, la plus récente en tête.
   *
   * Une seule requête : la liste **est** l'historique, et séparer « la
   * courante » des « précédentes » aurait placé une frontière qui se déplace
   * à chaque campagne.
   */
  async mesEvaluations(employeId: string): Promise<MesEvaluations> {
    const lignes = await this.prisma.db.evaluation.findMany({
      where: { employeeId: employeId },
      select: SELECTION,
      orderBy: [{ campaign: { periodEnd: 'desc' } }, { id: 'desc' }],
    });

    const evaluations = await Promise.all(
      lignes.map(async (ligne) => this.projeter(ligne as EvaluationLue)),
    );

    return { evaluations };
  }

  /**
   * `CA-5` — la prise de connaissance.
   *
   * Aucun corps, aucune donnée : le geste **est** l'accusé de lecture, et
   * lui adjoindre un champ aurait ouvert la porte à en faire un
   * consentement un jour (`RG-EVA-08`).
   */
  async prendreConnaissance(employeId: string, evaluationId: string): Promise<MonEvaluation> {
    const evaluation = await this.charger(employeId, evaluationId);
    const cycle = this.exigerOuverte(evaluation);

    await this.prisma.db.$transaction(async (tx) => {
      const ecrites = await tx.evaluationAcknowledgement.createMany({
        data: [
          { tenantId: evaluation.tenantId, evaluationId: evaluation.id, finalizedForAt: cycle },
        ],
        // L'index unique porte le cycle : relancer le geste sur le **même**
        // cycle ne crée rien, et c'est la base qui le dit.
        skipDuplicates: true,
      });

      if (ecrites.count === 0) {
        throw ApiException.conflict(`evaluation ${evaluation.id} is already acknowledged`, [
          { field: 'priseDeConnaissance', rule: REFUS_MON_EVALUATION.PRISE_DE_CONNAISSANCE_FAITE },
        ]);
      }

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.EVALUATION,
          resourceId: evaluation.id,
          action: AUDIT_ACTIONS.PRISE_DE_CONNAISSANCE,
          // Rien n'a été remplacé : un fait s'est produit (`HRP-080`).
          before: null,
          after: {
            // `CA-7` — le cycle reconnu, sans quoi la trace d'une
            // évaluation refinalisée serait ambiguë.
            cycle: cycle.toISOString(),
            campagneId: evaluation.campaignId,
          } as unknown as Valeurs,
        },
        tx as never,
      );
    });

    await this.notifierPriseDeConnaissance(evaluation);

    return this.relire(employeId, evaluationId);
  }

  /** `CA-6` — un commentaire, ou un désaccord. */
  async commenter(
    employeId: string,
    evaluationId: string,
    entree: CommentaireEvalueInput,
  ): Promise<MonEvaluation> {
    const evaluation = await this.charger(employeId, evaluationId);
    const cycle = this.exigerOuverte(evaluation);

    await this.prisma.db.$transaction(async (tx) => {
      const ajoute = await tx.evaluationEmployeeComment.create({
        data: {
          tenantId: evaluation.tenantId,
          evaluationId: evaluation.id,
          finalizedForAt: cycle,
          content: entree.contenu,
        },
        select: { id: true, createdAt: true },
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.EVALUATION,
          resourceId: evaluation.id,
          action: AUDIT_ACTIONS.COMMENTER_EVALUATION,
          before: null,
          // Le **texte** entre dans la trace : c'est la pièce, et la
          // retrouver ailleurs obligerait à recoller deux registres.
          after: {
            commentaireId: ajoute.id,
            contenu: entree.contenu,
            cycle: cycle.toISOString(),
          } as unknown as Valeurs,
        },
        tx as never,
      );
    });

    return this.relire(employeId, evaluationId);
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * `CA-1` — l'évaluation doit être ouverte à son sujet, et rend son cycle.
   *
   * Rend `finalizedAt` plutôt qu'un booléen : c'est la seule valeur dont les
   * deux écritures ont besoin, et la relire ailleurs aurait créé la fenêtre
   * où le cycle change entre le contrôle et l'écriture.
   */
  private exigerOuverte(evaluation: EvaluationLue): Date {
    const statut = STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE';
    const motif = motifFermeture(statut, evaluation.campaign.resultsVisibleToEmployee);
    if (motif !== null || evaluation.finalizedAt === null) {
      throw ApiException.forbidden('evaluation is not readable by its subject', [
        { field: 'evaluation', rule: REFUS_MON_EVALUATION.NON_CONSULTABLE },
      ]);
    }
    return evaluation.finalizedAt;
  }

  private async charger(employeId: string, evaluationId: string): Promise<EvaluationLue> {
    const evaluation = await this.prisma.db.evaluation.findFirst({
      // La relation est **dans le `where`** : l'évaluation d'autrui n'est
      // pas lue, donc 404 (`HRP-081`, `HRP-085`).
      where: { id: evaluationId, employeeId: employeId },
      select: SELECTION,
    });
    if (!evaluation) throw ApiException.notFound('evaluation');
    return evaluation as EvaluationLue;
  }

  private async relire(employeId: string, evaluationId: string): Promise<MonEvaluation> {
    return this.projeter(await this.charger(employeId, evaluationId));
  }

  /**
   * Le choix de forme (`RG-EVA-08`).
   *
   * Deux projections, et celle de la fermeture ne reçoit même pas la
   * grille : une étourderie ne compile pas (`HRP-072`, même garde-fou).
   */
  private async projeter(evaluation: EvaluationLue): Promise<MonEvaluation> {
    const statut: StatutEvaluation = STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE';
    const campagne = {
      id: evaluation.campaign.id,
      nom: evaluation.campaign.name,
      periodeDebut: jour(evaluation.campaign.periodStart),
      periodeFin: jour(evaluation.campaign.periodEnd),
    };

    const motif = motifFermeture(statut, evaluation.campaign.resultsVisibleToEmployee);
    // `finalizedAt` nul sur une évaluation finalisée n'existe pas (`HRP-086`
    // le pose dans la même écriture) ; le vérifier ici évite d'avoir à
    // mentir au typage plus bas.
    if (motif !== null || evaluation.finalizedAt === null) {
      return { disponible: false, id: evaluation.id, campagne, motif: motif ?? 'NON_FINALISEE' };
    }

    const cycle = evaluation.finalizedAt;
    const score = await this.scores.lireEnSupervision(evaluation.id);

    return {
      disponible: true,
      id: evaluation.id,
      campagne,
      // `RG-EVA-09` — une forme, pas une permission (`HRP-089`).
      evaluateur: evaluation.evaluator
        ? {
            id: evaluation.evaluator.id,
            nom: `${evaluation.evaluator.firstName} ${evaluation.evaluator.lastName}`,
          }
        : null,
      echelle: echelleDe(evaluation.template),
      criteres: criteresDe(evaluation),
      pointsForts: evaluation.strengths,
      axesAmelioration: evaluation.improvements,
      finaliseeLe: cycle.toISOString(),
      score,
      // `CA-7` — celle du cycle courant, et d'aucun autre.
      priseDeConnaissance: priseDeConnaissanceDuCycle(evaluation, cycle),
      commentaires: commentairesDe(evaluation),
    };
  }

  /** `CA-5` — le manager **et** les RH, par deux types (`HRP-046`). */
  private async notifierPriseDeConnaissance(evaluation: EvaluationLue): Promise<void> {
    const variables = {
      evalue: `${evaluation.employee.firstName} ${evaluation.employee.lastName}`,
      campagne: evaluation.campaign.name,
    };

    const evaluateur = evaluation.evaluator?.userId ?? null;
    if (evaluateur !== null) {
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.PERFORMANCE_PRISE_DE_CONNAISSANCE,
        destinataires: [evaluateur],
        resourceId: evaluation.id,
        variables,
      });
    }

    const rh = await this.candidatsRh();
    if (rh.length > 0) {
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.PERFORMANCE_PRISE_DE_CONNAISSANCE_RH,
        destinataires: rh,
        resourceId: evaluation.id,
        variables,
      });
    }
  }

  /**
   * Les comptes qui supervisent **à l'échelle de l'entreprise**.
   *
   * Déléguée depuis `HRP-093`, qui en avait besoin pour la copie RH de ses
   * rappels : deux requêtes auraient fini par ne pas désigner la même
   * population.
   */
  private async candidatsRh(): Promise<string[]> {
    return comptesQuiSupervisent(this.prisma);
  }
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

const SELECTION = {
  id: true,
  tenantId: true,
  status: true,
  strengths: true,
  improvements: true,
  finalizedAt: true,
  employeeId: true,
  campaignId: true,
  employee: { select: { firstName: true, lastName: true } },
  evaluator: { select: { id: true, firstName: true, lastName: true, userId: true } },
  campaign: {
    select: {
      id: true,
      name: true,
      periodStart: true,
      periodEnd: true,
      resultsVisibleToEmployee: true,
    },
  },
  template: {
    select: {
      scaleMin: true,
      scaleMax: true,
      scaleStep: true,
      scaleLabels: true,
      criteria: {
        select: {
          id: true,
          label: true,
          guidance: true,
          weight: true,
          position: true,
          required: true,
          exclusionAllowed: true,
        },
        orderBy: { position: 'asc' },
      },
    },
  },
  answers: {
    select: {
      criterionId: true,
      ratingHalfPoints: true,
      comment: true,
      notApplicable: true,
      justification: true,
    },
  },
  acknowledgements: {
    select: { finalizedForAt: true, acknowledgedAt: true },
  },
  employeeComments: {
    select: { id: true, content: true, finalizedForAt: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  },
} as const;

interface EvaluationLue {
  id: string;
  tenantId: string;
  status: string;
  strengths: string | null;
  improvements: string | null;
  finalizedAt: Date | null;
  employeeId: string;
  campaignId: string;
  employee: { firstName: string; lastName: string };
  evaluator: { id: string; firstName: string; lastName: string; userId: string | null } | null;
  campaign: {
    id: string;
    name: string;
    periodStart: Date;
    periodEnd: Date;
    resultsVisibleToEmployee: boolean;
  };
  template: {
    scaleMin: number;
    scaleMax: number;
    scaleStep: string;
    scaleLabels: unknown;
    criteria: {
      id: string;
      label: string;
      guidance: string | null;
      weight: number;
      position: number;
      required: boolean;
      exclusionAllowed: boolean;
    }[];
  };
  answers: {
    criterionId: string;
    ratingHalfPoints: number | null;
    comment: string | null;
    notApplicable: boolean;
    justification: string | null;
  }[];
  acknowledgements: { finalizedForAt: Date; acknowledgedAt: Date }[];
  employeeComments: { id: string; content: string; finalizedForAt: Date; createdAt: Date }[];
}

function priseDeConnaissanceDuCycle(
  evaluation: EvaluationLue,
  cycle: Date,
): { prisLe: string } | null {
  const courante = evaluation.acknowledgements.find((ligne) =>
    priseDeConnaissanceAJour(cycle.toISOString(), ligne.finalizedForAt.toISOString()),
  );
  return courante ? { prisLe: courante.acknowledgedAt.toISOString() } : null;
}

/**
 * `CA-6` — **tous** les commentaires, cycles précédents compris.
 *
 * Les filtrer sur le cycle courant aurait effacé un désaccord à la première
 * réouverture, c'est-à-dire exactement quand il compte ; `cycle` dit lequel
 * chacun commente, et l'écran le situe.
 */
function commentairesDe(evaluation: EvaluationLue): readonly CommentaireEvalue[] {
  return evaluation.employeeComments.map((ligne) => ({
    id: ligne.id,
    contenu: ligne.content,
    cycle: ligne.finalizedForAt.toISOString(),
    ajouteLe: ligne.createdAt.toISOString(),
  }));
}

function echelleDe(modele: EvaluationLue['template']): EchelleLue {
  const libelles = modele.scaleLabels as Record<string, string> | null;
  return {
    minimum: modele.scaleMin,
    maximum: modele.scaleMax,
    pas: modele.scaleStep === 'HALF' ? 'DEMI_POINT' : 'ENTIER',
    ...(libelles && Object.keys(libelles).length > 0 ? { libelles } : {}),
  };
}

function criteresDe(evaluation: EvaluationLue): readonly CritereSaisie[] {
  const reponses = new Map(evaluation.answers.map((reponse) => [reponse.criterionId, reponse]));

  return evaluation.template.criteria.map((critere) => {
    const reponse = reponses.get(critere.id);
    return {
      id: critere.id,
      libelle: critere.label,
      consigne: critere.guidance,
      ponderation: critere.weight,
      ordre: critere.position,
      obligatoire: critere.required,
      exclusionAutorisee: critere.exclusionAllowed,
      note: reponse?.ratingHalfPoints ?? null,
      commentaire: reponse?.comment ?? null,
      nonApplicable: reponse?.notApplicable ?? false,
      justification: reponse?.justification ?? null,
    };
  });
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}
