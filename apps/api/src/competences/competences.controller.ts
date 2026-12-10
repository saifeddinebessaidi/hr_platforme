import {
  PERMISSIONS,
  creerCompetenceSchema,
  enregistrerCompetenceEmployeSchema,
  fusionnerCompetenceSchema,
  grantedScope,
  listerCompetencesSchema,
  modifierCompetenceSchema,
  SCOPES,
  type CompetenceDetenue,
  type CompetenceFiche,
  type CompetencesDuDossier,
  type CreerCompetenceInput,
  type EnregistrerCompetenceEmployeInput,
  type FusionnerCompetenceInput,
  type ListerCompetencesQuery,
  type ModifierCompetenceInput,
  type Scope,
} from '@hrp/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { RelationDossierService } from '../employes/relation-dossier.service';
import { CompetencesService } from './competences.service';

/**
 * Référentiel de compétences et compétences détenues (`HRP-105`,
 * `EXI-POS-03`).
 *
 * **Deux permissions et non une** (`HRP-034`, `HRP-077`, même arbitrage) :
 * `employes.competence.consulter` ouvre la lecture, `…configurer` autorise à
 * tenir le vocabulaire de l'entreprise — et une fusion réécrit les
 * associations de tout le monde, ce qui n'est pas un geste de manager.
 *
 * Pour les compétences **d'un dossier**, la route déclare la permission la
 * plus étroite — celle que tout le monde détient — et c'est la **relation**
 * qui décide réellement (`HRP-045`, `HRP-055`) : un dossier hors de portée
 * répond **404**, un geste interdit sur une ligne confirmée répond **403**.
 */

const idSchema = z.uuid();

@Controller()
export class CompetencesController {
  constructor(
    private readonly competences: CompetencesService,
    private readonly relations: RelationDossierService,
  ) {}

  // -------------------------------------------------------------------------
  // Référentiel
  // -------------------------------------------------------------------------

  @Get('competences')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_CONSULTER)
  async lister(
    @Query(zodPipe(listerCompetencesSchema)) filtre: ListerCompetencesQuery,
  ): Promise<CompetenceFiche[]> {
    return this.competences.lister(filtre);
  }

  @Post('competences')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER)
  async creer(
    @Body(zodPipe(creerCompetenceSchema)) corps: CreerCompetenceInput,
    @Req() requete: Request,
  ): Promise<CompetenceFiche> {
    return this.competences.creer(corps, acteur(requete));
  }

  @Patch('competences/:id')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idSchema)) id: string,
    @Body(zodPipe(modifierCompetenceSchema)) corps: ModifierCompetenceInput,
    @Req() requete: Request,
  ): Promise<CompetenceFiche> {
    return this.competences.modifier(id, corps, acteur(requete));
  }

  /** `CA-5` — refusée dès qu'une ligne la cite ; la fusion est la porte d'à côté. */
  @Delete('competences/:id')
  @HttpCode(204)
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER)
  async supprimer(
    @Param('id', zodPipe(idSchema)) id: string,
    @Req() requete: Request,
  ): Promise<void> {
    await this.competences.supprimer(id, acteur(requete));
  }

  @Post('competences/:id/archiver')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER)
  async archiver(
    @Param('id', zodPipe(idSchema)) id: string,
    @Req() requete: Request,
  ): Promise<CompetenceFiche> {
    return this.competences.archiver(id, acteur(requete));
  }

  /**
   * `CA-6` — fusionne l'absorbée dans celle que porte l'URL.
   *
   * La **conservée** porte l'URL : l'inverse aurait fait de l'identifiant du
   * chemin celui de la ligne qu'on s'apprête à retirer, ce qui se relit mal
   * dans un journal.
   */
  @Post('competences/:id/fusionner')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER)
  async fusionner(
    @Param('id', zodPipe(idSchema)) id: string,
    @Body(zodPipe(fusionnerCompetenceSchema)) corps: FusionnerCompetenceInput,
    @Req() requete: Request,
  ): Promise<CompetenceFiche> {
    return this.competences.fusionner(id, corps.absorbeeId, acteur(requete));
  }

  // -------------------------------------------------------------------------
  // Compétences d'un dossier — CA-2, CA-3, CA-7
  // -------------------------------------------------------------------------

  @Get('employes/:id/competences')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_CONSULTER)
  async duDossier(
    @Param('id', zodPipe(idSchema)) employeId: string,
    @Req() requete: Request,
  ): Promise<CompetencesDuDossier> {
    return this.competences.lireDuDossier(employeId, await this.relation(employeId, requete));
  }

  @Post('employes/:id/competences')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_RENSEIGNER)
  async enregistrer(
    @Param('id', zodPipe(idSchema)) employeId: string,
    @Body(zodPipe(enregistrerCompetenceEmployeSchema))
    corps: EnregistrerCompetenceEmployeInput,
    @Req() requete: Request,
  ): Promise<CompetenceDetenue> {
    return this.competences.enregistrer(
      employeId,
      corps,
      await this.relation(employeId, requete),
      acteur(requete),
    );
  }

  @Delete('employes/:id/competences/:ligneId')
  @HttpCode(204)
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_RENSEIGNER)
  async retirer(
    @Param('id', zodPipe(idSchema)) employeId: string,
    @Param('ligneId', zodPipe(idSchema)) ligneId: string,
    @Req() requete: Request,
  ): Promise<void> {
    await this.competences.retirer(
      employeId,
      ligneId,
      await this.relation(employeId, requete),
      acteur(requete),
    );
  }

  /**
   * **Mes** compétences (`CA-7`).
   *
   * Une route à part, et non `/employes/<mon id>/competences` : l'employé ne
   * connaît pas l'identifiant de son dossier, il connaît son compte
   * (`HRP-045`, même raison) — et la garde de `HRP-068` refuse de toute façon
   * tout identifiant d'employé sous `/moi/`.
   */
  @Get('moi/competences')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_CONSULTER)
  async miennes(@Req() requete: Request): Promise<CompetencesDuDossier> {
    return this.competences.lireDuDossier(await this.monDossier(requete), 'propre');
  }

  @Post('moi/competences')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_RENSEIGNER)
  async declarer(
    @Body(zodPipe(enregistrerCompetenceEmployeSchema))
    corps: EnregistrerCompetenceEmployeInput,
    @Req() requete: Request,
  ): Promise<CompetenceDetenue> {
    const employeId = await this.monDossier(requete);
    // **`propre` et non la relation calculée** : sous `/moi/`, l'employé
    // déclare à son titre, même s'il détient par ailleurs un droit RH. Passer
    // par la relation ferait inscrire « RH » sur une auto-déclaration faite
    // depuis Mon espace, ce que `CA-3` existe pour distinguer.
    return this.competences.enregistrer(employeId, corps, 'propre', acteur(requete));
  }

  // -------------------------------------------------------------------------
  // Outillage
  // -------------------------------------------------------------------------

  /**
   * La relation de l'appelant au dossier, dérivée de la **portée** de sa
   * permission de lecture.
   *
   * `employes.competence.consulter` est détenue par tout le monde : c'est sa
   * **portée** qui fait le partage — l'entreprise pour les RH, l'équipe pour
   * un manager, soi-même pour un salarié (`HRP-058`, même arbitrage). La
   * tester par sa seule présence répondrait « oui » à n'importe qui
   * (`HRP-062`).
   */
  private async relation(employeId: string, requete: Request) {
    const droits = requete.auth?.rights;
    const portee =
      droits === undefined
        ? undefined
        : grantedScope(droits, PERMISSIONS.EMPLOYES_COMPETENCE_CONSULTER);

    // Une **liste** des portées qui ouvrent au-delà de soi, et non « tout sauf
    // PROPRE » (`HRP-080`, `HRP-088`) : une négation aurait ouvert d'office
    // toute portée ajoutée demain.
    const PORTEES_EQUIPE: readonly Scope[] = [
      SCOPES.EQUIPE_DIRECTE,
      SCOPES.SOUS_ARBRE,
      SCOPES.DEPARTEMENT,
      SCOPES.SITE,
    ];

    return this.relations.pour(employeId, {
      tous: portee?.scope === SCOPES.ENTREPRISE,
      equipe: portee !== undefined && PORTEES_EQUIPE.includes(portee.scope),
      userId: requete.auth?.userId ?? null,
    });
  }

  private async monDossier(requete: Request): Promise<string> {
    const userId = requete.auth?.userId ?? null;
    const employeId = userId === null ? null : await this.relations.employeDuCompte(userId);
    // 404 et non 403 : une donnée absente, pas une porte fermée (`HRP-068`).
    if (employeId === null) throw ApiException.notFound('employe');
    return employeId;
  }
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}
