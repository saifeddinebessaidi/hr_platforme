import { Body, Controller, Get, Param, Patch, Put, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  cocherTacheSchema,
  grantedScope,
  modeleChecklistSchema,
  typeChecklistSchema,
  type ChecklistFiche,
  type CocherTacheInput,
  type ModeleChecklistFiche,
  type ModeleChecklistInput,
  type TacheFiche,
  type TypeChecklist,
} from '@hrp/shared';
import { z } from 'zod';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { ChecklistService, type DroitsChecklist } from './checklist.service';

/**
 * Checklists d'intégration et de départ — écran `EMP-LIF-001` (HRP-055).
 *
 * Trois permissions et non une : **lire** ouvre l'écran, **cocher** est
 * accordé à tous — c'est la relation à la tâche qui décide —, **configurer**
 * réécrit le modèle, donc ce que toute l'entreprise devra faire à chaque
 * arrivée.
 *
 * `/moi/taches` n'accepte **aucun identifiant d'employé** (`HRP-068`) : la
 * personne connaît son compte, pas l'identifiant de son dossier.
 */
@Controller()
export class ChecklistController {
  constructor(private readonly checklists: ChecklistService) {}

  @Get('moi/taches')
  @RequierePermission(PERMISSIONS.MOI_TACHES_CONSULTER)
  async mesTaches(@Req() requete: Request): Promise<TacheFiche[]> {
    return this.checklists.mesTaches(requete.auth?.userId ?? null);
  }

  @Get('employes/:id/checklists')
  @RequierePermission(PERMISSIONS.EMPLOYES_CHECKLIST_CONSULTER)
  async lister(
    @Param('id', zodPipe(z.uuid())) employeId: string,
    @Req() requete: Request,
  ): Promise<ChecklistFiche[]> {
    return this.checklists.lister(employeId, droitsDe(requete));
  }

  @Get('checklists/modeles/:type')
  @RequierePermission(PERMISSIONS.EMPLOYES_CHECKLIST_CONSULTER)
  async modele(
    @Param('type', zodPipe(typeChecklistSchema)) type: TypeChecklist,
  ): Promise<ModeleChecklistFiche> {
    return this.checklists.modele(type);
  }

  @Put('checklists/modeles/:type')
  @RequierePermission(PERMISSIONS.EMPLOYES_CHECKLIST_CONFIGURER)
  async definirLeModele(
    @Param('type', zodPipe(typeChecklistSchema)) type: TypeChecklist,
    @Body(zodPipe(modeleChecklistSchema)) corps: ModeleChecklistInput,
  ): Promise<ModeleChecklistFiche> {
    return this.checklists.definirLeModele(type, corps);
  }

  /**
   * Cocher une tâche (`CA-5`).
   *
   * La permission ouvre la route ; le **403** vient du service, qui sait seul
   * si l'appelant est le responsable. Le refuser ici obligerait le contrôleur
   * à relire la tâche — deux lectures, et deux occasions de diverger.
   */
  @Patch('checklists/taches/:id')
  @RequierePermission(PERMISSIONS.EMPLOYES_CHECKLIST_COCHER)
  async cocher(
    @Param('id', zodPipe(z.uuid())) id: string,
    @Body(zodPipe(cocherTacheSchema)) corps: CocherTacheInput,
    @Req() requete: Request,
  ): Promise<TacheFiche> {
    return this.checklists.cocher(id, corps.faite, droitsDe(requete));
  }
}

/** Droits de l'appelant, lus **une fois** sur la requête (`HRP-045`). */
function droitsDe(requete: Request): DroitsChecklist {
  const droits = requete.auth?.rights;
  const detient = (permission: string): boolean =>
    droits !== undefined && grantedScope(droits, permission as never) !== undefined;

  return {
    lire: detient(PERMISSIONS.EMPLOYES_CHECKLIST_CONSULTER),
    configurer: detient(PERMISSIONS.EMPLOYES_CHECKLIST_CONFIGURER),
    cocher: detient(PERMISSIONS.EMPLOYES_CHECKLIST_COCHER),
    userId: requete.auth?.userId ?? null,
  };
}
