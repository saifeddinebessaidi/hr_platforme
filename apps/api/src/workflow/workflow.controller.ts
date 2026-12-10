import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  creerWorkflowSchema,
  type CreerWorkflowInput,
  type DomaineWorkflow,
  type WorkflowFiche,
} from '@hrp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { WorkflowService } from './workflow.service';

/**
 * Circuits de validation — écran `CFG-WFL-001` (HRP-067, `EXI-CON-01`).
 *
 * **Deux permissions et non une**, comme la structure (`HRP-034`) :
 * `administration.workflow.consulter` ouvre l'écran,
 * `administration.workflow.configurer` autorise à enregistrer une version.
 * C'est ce qui rend la lecture seule possible sans la bricoler à l'affichage
 * — un responsable RH déroule le circuit tous les jours et doit savoir qui
 * valide quoi, sans pouvoir le redessiner.
 *
 * **Ni `PATCH` ni `DELETE`** : un circuit ne se modifie pas, il se versionne
 * (`CA-5`). L'écran n'offre que « nouvelle version », et un déclencheur
 * refuse l'`UPDATE` en base — une demande garde l'identifiant de la version
 * qu'elle a commencée, encore faut-il que cette version dise toujours la
 * même chose. Même décision qu'en `HRP-056`.
 *
 * Le contrôleur est **transverse au domaine** : `HRP-106` et `HRP-122`
 * réutiliseront la même racine avec `?domaine=POSTES` ou `PRIMES`, sans une
 * ligne de plus ici.
 */

const domaineQuerySchema = z.object({
  domaine: z.enum(['CONGES', 'POSTES', 'PRIMES']).default('CONGES'),
});

@Controller('workflows')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowService) {}

  /** Les versions d'un domaine, la plus récente en tête. */
  @Get()
  @RequierePermission(PERMISSIONS.ADMINISTRATION_WORKFLOW_CONSULTER)
  async lister(
    @Query(zodPipe(domaineQuerySchema)) query: { domaine: DomaineWorkflow },
  ): Promise<WorkflowFiche[]> {
    return this.workflows.lister(query.domaine);
  }

  /** Enregistrer, c'est **ajouter une version** (`CA-5`, `CA-7`). */
  @Post()
  @RequierePermission(PERMISSIONS.ADMINISTRATION_WORKFLOW_CONFIGURER)
  async enregistrer(
    @Body(zodPipe(creerWorkflowSchema)) body: CreerWorkflowInput,
    @Req() requete: Request,
  ): Promise<WorkflowFiche> {
    return this.workflows.enregistrer(body, requete.auth?.userId ?? null);
  }
}
