import { Injectable } from '@nestjs/common';
import {
  actionsPourStatut,
  composerDistribution,
  pourcentageDepuisScore,
  type CommentaireEvalue,
  type CritereSaisie,
  type DetailEvaluation,
  type EchelleLue,
  type LigneNotation,
  type NoteComplementaire,
  type ScoreAnterieur,
} from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';
import { EntretienService } from './entretien.service';
import { ScoreService } from './score.service';
import { STATUT_EVALUATION } from './statuts';

/**
 * Détail d'une évaluation, vue RH (HRP-089, `PERF-REV-002`, `RG-EVA-09`).
 *
 * Cinq décisions portent ce service.
 *
 * **Aucun filtre par relation, et c'est tout l'écart avec `HRP-081`.** Les
 * RH ne sont dans la relation d'aucune évaluation — ni évaluateur figé, ni
 * manager du jour —, et les y faire entrer aurait créé une seconde
 * définition de « qui évalue » (`RG-EVA-01`). Ce qui tient l'accès est la
 * permission que la route déclare, `performance.evaluation.superviser`, et
 * elle seule. `Evaluation` reste hors de `SCOPED_MODELS` (`HRP-081`) :
 * l'isolation par entreprise, elle, n'est jamais levée, et une évaluation
 * d'ailleurs est **404** (`HRP-011`).
 *
 * **Écart assumé sur `CA-5` et `CA-6`.** `CA-5` veut que le manager voie cet
 * écran en lecture seule : il le voit, mais c'est `PERF-REV-001`, dont
 * `HRP-082` a déjà fermé la saisie à la soumission et à qui `HRP-089` ajoute
 * le nom de l'évaluateur (`RG-EVA-09`). Lui ouvrir `PERF-REV-002` lui
 * montrerait la **distribution de sa propre notation** (`CA-2`) — l'instrument
 * qui le mesure, et c'est une autre décision que celle d'un détail
 * d'affichage. En conséquence `CA-6` se lit « hors périmètre » et non « sans
 * droit » : qui n'a pas la permission reçoit **403** (`HRP-017`), et c'est une
 * autre entreprise qui fait **404**. Les deux refus ne se corrigent pas de la
 * même façon (`HRP-085`, même partage).
 *
 * **Un appel, pas quatre** (`HRP-069`) : la copie, le score, la distribution,
 * l'historique et les actions arrivent ensemble, parce qu'on les lit ensemble
 * pour décider. Quatre appels auraient permis d'afficher « Finaliser » avant
 * la distribution — c'est-à-dire de décider sans ce qui sert à décider.
 *
 * **La distribution se compte sur les copies rendues, pas sur la campagne
 * entière.** La question de `CA-2` est « comment **ce** manager note-t-il »,
 * et y mêler les évaluations d'autres évaluateurs aurait répondu à une autre
 * question, celle de `HRP-135` (calibration). Une seule requête, et le calcul
 * est une fonction pure (`composerDistribution`).
 *
 * **L'historique ne retient que des scores arrêtés** (`CA-7`). Un score
 * provisoire (`HRP-083`) changerait entre deux consultations, et le poser à
 * côté de scores publiés ferait comparer un chiffre à un brouillon ; chacun
 * voyage avec **son** échelle, deux campagnes pouvant ne pas noter sur le
 * même maximum.
 */
@Injectable()
export class DetailEvaluationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scores: ScoreService,
    private readonly entretiens: EntretienService,
  ) {}

  async lire(id: string): Promise<DetailEvaluation> {
    const evaluation = await this.charger(id);
    const statut = STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE';
    const echelle = echelleDe(evaluation.template);

    const [score, distribution, historique, entretien] = await Promise.all([
      // Le score vient du **moteur** (`HRP-083`) et n'est jamais recomposé
      // ici : un second calcul serait le premier lu et le second à décider.
      this.scores.lireEnSupervision(evaluation.id),
      this.distribution(evaluation, echelle),
      this.historique(evaluation.employeeId, evaluation.id),
      this.entretiens.lireEnSupervision(evaluation.id),
    ]);

    return {
      id: evaluation.id,
      statut,
      employe: {
        id: evaluation.employeeId,
        nom: `${evaluation.employee.firstName} ${evaluation.employee.lastName}`,
        poste: evaluation.employee.jobTitle,
        departement: evaluation.employee.department?.name ?? null,
      },
      campagne: {
        id: evaluation.campaign.id,
        nom: evaluation.campaign.name,
        periodeDebut: jour(evaluation.campaign.periodStart),
        periodeFin: jour(evaluation.campaign.periodEnd),
        clotureLe: jour(evaluation.campaign.closesOn),
      },
      // `RG-EVA-09` — jamais conditionné : il n'existe aucun chemin par
      // lequel ce détail se rende sans dire de qui est la copie.
      evaluateur: evaluation.evaluator
        ? {
            id: evaluation.evaluator.id,
            nom: `${evaluation.evaluator.firstName} ${evaluation.evaluator.lastName}`,
          }
        : null,
      echelle,
      criteres: criteresDe(evaluation),
      pointsForts: evaluation.strengths,
      axesAmelioration: evaluation.improvements,
      soumiseLe: evaluation.submittedAt ? evaluation.submittedAt.toISOString() : null,
      finaliseeLe: evaluation.finalizedAt ? evaluation.finalizedAt.toISOString() : null,
      score,
      notes: notesDe(evaluation),
      commentairesEvalue: commentairesEvalueDe(evaluation),
      entretien,
      distribution,
      historique,
      // `CA-3`, `CA-4` — fonction pure partagée avec l'écran : un bouton
      // offert est un geste que le serveur accepte (`HRP-070`).
      actions: actionsPourStatut(statut),
    };
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Comment cet évaluateur a noté sur cette campagne (`CA-2`).
   *
   * **Une requête, pas une par copie** : les commentaires sont agrégés dans
   * le même `select`, et leur longueur est calculée ici plutôt que renvoyée
   * en entier — l'écran n'a aucun besoin du texte des évaluations d'autrui,
   * et le rendre aurait fait de cet endpoint une fuite ordonnée par taille.
   *
   * Sans évaluateur (`HRP-088`, `CA-5`), il n'y a personne dont situer la
   * notation : la distribution est **vide**, et non celle de toute la
   * campagne.
   */
  private async distribution(
    evaluation: EvaluationChargee,
    echelle: EchelleLue,
  ): Promise<DetailEvaluation['distribution']> {
    if (evaluation.evaluatorId === null) {
      return composerDistribution([], echelle, evaluation.id);
    }

    const copies = await this.prisma.db.evaluation.findMany({
      where: {
        campaignId: evaluation.campaignId,
        evaluatorId: evaluation.evaluatorId,
        // Rendues seulement : un brouillon n'a pas de score figé, et le
        // compter ferait baisser une moyenne avec du travail en cours.
        status: { in: ['SUBMITTED', 'FINALIZED'] },
      },
      select: {
        id: true,
        scoreHundredths: true,
        strengths: true,
        improvements: true,
        answers: { select: { comment: true } },
      },
    });

    const lignes: LigneNotation[] = copies.map((copie) => ({
      evaluationId: copie.id,
      scoreCentiemes: copie.scoreHundredths,
      longueurCommentaires: longueurDe(copie),
    }));

    return composerDistribution(lignes, echelle, evaluation.id);
  }

  /**
   * Les scores des périodes précédentes (`CA-7`).
   *
   * **Finalisées seulement, et triées par fin de période** : c'est la période
   * évaluée qui ordonne un parcours, pas la date de clôture administrative —
   * une campagne 2026 close en retard viendrait sinon après la campagne 2027.
   */
  private async historique(
    employeId: string,
    evaluationCourante: string,
  ): Promise<readonly ScoreAnterieur[]> {
    const anterieures = await this.prisma.db.evaluation.findMany({
      where: {
        employeeId: employeId,
        id: { not: evaluationCourante },
        status: 'FINALIZED',
        scoreHundredths: { not: null },
      },
      select: {
        id: true,
        scoreHundredths: true,
        campaign: { select: { id: true, name: true, periodEnd: true } },
        template: { select: { scaleMax: true } },
      },
      orderBy: { campaign: { periodEnd: 'desc' } },
      take: HISTORIQUE_MAX,
    });

    return anterieures.map((ligne) => {
      const score = ligne.scoreHundredths as number;
      return {
        evaluationId: ligne.id,
        campagneId: ligne.campaign.id,
        campagne: ligne.campaign.name,
        periodeFin: jour(ligne.campaign.periodEnd),
        scoreCentiemes: score,
        // L'échelle de **cette** campagne-là : « 4 » sur 5 et « 4 » sur 10
        // ne disent pas la même chose (`HRP-084`, même règle sur la base).
        echelleMaximum: ligne.template.scaleMax,
        // Déduit du score **publié** et non de la somme exacte (`HRP-083`) :
        // c'est ce qui le rend vérifiable à la main.
        pourcentageDixiemes: pourcentageDepuisScore(score, ligne.template.scaleMax),
      };
    });
  }

  private async charger(id: string): Promise<EvaluationChargee> {
    const evaluation = await this.prisma.db.evaluation.findFirst({
      // Aucun filtre par relation : la permission tient l'accès, et
      // l'isolation par entreprise fait le 404 (`HRP-011`).
      where: { id },
      select: SELECTION,
    });
    if (!evaluation) throw ApiException.notFound('evaluation');
    return evaluation as EvaluationChargee;
  }
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

/**
 * Combien de périodes précédentes l'écran montre (`CA-7`).
 *
 * **Une constante** (`HRP-046`, `HRP-065`) : personne n'a demandé un réglage,
 * et cinq campagnes couvrent plus que ce qu'une conversation d'entretien
 * mobilise. Au-delà, c'est un rapport qu'on veut (`EP-09`), pas un encart.
 */
const HISTORIQUE_MAX = 5;

const SELECTION = {
  id: true,
  status: true,
  strengths: true,
  improvements: true,
  submittedAt: true,
  finalizedAt: true,
  employeeId: true,
  evaluatorId: true,
  campaignId: true,
  evaluator: { select: { id: true, firstName: true, lastName: true } },
  employee: {
    select: {
      firstName: true,
      lastName: true,
      jobTitle: true,
      department: { select: { name: true } },
    },
  },
  campaign: {
    select: { id: true, name: true, closesOn: true, periodStart: true, periodEnd: true },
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
  notes: {
    select: {
      id: true,
      content: true,
      createdAt: true,
      authorId: true,
      author: { select: { firstName: true, lastName: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
  // `HRP-090`, `CA-6` — la réponse de l'évalué, en lecture seule.
  employeeComments: {
    select: { id: true, content: true, finalizedForAt: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  },
} as const;

interface EvaluationChargee {
  id: string;
  status: string;
  strengths: string | null;
  improvements: string | null;
  submittedAt: Date | null;
  finalizedAt: Date | null;
  employeeId: string;
  evaluatorId: string | null;
  campaignId: string;
  evaluator: { id: string; firstName: string; lastName: string } | null;
  employee: {
    firstName: string;
    lastName: string;
    jobTitle: string | null;
    department: { name: string } | null;
  };
  campaign: { id: string; name: string; closesOn: Date; periodStart: Date; periodEnd: Date };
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
  notes: {
    id: string;
    content: string;
    createdAt: Date;
    authorId: string;
    author: { firstName: string; lastName: string };
  }[];
  employeeComments: { id: string; content: string; finalizedForAt: Date; createdAt: Date }[];
}

function echelleDe(modele: EvaluationChargee['template']): EchelleLue {
  const libelles = modele.scaleLabels as Record<string, string> | null;
  return {
    minimum: modele.scaleMin,
    maximum: modele.scaleMax,
    pas: modele.scaleStep === 'HALF' ? 'DEMI_POINT' : 'ENTIER',
    ...(libelles && Object.keys(libelles).length > 0 ? { libelles } : {}),
  };
}

/**
 * `CA-1` — la grille **avec** les notes et les commentaires.
 *
 * La même forme que la saisie (`CritereSaisie`, `HRP-082`) : relire ce qu'un
 * manager a écrit dans une autre disposition que celle où il l'a écrit ferait
 * chercher un commentaire sous un autre critère.
 */
function criteresDe(evaluation: EvaluationChargee): readonly CritereSaisie[] {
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

function notesDe(evaluation: EvaluationChargee): readonly NoteComplementaire[] {
  return evaluation.notes.map((note) => ({
    id: note.id,
    contenu: note.content,
    auteur: { id: note.authorId, nom: `${note.author.firstName} ${note.author.lastName}` },
    ajouteeLe: note.createdAt.toISOString(),
  }));
}

/**
 * « Longueur des commentaires » (`CA-2`), **synthèse comprise**.
 *
 * Un manager qui ne commente aucun critère mais rédige une synthèse de dix
 * lignes a commenté ; ne compter que les critères l'aurait signalé à tort.
 */
function longueurDe(copie: {
  strengths: string | null;
  improvements: string | null;
  answers: { comment: string | null }[];
}): number {
  const textes = [
    copie.strengths,
    copie.improvements,
    ...copie.answers.map((reponse) => reponse.comment),
  ];
  return textes.reduce((total, texte) => total + (texte?.trim().length ?? 0), 0);
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

/**
 * `HRP-090`, `CA-6` — les commentaires de l'évalué, tels qu'il les a écrits.
 *
 * Une **recopie et non une jointure à la lecture** : ce sont les mêmes
 * champs que `/moi/evaluations` rend, et les deux écrans doivent dire la
 * même chose du même texte.
 */
function commentairesEvalueDe(evaluation: {
  employeeComments: { id: string; content: string; finalizedForAt: Date; createdAt: Date }[];
}): readonly CommentaireEvalue[] {
  return evaluation.employeeComments.map((ligne) => ({
    id: ligne.id,
    contenu: ligne.content,
    cycle: ligne.finalizedForAt.toISOString(),
    ajouteLe: ligne.createdAt.toISOString(),
  }));
}
