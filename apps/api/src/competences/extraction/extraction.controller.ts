import { Body, Controller, Get, Param, Post, Put, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  SCOPES,
  activationExtractionSchema,
  deciderPropositionSchema,
  grantedScope,
  lancerExtractionSchema,
  type ActivationExtractionInput,
  type AnalyseSurMonDocument,
  type DeciderPropositionInput,
  type ExtractionCompetences,
  type ExtractionsDuDossier,
  type LancerExtractionInput,
  type PolitiqueExtraction,
  type PropositionCompetence,
  type Scope,
} from '@hrp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../../authz/permission.decorator';
import { ApiException } from '../../common/errors/api-exception';
import { zodPipe } from '../../common/pipes/zod-validation.pipe';
import { droitsDe } from '../../documents/documents.controller';
import { RelationDossierService } from '../../employes/relation-dossier.service';
import { ExtractionCompetencesService, type ContexteExtraction } from './extraction.service';

const idSchema = z.uuid();

/**
 * Extraction de compétences assistée (`HRP-130`).
 *
 * Trois populations, trois permissions : l'**administrateur** active et lit
 * les conditions du fournisseur (`administration.confidentialite.*`, la
 * porte de `HRP-099` — c'est une décision de confidentialité, pas de
 * référentiel) ; le **responsable RH** lance et tranche
 * (`employes.competence.extraire`, sensible) ; la **personne** lit ce qui a
 * été fait sur ses documents (`employes.competence.consulter`, que tout le
 * monde détient en portée `propre`).
 */
@Controller()
export class ExtractionCompetencesController {
  constructor(
    private readonly extractions: ExtractionCompetencesService,
    private readonly relations: RelationDossierService,
  ) {}

  @Get('competences/extraction/politique')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONSULTER)
  async politique(): Promise<PolitiqueExtraction> {
    return this.extractions.politique();
  }

  @Put('competences/extraction/politique')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER)
  async definirPolitique(
    @Body(zodPipe(activationExtractionSchema)) corps: ActivationExtractionInput,
    @Req() requete: Request,
  ): Promise<PolitiqueExtraction> {
    return this.extractions.definirPolitique(corps, acteur(requete));
  }

  @Get('employes/:id/competences/extractions')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_EXTRAIRE)
  async duDossier(
    @Param('id', zodPipe(idSchema)) employeId: string,
    @Req() requete: Request,
  ): Promise<ExtractionsDuDossier> {
    return this.extractions.duDossier(employeId, await this.contexte(employeId, requete));
  }

  @Post('employes/:id/competences/extractions')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_EXTRAIRE)
  async lancer(
    @Param('id', zodPipe(idSchema)) employeId: string,
    @Body(zodPipe(lancerExtractionSchema)) corps: LancerExtractionInput,
    @Req() requete: Request,
  ): Promise<ExtractionCompetences> {
    return this.extractions.lancer(
      employeId,
      corps.documentId,
      await this.contexte(employeId, requete),
    );
  }

  /**
   * Une décision **par proposition** — il n'existe pas de validation en
   * bloc : « tout accepter » serait la décision automatique que le ticket
   * exclut, à un clic de distance (`CA-1`).
   */
  @Post('competences/propositions/:id/decider')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_EXTRAIRE)
  async decider(
    @Param('id', zodPipe(idSchema)) propositionId: string,
    @Body(zodPipe(deciderPropositionSchema)) corps: DeciderPropositionInput,
    @Req() requete: Request,
  ): Promise<PropositionCompetence> {
    // La relation se calcule sur le dossier de la proposition : le service
    // la relit, et refuse s'il ne l'ouvre pas sous la portée de la route.
    const employeId = await this.extractions.dossierDeLaProposition(propositionId);
    if (employeId === null) throw ApiException.notFound('proposition');
    return this.extractions.decider(propositionId, corps, await this.contexte(employeId, requete));
  }

  /** `CA-4` — **mes** documents analysés. Sous `/moi/` : aucun identifiant. */
  @Get('moi/competences/analyses')
  @RequierePermission(PERMISSIONS.EMPLOYES_COMPETENCE_CONSULTER)
  async surMesDocuments(@Req() requete: Request): Promise<AnalyseSurMonDocument[]> {
    const employeId = await this.relations.employeDuCompte(acteur(requete));
    // 404 et non 403 : une donnée absente, pas une porte fermée (`HRP-068`).
    if (employeId === null) throw ApiException.notFound('employe');
    return this.extractions.surMesDocuments(employeId);
  }

  // -------------------------------------------------------------------------

  private async contexte(employeId: string, requete: Request): Promise<ContexteExtraction> {
    const droits = requete.auth?.rights;
    const portee =
      droits === undefined
        ? undefined
        : grantedScope(droits, PERMISSIONS.EMPLOYES_COMPETENCE_EXTRAIRE);
    // Une liste, jamais « tout sauf PROPRE » (`HRP-080`) — même table que
    // `CompetencesController` (`HRP-105`).
    const PORTEES_EQUIPE: readonly Scope[] = [
      SCOPES.EQUIPE_DIRECTE,
      SCOPES.SOUS_ARBRE,
      SCOPES.DEPARTEMENT,
      SCOPES.SITE,
    ];
    const userId = acteur(requete);
    return {
      acteurUserId: userId,
      documents: droitsDe(requete),
      relation: await this.relations.pour(employeId, {
        tous: portee?.scope === SCOPES.ENTREPRISE,
        equipe: portee !== undefined && PORTEES_EQUIPE.includes(portee.scope),
        userId,
      }),
      peutCreerUneCompetence:
        droits !== undefined &&
        grantedScope(droits, PERMISSIONS.EMPLOYES_COMPETENCE_CONFIGURER) !== undefined,
      adresseIp: requete.ip ?? null,
    };
  }
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}
