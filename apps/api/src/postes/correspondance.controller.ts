import {
  PERMISSIONS,
  ponderationsCorrespondanceSchema,
  type PonderationsCorrespondanceFiche,
  type PonderationsCorrespondanceInput,
} from '@hrp/shared';
import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { CorrespondanceService } from './correspondance.service';

/**
 * Pondérations de la correspondance interne (`HRP-110`, `CA-3`).
 *
 * **Deux endpoints et pas un troisième** : la liste classée est l'affaire de
 * `HRP-111`, qui porte sa permission et consigne la consultation — « ouvrir
 * cet écran revient à consulter le profil de compétences de chaque
 * employé ». La livrer ici l'aurait ouverte sous la permission des
 * pondérations, c'est-à-dire sous un droit de configuration.
 *
 * **`PUT` et non `PATCH`** : le jeu s'envoie **en entier**, jamais par delta
 * (`HRP-024`, `HRP-098`, même engagement) — un jeu partiel aurait fait de
 * l'absence d'une composante une ambiguïté, « remise à zéro » ou
 * « inchangée », et c'est la lecture indulgente qu'on aurait retenue. La
 * somme à cent pour cent l'impose d'ailleurs : on ne change pas une
 * pondération sans en changer une autre.
 *
 * **Une seule permission pour lire et pour écrire** : `postes.demande.gerer`,
 * celle des RH qui pilotent les recrutements. Personne n'a besoin de lire ces
 * quatre nombres ailleurs, puisqu'ils **voyagent avec le score** — chaque
 * contribution porte la pondération qui l'a produite (`HRP-071`, `HRP-084`,
 * `HRP-094` : ce qui nuance un chiffre voyage avec lui).
 */
@Controller('postes/correspondance/ponderations')
export class CorrespondanceController {
  constructor(private readonly correspondance: CorrespondanceService) {}

  @Get()
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_GERER)
  async lire(): Promise<PonderationsCorrespondanceFiche> {
    return this.correspondance.ponderationsEnVigueur();
  }

  @Put()
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_GERER)
  async enregistrer(
    @Body(zodPipe(ponderationsCorrespondanceSchema)) corps: PonderationsCorrespondanceInput,
    @Req() requete: Request,
  ): Promise<PonderationsCorrespondanceFiche> {
    return this.correspondance.enregistrerPonderations(corps, requete.auth?.userId ?? null);
  }
}
