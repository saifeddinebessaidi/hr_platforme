import { Body, Controller, Get, Post, Put, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  activationSyntheseSchema,
  tableauDeBordSchema,
  type ActivationSyntheseInput,
  type EffectiveRights,
  type PolitiqueSynthese,
  type SelecteurTableauDeBord,
  type SyntheseRapport,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../../authz/permission.decorator';
import { ApiException } from '../../common/errors/api-exception';
import { zodPipe } from '../../common/pipes/zod-validation.pipe';
import { SyntheseRapportsService } from './synthese.service';

/**
 * Synthèses de rapports (`HRP-131`).
 *
 * **Deux portes, un service** — exactement celles du tableau de bord
 * (`HRP-095`) : un endpoint déclare une permission (`HRP-017`), et c'est la
 * portée de cette permission qui fait le périmètre. `CA-1` n'a donc pas une
 * ligne de code à lui : le manager obtient la synthèse de son équipe parce
 * qu'il a emprunté la porte portée sur son équipe, et le corps reprend le
 * schéma `.strict()` du tableau de bord, qui **refuse** tout sélecteur de
 * population (`HRP-072`, `HRP-081`).
 *
 * `POST` et non `GET` : une génération **laisse une trace** (`CA-8`), et la
 * revue de `HRP-101` interdit qu'un `GET` écrive quoi que ce soit.
 *
 * L'activation est une décision de confidentialité, réglée à côté de celle
 * de `HRP-130` (`administration.confidentialite.*`, la porte de `HRP-099`).
 */
@Controller('rapports')
export class SyntheseRapportsController {
  constructor(private readonly syntheses: SyntheseRapportsService) {}

  @Get('synthese/politique')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONSULTER)
  async politique(): Promise<PolitiqueSynthese> {
    return this.syntheses.politique();
  }

  @Put('synthese/politique')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER)
  async definirPolitique(
    @Body(zodPipe(activationSyntheseSchema)) corps: ActivationSyntheseInput,
    @Req() requete: Request,
  ): Promise<PolitiqueSynthese> {
    return this.syntheses.definirPolitique(corps, acteur(requete));
  }

  /** La porte des RH : périmètre de l'entreprise. */
  @Post('synthese')
  @RequierePermission(PERMISSIONS.RAPPORTS_RH_CONSULTER)
  async generer(
    @Body(zodPipe(tableauDeBordSchema)) selecteur: SelecteurTableauDeBord,
    @Req() requete: Request,
  ): Promise<SyntheseRapport> {
    return this.syntheses.generer('ENTREPRISE', selecteur, droits(requete), acteur(requete));
  }

  /** La porte du manager : son équipe, et rien d'autre. */
  @Post('equipe/synthese')
  @RequierePermission(PERMISSIONS.RAPPORTS_EQUIPE_CONSULTER)
  async genererPourLEquipe(
    @Body(zodPipe(tableauDeBordSchema)) selecteur: SelecteurTableauDeBord,
    @Req() requete: Request,
  ): Promise<SyntheseRapport> {
    return this.syntheses.generer('EQUIPE', selecteur, droits(requete), acteur(requete));
  }
}

function droits(requete: Request): EffectiveRights {
  const valeur = requete.auth?.rights;
  if (!valeur) throw ApiException.unauthenticated();
  return valeur;
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}
