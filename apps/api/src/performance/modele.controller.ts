import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  PERMISSIONS,
  creerModeleSchema,
  dupliquerModeleSchema,
  idModeleSchema,
  modeleQuerySchema,
  modifierModeleSchema,
} from '@hrp/shared';
import type {
  CreerModeleInput,
  DupliquerModeleInput,
  ModeleFiche,
  ModeleQuery,
  ModifierModeleInput,
} from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { ModeleEvaluationService } from './modele.service';

/**
 * Grilles d'évaluation — écran `PERF-TPL-001` (HRP-077, `EXI-PER-01`).
 *
 * **Deux permissions et non une**, comme la structure (`HRP-034`) :
 * `performance.modele.consulter` ouvre l'écran,
 * `performance.modele.configurer` autorise à écrire. C'est ce qui rend la
 * lecture seule de `CA-6` possible sans la bricoler à l'affichage — et un
 * manager, qui évalue **avec** la grille, la relit sans pouvoir la dessiner.
 *
 * **Ni `DELETE`, ni modification d'un modèle en service.** Un modèle
 * s'archive (`HRP-075`), et celui qui sert une campagne lancée ne se modifie
 * plus : la seule issue est une nouvelle version, et c'est elle que l'écran
 * propose (`CA-3`).
 *
 * `publier` et `dupliquer` sont des `POST` sur une sous-ressource et non des
 * `PATCH` de statut : ce sont des **gestes** avec leurs propres règles et
 * leur propre entrée d'audit, pas des champs qu'on écrit — même raisonnement
 * que le changement de statut d'un dossier (`HRP-036`).
 */

@Controller('performance/modeles')
export class ModeleEvaluationController {
  constructor(private readonly modeles: ModeleEvaluationService) {}

  @Get()
  @RequierePermission(PERMISSIONS.PERFORMANCE_MODELE_CONSULTER)
  async lister(@Query(zodPipe(modeleQuerySchema)) query: ModeleQuery): Promise<ModeleFiche[]> {
    return this.modeles.lister(query.inclureArchives ?? false);
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_MODELE_CONSULTER)
  async lire(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<ModeleFiche> {
    return this.modeles.lire(id);
  }

  @Post()
  @RequierePermission(PERMISSIONS.PERFORMANCE_MODELE_CONFIGURER)
  async creer(@Body(zodPipe(creerModeleSchema)) body: CreerModeleInput): Promise<ModeleFiche> {
    return this.modeles.creer(body);
  }

  /** `CA-1` — un brouillon s'enregistre incomplet ; la somme se joue à la publication. */
  @Patch(':id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_MODELE_CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(modifierModeleSchema)) body: ModifierModeleInput,
  ): Promise<ModeleFiche> {
    return this.modeles.modifier(id, body);
  }

  /** `RG-EVA-03` est exigée ici, et nulle part ailleurs (`HRP-076`). */
  @Post(':id/publier')
  @RequierePermission(PERMISSIONS.PERFORMANCE_MODELE_CONFIGURER)
  async publier(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<ModeleFiche> {
    return this.modeles.publier(id);
  }

  @Post(':id/archiver')
  @RequierePermission(PERMISSIONS.PERFORMANCE_MODELE_CONFIGURER)
  async archiver(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<ModeleFiche> {
    return this.modeles.archiver(id);
  }

  /** `CA-3` — la seule issue pour un modèle en service. */
  @Post(':id/versions')
  @RequierePermission(PERMISSIONS.PERFORMANCE_MODELE_CONFIGURER)
  async nouvelleVersion(@Param('id', zodPipe(idModeleSchema)) id: string): Promise<ModeleFiche> {
    return this.modeles.nouvelleVersion(id);
  }

  /** `CA-7` — partir d'une grille existante plutôt que d'une page vide. */
  @Post(':id/dupliquer')
  @RequierePermission(PERMISSIONS.PERFORMANCE_MODELE_CONFIGURER)
  async dupliquer(
    @Param('id', zodPipe(idModeleSchema)) id: string,
    @Body(zodPipe(dupliquerModeleSchema)) body: DupliquerModeleInput,
  ): Promise<ModeleFiche> {
    return this.modeles.dupliquer(id, body.nom);
  }
}
