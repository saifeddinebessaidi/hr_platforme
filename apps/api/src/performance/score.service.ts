import { Injectable } from '@nestjs/common';
import {
  calculerScore,
  pourcentageDepuisScore,
  noteCentiemesDepuisDemiPoints,
  type CritereNote,
  type EchelleLue,
  type ScoreEvaluation,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';
import { ouEvaluationLisible } from './acces';
import { AccesEvaluationService } from './acces-evaluation.service';

/** Ce que `$transaction` expose, tel que les autres services du module le nomment. */
type ClientTransaction = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];

/**
 * Score pondéré d'une évaluation (HRP-083, `RG-EVA-04`, `EXI-PER-04`).
 *
 * Le calcul lui-même est **hors de ce fichier** : c'est une fonction pure
 * partagée (`calculerScore`), éprouvée sur un tableau de cas sans base. Ce
 * service ne fait que trois choses, et chacune est une décision.
 *
 * **Il lit la grille figée sur l'évaluation, jamais la grille courante.**
 * `evaluation.template_id` désigne la **version** utilisée au lancement
 * (`HRP-078`), et une version en service ne se modifie plus (`HRP-080`) :
 * `CA-3` — « recalculer une évaluation d'il y a un an donne exactement la
 * même valeur » — n'est donc pas une précaution à prendre, c'est une
 * conséquence. Relire le modèle par sa lignée, ou par la campagne, l'aurait
 * reperdue.
 *
 * **Le calcul à la lecture n'écrit rien.** Un `GET` qui enregistrerait
 * figerait un score provisoire au premier coup d'œil, et daterait le calcul
 * d'une consultation. L'écriture est un geste séparé (`enregistrerDans`),
 * que la soumission (`HRP-082`) et la réouverture (`HRP-086`) appellent dans
 * **leur** transaction — hors d'elle, une soumission annulée laisserait un
 * score derrière elle (`HRP-026`).
 *
 * **Le détail est figé en même temps que le chiffre.** Enregistrer le seul
 * score aurait obligé, des années plus tard, à reconstituer les entrées pour
 * expliquer un résultat — c'est-à-dire à refaire le calcul pour savoir
 * pourquoi il vaut ce qu'il vaut, ce que `HRP-058` refusait déjà pour les
 * soldes de congés.
 */
@Injectable()
export class ScoreService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly acces: AccesEvaluationService,
  ) {}

  /**
   * Le score **recalculé**, sans rien écrire (`CA-2`, `CA-3`).
   *
   * La relation est **dans le `where`** (`HRP-081`) : l'évaluation d'autrui
   * n'est pas lue puis refusée, elle n'est pas lue — **404**. Depuis
   * `HRP-088` c'est la condition partagée (`acces.ts`), le successeur lisant
   * la fiche d'une copie rendue, score compris : un score fermé là où la
   * fiche est ouverte aurait montré une évaluation sans son chiffre, qui est
   * ce qu'on vient lire avant de l'annoter.
   */
  async lire(evaluateurId: string, evaluationId: string): Promise<ScoreEvaluation> {
    return this.calculer(this.prisma.db, evaluationId, { evaluateurId });
  }

  /**
   * Le même score, **sans filtre de relation** (`HRP-089`, `PERF-REV-002`).
   *
   * Les RH ne sont dans la relation d'aucune évaluation (`HRP-081`), et les y
   * faire entrer aurait créé une seconde définition de « qui évalue »
   * (`RG-EVA-01`). Ce qui tient l'accès est la permission que la route
   * déclare — `performance.evaluation.superviser` —, et elle seule ;
   * l'isolation par entreprise, elle, n'est jamais levée, si bien qu'une
   * évaluation d'ailleurs reste **404** (`HRP-011`).
   *
   * **Le même calcul, pas un second** : c'est `calculer` qui s'exécute, avec
   * le filtre en moins. Un chemin de lecture propre aux RH aurait fini par ne
   * plus rendre le chiffre que le manager voit, et c'est exactement celui
   * qu'on vient relire avant de l'arrêter.
   */
  async lireEnSupervision(evaluationId: string): Promise<ScoreEvaluation> {
    return this.calculer(this.prisma.db, evaluationId, {});
  }

  /**
   * Calcule et **fige** le score, dans la transaction de l'appelant.
   *
   * Appelé par la soumission (`HRP-082`) et par la réouverture (`HRP-086`) ;
   * aucun endpoint ne l'expose, un score n'étant pas un geste mais la
   * conséquence d'un autre — `HRP-058` avait tranché pareillement pour les
   * mouvements de solde.
   */
  async enregistrerDans(tx: ClientTransaction, evaluationId: string): Promise<ScoreEvaluation> {
    const score = await this.calculer(tx as never, evaluationId, {});
    const calculeLe = new Date();

    await tx.evaluation.update({
      where: { id: evaluationId },
      data: {
        scoreHundredths: score.scoreCentiemes,
        scoreDetail: score as unknown as object,
        scoreComputedAt: calculeLe,
      },
    });

    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.EVALUATION,
        resourceId: evaluationId,
        action: AUDIT_ACTIONS.SCORE_CALCULE,
        // `before` nul : un score n'est pas une valeur qu'on remplace, c'est
        // un calcul qu'on pose. L'avant se lit dans l'entrée précédente.
        before: null,
        after: score as unknown as Valeurs,
      },
      tx as never,
    );

    return { ...score, calculeLe: calculeLe.toISOString() };
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private async calculer(
    client: PrismaService['db'],
    evaluationId: string,
    filtre: { evaluateurId?: string },
  ): Promise<ScoreEvaluation> {
    const evaluation = await client.evaluation.findFirst({
      where: {
        id: evaluationId,
        ...(filtre.evaluateurId === undefined ? {} : ouEvaluationLisible(filtre.evaluateurId)),
      },
      select: {
        id: true,
        scoreComputedAt: true,
        // `HRP-135` — le score retenu et les ajustements, pour le cycle en cours.
        scoreHundredths: true,
        submittedAt: true,
        ajustementsCalibration: {
          orderBy: { createdAt: 'desc' },
          select: { submittedAt: true, createdAt: true },
        },
        template: {
          select: {
            id: true,
            name: true,
            version: true,
            scaleMin: true,
            scaleMax: true,
            scaleStep: true,
            criteria: {
              select: {
                id: true,
                label: true,
                weight: true,
                required: true,
                position: true,
              },
              orderBy: { position: 'asc' },
            },
          },
        },
        answers: { select: { criterionId: true, ratingHalfPoints: true, notApplicable: true } },
      },
    });
    // `HRP-085` — même refus qu'à la fiche, et par le même service : le
    // score est l'aperçu en direct de la saisie, il se ferme avec elle.
    if (!evaluation) {
      if (filtre.evaluateurId === undefined) throw ApiException.notFound('evaluation');
      throw await this.acces.refus(filtre.evaluateurId, evaluationId);
    }

    const notes = new Map(evaluation.answers.map((reponse) => [reponse.criterionId, reponse]));

    /*
     * **La grille mène, pas les réponses.** On parcourt les critères de la
     * version figée : un critère sans note devient un manquant (`CA-6`), et
     * une note orpheline — critère retiré d'une version ultérieure — n'entre
     * pas dans la somme. L'inverse aurait fait dépendre le score de ce qui a
     * été saisi plutôt que de ce qui était demandé.
     */
    const criteres: CritereNote[] = evaluation.template.criteria.map((critere) => {
      const reponse = notes.get(critere.id);
      const demiPoints = reponse?.ratingHalfPoints ?? null;
      return {
        critereId: critere.id,
        libelle: critere.label,
        ponderationCentiemes: critere.weight,
        obligatoire: critere.required,
        // `HRP-084` — écarté, le critère sort du dénominateur ; ce n'est pas
        // une note manquante, et le moteur les distingue.
        nonApplicable: reponse?.notApplicable ?? false,
        noteCentiemes: demiPoints === null ? null : noteCentiemesDepuisDemiPoints(demiPoints),
      };
    });

    const echelle: EchelleLue = {
      minimum: evaluation.template.scaleMin,
      maximum: evaluation.template.scaleMax,
      pas: evaluation.template.scaleStep === 'HALF' ? 'DEMI_POINT' : 'ENTIER',
    };

    const calcule = calculerScore(echelle, criteres);

    // `HRP-135`, `CA-5` — un ajustement ne vaut que pour **son** cycle :
    // renvoyée puis resoumise, la copie retrouve le score de sa grille.
    const cycle = evaluation.submittedAt?.getTime() ?? null;
    const ajustement =
      cycle === null || evaluation.scoreHundredths === null
        ? undefined
        : evaluation.ajustementsCalibration.find((a) => a.submittedAt.getTime() === cycle);
    const retenu =
      ajustement === undefined || evaluation.scoreHundredths === null
        ? null
        : {
            scoreCentiemes: evaluation.scoreHundredths,
            pourcentageDixiemes: pourcentageDepuisScore(
              evaluation.scoreHundredths,
              echelle.maximum,
            ),
          };

    return {
      ...calcule,
      ...(retenu ?? {}),
      calibration:
        ajustement === undefined
          ? null
          : {
              calculeCentiemes: calcule.scoreCentiemes,
              ajusteLe: ajustement.createdAt.toISOString(),
            },
      evaluationId: evaluation.id,
      modele: {
        id: evaluation.template.id,
        nom: evaluation.template.name,
        version: evaluation.template.version,
      },
      calculeLe: evaluation.scoreComputedAt ? evaluation.scoreComputedAt.toISOString() : null,
    };
  }
}
