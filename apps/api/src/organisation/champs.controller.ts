import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  PERMISSIONS,
  changerStatutStructureSchema,
  champsModifiablesEmployeSchema,
  creerChampPersonnaliseSchema,
  idStructureSchema,
  modifierChampPersonnaliseSchema,
  structureQuerySchema,
  type ChampPersonnaliseFiche,
  type ChampsModifiablesEmployeInput,
  type ChangerStatutStructureInput,
  type ConfigurationChampsEmploye,
  type CreerChampPersonnaliseInput,
  type ModifierChampPersonnaliseInput,
  type StructureQuery,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { ChampsService } from './champs.service';
import { peutLireChampSensible } from './citations';

/**
 * Champs personnalisés et champs modifiables par l'employé (HRP-035, écran
 * `CFG-SET-001`).
 *
 * Mêmes deux permissions que les trois autres onglets de l'écran (`HRP-034`) :
 * `organisation.structure.consulter` l'ouvre, `organisation.structure.configurer`
 * l'autorise à écrire. Un quatrième onglet qui exigerait un troisième couple
 * de droits ferait de l'écran un patchwork, et de la lecture seule un état
 * imprévisible d'un onglet à l'autre.
 *
 * Ce que ces endpoints **ne font pas** : refuser l'écriture d'un employé sur
 * son propre dossier. Ils déclarent la règle ; `ChampsEmployeGuard`
 * l'applique, et c'est elle que vise `TST-002`.
 */

const LIRE = PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER;
const CONFIGURER = PERMISSIONS.ORGANISATION_STRUCTURE_CONFIGURER;

@Controller('champs-personnalises')
export class ChampsPersonnalisesController {
  constructor(private readonly champs: ChampsService) {}

  /**
   * Liste les champs déclarés.
   *
   * **Les champs sensibles n'y figurent pas** sans
   * `employes.champ_sensible.consulter` (`CA-5`) — retirés, pas masqués : un
   * libellé rendu avec `•••` apprendrait déjà qu'il existe.
   */
  @Get()
  @RequierePermission(LIRE)
  async lister(
    @Query(zodPipe(structureQuerySchema)) query: StructureQuery,
    @Req() request: Request,
  ): Promise<ChampPersonnaliseFiche[]> {
    return this.champs.listerChamps(query.inclureArchives ?? false, peutLireChampSensible(request));
  }

  @Post()
  @RequierePermission(CONFIGURER)
  async creer(
    @Body(zodPipe(creerChampPersonnaliseSchema)) body: CreerChampPersonnaliseInput,
  ): Promise<ChampPersonnaliseFiche> {
    return this.champs.creerChamp(body);
  }

  @Patch(':id')
  @RequierePermission(CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(modifierChampPersonnaliseSchema)) body: ModifierChampPersonnaliseInput,
  ): Promise<ChampPersonnaliseFiche> {
    return this.champs.modifierChamp(id, body);
  }

  @Patch(':id/statut')
  @RequierePermission(CONFIGURER)
  async changerStatut(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(changerStatutStructureSchema)) body: ChangerStatutStructureInput,
  ): Promise<ChampPersonnaliseFiche> {
    return this.champs.changerStatutChamp(id, body.statut);
  }

  /** Supprime un champ qu'aucun dossier ne renseigne. Renseigné : 409, et archivage. */
  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(CONFIGURER)
  async supprimer(@Param('id', zodPipe(idStructureSchema)) id: string): Promise<void> {
    await this.champs.supprimerChamp(id);
  }
}

/**
 * Liste blanche des champs standard du dossier (`RG-EMP-04`).
 *
 * Une ressource à part entière et non un champ de la configuration générale :
 * elle se lit par l'onglet, s'écrit d'un bloc, et porte sa propre entrée
 * d'audit — « qui a ouvert l'adresse à la saisie des employés, et quand ? »
 * est une question qui se pose telle quelle.
 */
@Controller('champs-modifiables-employe')
export class ChampsModifiablesController {
  constructor(private readonly champs: ChampsService) {}

  /** L'ouvert, l'ouvrable et le réservé : l'écran les affiche tous les trois. */
  @Get()
  @RequierePermission(LIRE)
  async lire(): Promise<ConfigurationChampsEmploye> {
    return this.champs.lireConfiguration();
  }

  /**
   * Redéfinit la liste **en entier** (`PUT`, jamais `PATCH`).
   *
   * Un delta perdu en route ouvrirait ou fermerait un champ sans que personne
   * l'ait demandé — même raisonnement que le jeu de rôles de `HRP-024`.
   */
  @Put()
  @RequierePermission(CONFIGURER)
  async definir(
    @Body(zodPipe(champsModifiablesEmployeSchema)) body: ChampsModifiablesEmployeInput,
  ): Promise<ConfigurationChampsEmploye> {
    return this.champs.definirChampsModifiables(body.champs);
  }
}
