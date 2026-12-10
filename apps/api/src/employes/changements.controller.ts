import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  changementsQuerySchema,
  idChangementSchema,
  rejeterChangementSchema,
  type ChangementDossier,
  type ChangementsQuery,
  type RejeterChangementInput,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { ChangementsDossierService } from './changements.service';

/**
 * File des changements structurants à quatre yeux.
 *
 * **Enregistré avant `EmployesController`** dans le module : `/employes/:id`
 * aurait sinon capté `/employes/changements` et répondu 422 sur un
 * identifiant qui n'en est pas un.
 *
 * Lire et trancher déclarent `employes.changement.approuver` — la portée
 * est celle de cette permission, posée par `SCOPED_MODELS`, et une demande
 * hors périmètre répond **404**. Le retrait déclare `employes.fiche.modifier`,
 * le droit du demandeur, et la relation (être l'auteur) est vérifiée au
 * service : un approbateur qui veut écarter une demande la **rejette**.
 */
@Controller('employes/changements')
export class ChangementsDossierController {
  constructor(private readonly changements: ChangementsDossierService) {}

  @Get()
  @RequierePermission(PERMISSIONS.EMPLOYES_CHANGEMENT_APPROUVER)
  async lister(
    @Query(zodPipe(changementsQuerySchema)) query: ChangementsQuery,
    @Req() requete: Request,
  ): Promise<ChangementDossier[]> {
    return this.changements.lister(query, acteur(requete));
  }

  @Get(':changementId')
  @RequierePermission(PERMISSIONS.EMPLOYES_CHANGEMENT_APPROUVER)
  async lire(
    @Param('changementId', zodPipe(idChangementSchema)) id: string,
    @Req() requete: Request,
  ): Promise<ChangementDossier> {
    return this.changements.lire(id, acteur(requete));
  }

  @Post(':changementId/approuver')
  @RequierePermission(PERMISSIONS.EMPLOYES_CHANGEMENT_APPROUVER)
  async approuver(
    @Param('changementId', zodPipe(idChangementSchema)) id: string,
    @Req() requete: Request,
  ): Promise<ChangementDossier> {
    return this.changements.approuver(id, acteur(requete));
  }

  @Post(':changementId/rejeter')
  @RequierePermission(PERMISSIONS.EMPLOYES_CHANGEMENT_APPROUVER)
  async rejeter(
    @Param('changementId', zodPipe(idChangementSchema)) id: string,
    @Body(zodPipe(rejeterChangementSchema)) corps: RejeterChangementInput,
    @Req() requete: Request,
  ): Promise<ChangementDossier> {
    return this.changements.rejeter(id, acteur(requete), corps.motif);
  }

  @Post(':changementId/annuler')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_MODIFIER)
  async annuler(
    @Param('changementId', zodPipe(idChangementSchema)) id: string,
    @Req() requete: Request,
  ): Promise<ChangementDossier> {
    return this.changements.annuler(id, acteur(requete));
  }
}

/** Le compte de la session — une route à permission en a toujours un. */
export function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (!userId) throw ApiException.forbidden();
  return userId;
}
