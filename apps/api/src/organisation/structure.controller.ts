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
import {
  PERMISSIONS,
  changerStatutStructureSchema,
  creerDepartementSchema,
  creerEquipeSchema,
  creerGradeSchema,
  creerRoleRhSchema,
  creerSiteSchema,
  grantedScope,
  idStructureSchema,
  masquerFourchette,
  modifierDepartementSchema,
  modifierGradeSchema,
  modifierSiteSchema,
  renommerStructureSchema,
  structureQuerySchema,
  type ChangerStatutStructureInput,
  type CreerDepartementInput,
  type CreerEquipeInput,
  type CreerGradeInput,
  type CreerRoleRhInput,
  type CreerSiteInput,
  type DepartementFiche,
  type EffectifDepartement,
  type EquipeFiche,
  type GradeFiche,
  type ModifierDepartementInput,
  type ModifierGradeInput,
  type ModifierSiteInput,
  type ProchainCode,
  type RenommerStructureInput,
  type RoleRhFiche,
  type SiteFiche,
  type StructureQuery,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { StructureService } from './structure.service';

/**
 * Structure de l'entreprise : sites, départements et grades (HRP-034, écran
 * `CFG-SET-001`).
 *
 * **Deux permissions, pas une.** Lire la structure et la redessiner n'engagent
 * pas la même chose : l'annuaire, l'organigramme et le formulaire d'un dossier
 * employé ont besoin des noms de départements, pas du droit de les changer.
 * C'est ce qui rend `CA-4` possible — l'écran s'ouvre, en lecture seule, à qui
 * n'a que `organisation.structure.consulter`.
 *
 * Aucun identifiant d'entreprise n'est accepté en paramètre : la portée vient
 * de la session (`HRP-011`). Une ligne d'une autre entreprise est donc
 * introuvable, et répond **404** — jamais 403, qui révélerait son existence.
 *
 * Trois contrôleurs plutôt qu'un : `@Controller` tient une racine d'URL, et la
 * convention d'API (`HRP-007`) veut une ressource par racine.
 */

const LIRE = PERMISSIONS.ORGANISATION_STRUCTURE_CONSULTER;
const CONFIGURER = PERMISSIONS.ORGANISATION_STRUCTURE_CONFIGURER;

@Controller('sites')
export class SitesController {
  constructor(private readonly structure: StructureService) {}

  /** Le code qu'aura la prochaine création : affiché, jamais saisi. */
  @Get('prochain-code')
  @RequierePermission(CONFIGURER)
  async prochainCode(): Promise<ProchainCode> {
    return { code: await this.structure.prochainCode('SITE') };
  }

  @Get()
  @RequierePermission(LIRE)
  async lister(@Query(zodPipe(structureQuerySchema)) query: StructureQuery): Promise<SiteFiche[]> {
    return this.structure.listerSites(query.inclureArchives ?? false);
  }

  @Post()
  @RequierePermission(CONFIGURER)
  async creer(@Body(zodPipe(creerSiteSchema)) body: CreerSiteInput): Promise<SiteFiche> {
    return this.structure.creerSite(body);
  }

  @Patch(':id')
  @RequierePermission(CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(modifierSiteSchema)) body: ModifierSiteInput,
  ): Promise<SiteFiche> {
    return this.structure.modifierSite(id, body);
  }

  @Patch(':id/statut')
  @RequierePermission(CONFIGURER)
  async changerStatut(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(changerStatutStructureSchema)) body: ChangerStatutStructureInput,
  ): Promise<SiteFiche> {
    return this.structure.changerStatutSite(id, body.statut);
  }

  /**
   * Supprime un site que personne ne cite.
   *
   * `204` sans corps : il n'y a rien à rendre. Cité par un dossier, le site
   * est refusé par un **409** et s'archive à la place (`HRP-033`, CA-2).
   */
  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(CONFIGURER)
  async supprimer(@Param('id', zodPipe(idStructureSchema)) id: string): Promise<void> {
    await this.structure.supprimerSite(id);
  }
}

@Controller('departements')
export class DepartementsController {
  constructor(private readonly structure: StructureService) {}

  /** Le code qu'aura la prochaine création : affiché, jamais saisi. */
  @Get('prochain-code')
  @RequierePermission(CONFIGURER)
  async prochainCode(): Promise<ProchainCode> {
    return { code: await this.structure.prochainCode('DEPARTEMENT') };
  }

  /**
   * Liste **plate**, parent compris : c'est le web qui monte l'arbre (`CA-1`).
   *
   * Renvoyer un arbre imbriqué obligerait l'écran à le reconstruire pour le
   * déplier, le filtrer et y insérer un enfant sans recharger — autant lui
   * donner les nœuds et le laisser faire une fois.
   */
  @Get()
  @RequierePermission(LIRE)
  async lister(
    @Query(zodPipe(structureQuerySchema)) query: StructureQuery,
  ): Promise<DepartementFiche[]> {
    return this.structure.listerDepartements(query.inclureArchives ?? false);
  }

  /** Ce que le département porte, avant de confirmer son archivage (`CA-3`). */
  @Get(':id/effectif')
  @RequierePermission(LIRE)
  async effectif(
    @Param('id', zodPipe(idStructureSchema)) id: string,
  ): Promise<EffectifDepartement> {
    return this.structure.effectifDepartement(id);
  }

  @Post()
  @RequierePermission(CONFIGURER)
  async creer(
    @Body(zodPipe(creerDepartementSchema)) body: CreerDepartementInput,
  ): Promise<DepartementFiche> {
    return this.structure.creerDepartement(body);
  }

  @Patch(':id')
  @RequierePermission(CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(modifierDepartementSchema)) body: ModifierDepartementInput,
  ): Promise<DepartementFiche> {
    return this.structure.modifierDepartement(id, body);
  }

  @Patch(':id/statut')
  @RequierePermission(CONFIGURER)
  async changerStatut(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(changerStatutStructureSchema)) body: ChangerStatutStructureInput,
  ): Promise<DepartementFiche> {
    return this.structure.changerStatutDepartement(id, body.statut);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(CONFIGURER)
  async supprimer(@Param('id', zodPipe(idStructureSchema)) id: string): Promise<void> {
    await this.structure.supprimerDepartement(id);
  }
}

@Controller('equipes')
export class EquipesController {
  constructor(private readonly structure: StructureService) {}

  @Get('prochain-code')
  @RequierePermission(CONFIGURER)
  async prochainCode(): Promise<ProchainCode> {
    return { code: await this.structure.prochainCode('EQUIPE') };
  }

  @Get()
  @RequierePermission(LIRE)
  async lister(
    @Query(zodPipe(structureQuerySchema)) query: StructureQuery,
  ): Promise<EquipeFiche[]> {
    return this.structure.listerEquipes(query.inclureArchives ?? false);
  }

  @Post()
  @RequierePermission(CONFIGURER)
  async creer(@Body(zodPipe(creerEquipeSchema)) body: CreerEquipeInput): Promise<EquipeFiche> {
    return this.structure.creerEquipe(body);
  }

  @Patch(':id')
  @RequierePermission(CONFIGURER)
  async renommer(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(renommerStructureSchema)) body: RenommerStructureInput,
  ): Promise<EquipeFiche> {
    return this.structure.renommerEquipe(id, body);
  }

  @Patch(':id/statut')
  @RequierePermission(CONFIGURER)
  async changerStatut(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(changerStatutStructureSchema)) body: ChangerStatutStructureInput,
  ): Promise<EquipeFiche> {
    return this.structure.changerStatutEquipe(id, body.statut);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(CONFIGURER)
  async supprimer(@Param('id', zodPipe(idStructureSchema)) id: string): Promise<void> {
    await this.structure.supprimerEquipe(id);
  }
}

@Controller('roles-rh')
export class RolesRhController {
  constructor(private readonly structure: StructureService) {}

  @Get('prochain-code')
  @RequierePermission(CONFIGURER)
  async prochainCode(): Promise<ProchainCode> {
    return { code: await this.structure.prochainCode('ROLE_RH') };
  }

  @Get()
  @RequierePermission(LIRE)
  async lister(
    @Query(zodPipe(structureQuerySchema)) query: StructureQuery,
  ): Promise<RoleRhFiche[]> {
    return this.structure.listerRoles(query.inclureArchives ?? false);
  }

  @Post()
  @RequierePermission(CONFIGURER)
  async creer(@Body(zodPipe(creerRoleRhSchema)) body: CreerRoleRhInput): Promise<RoleRhFiche> {
    return this.structure.creerRole(body);
  }

  @Patch(':id')
  @RequierePermission(CONFIGURER)
  async renommer(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(renommerStructureSchema)) body: RenommerStructureInput,
  ): Promise<RoleRhFiche> {
    return this.structure.renommerRole(id, body);
  }

  @Patch(':id/statut')
  @RequierePermission(CONFIGURER)
  async changerStatut(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(changerStatutStructureSchema)) body: ChangerStatutStructureInput,
  ): Promise<RoleRhFiche> {
    return this.structure.changerStatutRole(id, body.statut);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(CONFIGURER)
  async supprimer(@Param('id', zodPipe(idStructureSchema)) id: string): Promise<void> {
    await this.structure.supprimerRole(id);
  }
}

@Controller('grades')
export class GradesController {
  constructor(private readonly structure: StructureService) {}

  /** Le code qu'aura la prochaine création : affiché, jamais saisi. */
  @Get('prochain-code')
  @RequierePermission(CONFIGURER)
  async prochainCode(): Promise<ProchainCode> {
    return { code: await this.structure.prochainCode('GRADE') };
  }

  /**
   * Liste des grades, **fourchette masquée** sans `employes.salaire.consulter`.
   *
   * Le masquage est fait à la lecture et non à l'écriture, comme au journal
   * d'audit : le grade garde sa fourchette en base, seule la réponse la perd.
   * Une fourchette de grade n'est le salaire de personne, mais la dire revient
   * à encadrer celui de qui le porte (`HRP-033`).
   */
  @Get()
  @RequierePermission(LIRE)
  async lister(
    @Query(zodPipe(structureQuerySchema)) query: StructureQuery,
    @Req() request: Request,
  ): Promise<GradeFiche[]> {
    const grades = await this.structure.listerGrades(query.inclureArchives ?? false);
    return grades.map((grade) => masquerFourchette(grade, peutLireLeSalaire(request)));
  }

  /**
   * Crée un grade. La fourchette n'est acceptée qu'avec le droit de la lire.
   *
   * Poser un montant qu'on ne pourra pas relire serait écrire à l'aveugle, et
   * surtout une façon d'alimenter un champ confidentiel sans y avoir accès.
   */
  @Post()
  @RequierePermission(CONFIGURER)
  async creer(
    @Body(zodPipe(creerGradeSchema)) body: CreerGradeInput,
    @Req() request: Request,
  ): Promise<GradeFiche> {
    const grade = await this.structure.creerGrade(sansFourchetteInterdite(body, request));
    return masquerFourchette(grade, peutLireLeSalaire(request));
  }

  @Patch(':id')
  @RequierePermission(CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(modifierGradeSchema)) body: ModifierGradeInput,
    @Req() request: Request,
  ): Promise<GradeFiche> {
    const grade = await this.structure.modifierGrade(id, sansFourchetteInterdite(body, request));
    return masquerFourchette(grade, peutLireLeSalaire(request));
  }

  @Patch(':id/statut')
  @RequierePermission(CONFIGURER)
  async changerStatut(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(changerStatutStructureSchema)) body: ChangerStatutStructureInput,
    @Req() request: Request,
  ): Promise<GradeFiche> {
    const grade = await this.structure.changerStatutGrade(id, body.statut);
    return masquerFourchette(grade, peutLireLeSalaire(request));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(CONFIGURER)
  async supprimer(@Param('id', zodPipe(idStructureSchema)) id: string): Promise<void> {
    await this.structure.supprimerGrade(id);
  }
}

/** Le demandeur peut-il lire une fourchette salariale ? */
function peutLireLeSalaire(request: Request): boolean {
  const droits = request.auth?.rights;
  return (
    droits !== undefined &&
    grantedScope(droits, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER) !== undefined
  );
}

/**
 * Retire la fourchette d'une écriture faite sans le droit de la lire.
 *
 * Silencieusement plutôt qu'en refusant : le champ n'est pas affiché à qui n'a
 * pas le droit, et refuser une requête qui le porte quand même donnerait à
 * l'appelant un moyen de savoir que le champ existe.
 */
function sansFourchetteInterdite<T extends { salaireMin?: unknown; salaireMax?: unknown }>(
  body: T,
  request: Request,
): T {
  if (peutLireLeSalaire(request)) return body;
  const { salaireMin: _min, salaireMax: _max, ...reste } = body;
  return reste as T;
}
