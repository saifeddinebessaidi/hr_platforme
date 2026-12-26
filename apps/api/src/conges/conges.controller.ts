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
} from '@nestjs/common';
import {
  PERMISSIONS,
  type ProchainCode,
  changerStatutStructureSchema,
  creerCalendrierFeriesSchema,
  creerRegleAcquisitionSchema,
  creerTypeCongeSchema,
  definirJoursFeriesSchema,
  idStructureSchema,
  importerCalendrierNationalSchema,
  modifierCalendrierFeriesSchema,
  modifierTypeCongeSchema,
  reglesQuerySchema,
  structureQuerySchema,
  type ApercuImpactRegle,
  type CalendrierFeriesFiche,
  type ChangerStatutStructureInput,
  type CreerCalendrierFeriesInput,
  type CreerRegleAcquisitionInput,
  type CreerTypeCongeInput,
  type DefinirJoursFeriesInput,
  type ImportCalendrierResultat,
  type ImporterCalendrierNationalInput,
  type ModifierCalendrierFeriesInput,
  type ModifierTypeCongeInput,
  type RegleAcquisitionFiche,
  type ReglesQuery,
  type StructureQuery,
  type TypeCongeFiche,
} from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { PolitiqueCongesService } from './politique.service';

/**
 * Paramètres des congés (HRP-057, écran `CFG-LEA-001`).
 *
 * **Deux permissions, pas une.** Lire la politique et la redéfinir n'engagent
 * pas la même chose : le formulaire de demande (`HRP-060`), le calendrier
 * d'équipe et l'aperçu d'un solde ont besoin des types de congés, pas du
 * droit de les changer. C'est ce qui rend `CA-5` possible — l'écran s'ouvre,
 * en lecture seule, à qui n'a que `conges.politique.consulter`.
 *
 * Aucun identifiant d'entreprise n'est accepté en paramètre : la portée vient
 * de la session (`HRP-011`), et une ligne d'une autre entreprise répond
 * **404** — jamais 403, qui révélerait son existence.
 *
 * Trois racines plutôt qu'une : `@Controller` tient une racine d'URL, et la
 * convention d'API (`HRP-007`) veut une ressource par racine.
 */

const LIRE = PERMISSIONS.CONGES_POLITIQUE_CONSULTER;
const CONFIGURER = PERMISSIONS.CONGES_POLITIQUE_CONFIGURER;

@Controller('conges/types')
export class TypesCongeController {
  constructor(private readonly politique: PolitiqueCongesService) {}

  /**
   * Les types de congés, **actifs seuls par défaut** (`CA-4`).
   *
   * Un type archivé ne doit plus être proposé à la saisie d'une demande ; les
   * demandes déjà posées, elles, restent valides et leur type reste lisible,
   * puisqu'il n'a pas été supprimé.
   */
  /** Le code qu'aura le prochain type : affiché, jamais saisi. */
  @Get('prochain-code')
  @RequierePermission(CONFIGURER)
  async prochainCode(): Promise<ProchainCode> {
    return { code: await this.politique.prochainCode('TYPE_CONGE') };
  }

  @Get()
  @RequierePermission(LIRE)
  async lister(
    @Query(zodPipe(structureQuerySchema)) query: StructureQuery,
  ): Promise<TypeCongeFiche[]> {
    return this.politique.listerTypes(query.inclureArchives ?? false);
  }

  @Post()
  @RequierePermission(CONFIGURER)
  async creer(
    @Body(zodPipe(creerTypeCongeSchema)) body: CreerTypeCongeInput,
  ): Promise<TypeCongeFiche> {
    return this.politique.creerType(body);
  }

  @Patch(':id')
  @RequierePermission(CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(modifierTypeCongeSchema)) body: ModifierTypeCongeInput,
  ): Promise<TypeCongeFiche> {
    return this.politique.modifierType(id, body);
  }

  @Patch(':id/statut')
  @RequierePermission(CONFIGURER)
  async changerStatut(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(changerStatutStructureSchema)) body: ChangerStatutStructureInput,
  ): Promise<TypeCongeFiche> {
    return this.politique.changerStatutType(id, body.statut);
  }

  /**
   * Supprime un type que rien ne cite.
   *
   * `204` sans corps : il n'y a rien à rendre. Cité par une demande ou une
   * règle, il est refusé par un **409** et s'archive à la place (`HRP-056`,
   * CA-4).
   */
  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(CONFIGURER)
  async supprimer(@Param('id', zodPipe(idStructureSchema)) id: string): Promise<void> {
    await this.politique.supprimerType(id);
  }
}

@Controller('conges/regles')
export class ReglesAcquisitionController {
  constructor(private readonly politique: PolitiqueCongesService) {}

  /** Toutes les versions d'un type, l'historique compris (`CA-2`). */
  @Get()
  @RequierePermission(LIRE)
  async lister(
    @Query(zodPipe(reglesQuerySchema)) query: ReglesQuery,
  ): Promise<RegleAcquisitionFiche[]> {
    return this.politique.listerRegles(query.typeCongeId);
  }

  /**
   * L'aperçu d'impact (`CA-1`), **avant** toute écriture.
   *
   * `POST` et non `GET` bien qu'il ne change rien : la règle simulée est un
   * objet, avec un barème, et un barème en paramètre d'URL serait illisible
   * autant qu'à la merci d'une limite de longueur. La permission est celle de
   * **configurer** : l'aperçu est une étape de l'écriture, et il révèle des
   * effectifs par population.
   */
  @Post('simuler')
  @HttpCode(200)
  @RequierePermission(CONFIGURER)
  async simuler(
    @Body(zodPipe(creerRegleAcquisitionSchema)) body: CreerRegleAcquisitionInput,
  ): Promise<ApercuImpactRegle> {
    return this.politique.simulerRegle(body);
  }

  /**
   * Enregistre une règle : **toujours une version de plus** (`CA-2`).
   *
   * Il n'y a ni `PATCH` ni `DELETE` sur cette racine, et c'est le fond du
   * ticket précédent : une règle ne se corrige pas, elle se remplace par une
   * version portant sa date d'effet.
   */
  @Post()
  @RequierePermission(CONFIGURER)
  async enregistrer(
    @Body(zodPipe(creerRegleAcquisitionSchema)) body: CreerRegleAcquisitionInput,
  ): Promise<RegleAcquisitionFiche> {
    return this.politique.enregistrerRegle(body);
  }
}

@Controller('calendriers-feries')
export class CalendriersFeriesController {
  constructor(private readonly politique: PolitiqueCongesService) {}

  @Get('prochain-code')
  @RequierePermission(CONFIGURER)
  async prochainCode(): Promise<ProchainCode> {
    return { code: await this.politique.prochainCode('CALENDRIER') };
  }

  @Get()
  @RequierePermission(LIRE)
  async lister(
    @Query(zodPipe(structureQuerySchema)) query: StructureQuery,
  ): Promise<CalendrierFeriesFiche[]> {
    return this.politique.listerCalendriers(query.inclureArchives ?? false);
  }

  @Post()
  @RequierePermission(CONFIGURER)
  async creer(
    @Body(zodPipe(creerCalendrierFeriesSchema)) body: CreerCalendrierFeriesInput,
  ): Promise<CalendrierFeriesFiche> {
    return this.politique.creerCalendrier(body);
  }

  @Patch(':id')
  @RequierePermission(CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(modifierCalendrierFeriesSchema)) body: ModifierCalendrierFeriesInput,
  ): Promise<CalendrierFeriesFiche> {
    return this.politique.modifierCalendrier(id, body);
  }

  @Patch(':id/statut')
  @RequierePermission(CONFIGURER)
  async changerStatut(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(changerStatutStructureSchema)) body: ChangerStatutStructureInput,
  ): Promise<CalendrierFeriesFiche> {
    return this.politique.changerStatutCalendrier(id, body.statut);
  }

  /**
   * Réécrit les jours **en entier** (`PUT`, pas `PATCH`).
   *
   * Le verbe dit ce qui se passe : la liste envoyée devient la liste, et ce
   * qui n'y figure plus disparaît. Un envoi par delta obligerait l'écran à
   * connaître un état qu'il n'a pas relu.
   */
  @Put(':id/jours')
  @RequierePermission(CONFIGURER)
  async definirLesJours(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(definirJoursFeriesSchema)) body: DefinirJoursFeriesInput,
  ): Promise<CalendrierFeriesFiche> {
    return this.politique.definirLesJours(id, body);
  }

  /** Amorce l'année depuis le catalogue national (`CA-3`). */
  @Post(':id/importer')
  @HttpCode(200)
  @RequierePermission(CONFIGURER)
  async importer(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(importerCalendrierNationalSchema)) body: ImporterCalendrierNationalInput,
  ): Promise<ImportCalendrierResultat> {
    return this.politique.importerLeCalendrierNational(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(CONFIGURER)
  async supprimer(@Param('id', zodPipe(idStructureSchema)) id: string): Promise<void> {
    await this.politique.supprimerCalendrier(id);
  }
}
