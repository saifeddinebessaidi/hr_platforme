import { Module } from '@nestjs/common';
import { ChampsService } from './champs.service';
import {
  DepartementsController,
  EquipesController,
  GradesController,
  RolesRhController,
  SitesController,
} from './structure.controller';
import { StructureService } from './structure.service';

/**
 * Structure organisationnelle de l'entreprise : sites, départements, grades
 * (HRP-033).
 *
 * Module à part, et non un coin du module employés : ces trois entités sont
 * lues bien au-delà des dossiers — politiques de congés par site, budgets de
 * primes par département, fourchettes par grade. Les y enfermer obligerait
 * chaque domaine à importer le module employés pour une table de référence.
 *
 * Les endpoints CRUD de `HRP-034` y vivent, un contrôleur par ressource :
 * `@Controller` tient une racine d'URL, et la convention d'API (`HRP-007`)
 * veut une ressource par racine.
 */
@Module({
  controllers: [
    SitesController,
    DepartementsController,
    EquipesController,
    RolesRhController,
    GradesController,
  ],
  providers: [StructureService, ChampsService],
  // `ChampsService` : lecture des champs déjà déclarés, pour les dossiers.
  exports: [StructureService, ChampsService],
})
export class OrganisationModule {}
