import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  PERMISSIONS,
  commentaireEvalueSchema,
  idModeleSchema,
  priseDeConnaissanceSchema,
  type CommentaireEvalueInput,
  type MesEvaluations,
  type MonEvaluation,
} from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { MonEvaluationService } from '../performance/mon-evaluation.service';
import { EmployeCourant } from './employe-courant.guard';

/**
 * Mon évaluation — écran `PERF-ME-001` (HRP-090, `RG-EVA-08`, `EXI-PER-07`).
 *
 * **Sous `/moi/` et nulle part ailleurs.** La garde de `HRP-068` refuse tout
 * identifiant d'employé sur ces routes : « l'évaluation de quelqu'un
 * d'autre » n'est pas une question que ces endpoints savent poser, et
 * l'identifiant qui voyage ici est celui de l'**évaluation**, que le `where`
 * recoupe avec le dossier de la session.
 *
 * **`performance.evaluation.consulter`, que le rôle Employé implicite
 * accorde à tout le monde** : cet écran est celui de l'évalué, pas d'une
 * population particulière. La permission qui ouvre la copie d'autrui est
 * `superviser` (`HRP-089`), celle des évaluateurs est `saisir`
 * (`HRP-081`) — trois populations, trois droits.
 *
 * **Le paramètre s'appelle `evaluationId`, jamais `id`.** Le filet de
 * `HRP-068` refuse un `:id` nu sous `/moi/`, et il a raison : non nommé, un
 * identifiant y désigne forcément la personne, et c'est précisément ce que
 * `RG-SEC-02` interdit. Nommer ce qu'il désigne lève l'ambiguïté sans rien
 * relâcher — le `where` du service le recoupe de toute façon avec le
 * dossier de la session, et l'évaluation d'autrui répond **404**.
 *
 * **Aucun `GET /moi/evaluations/:id`** (écart assumé avec la spécification,
 * qui n'en demandait pas non plus) : la liste porte déjà chaque évaluation
 * dans sa forme ouverte ou fermée, et un endpoint de détail aurait été un
 * second endroit où appliquer `RG-EVA-08` — c'est-à-dire un second endroit
 * où se tromper (`HRP-070`, même arbitrage).
 */
@Controller('moi/evaluations')
export class MesEvaluationsController {
  constructor(private readonly evaluations: MonEvaluationService) {}

  @Get()
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_CONSULTER)
  async lister(@EmployeCourant() employeId: string): Promise<MesEvaluations> {
    return this.evaluations.mesEvaluations(employeId);
  }

  /**
   * `CA-5` — « J'ai pris connaissance de cette évaluation ».
   *
   * Le corps est **vide et le schéma le refuse autrement** : pas de case
   * « j'accepte », pas de champ à remplir. Le geste est l'accusé de lecture
   * lui-même, et lui adjoindre une donnée aurait ouvert la porte à en faire
   * un consentement (`RG-EVA-08`).
   */
  @Post(':evaluationId/prise-de-connaissance')
  @HttpCode(201)
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_CONSULTER)
  async prendreConnaissance(
    @EmployeCourant() employeId: string,
    @Param('evaluationId', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(priseDeConnaissanceSchema)) _corps: Record<string, never>,
  ): Promise<MonEvaluation> {
    return this.evaluations.prendreConnaissance(employeId, id);
  }

  /** `CA-6` — un commentaire, ou un désaccord. */
  @Post(':evaluationId/commentaire')
  @HttpCode(201)
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_CONSULTER)
  async commenter(
    @EmployeCourant() employeId: string,
    @Param('evaluationId', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(commentaireEvalueSchema)) corps: CommentaireEvalueInput,
  ): Promise<MonEvaluation> {
    return this.evaluations.commenter(employeId, id, corps);
  }
}
