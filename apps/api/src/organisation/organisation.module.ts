import { Module } from '@nestjs/common';
import { ChampsModifiablesController, ChampsPersonnalisesController } from './champs.controller';
import { ChampsService } from './champs.service';
import { DepartementsController, GradesController, SitesController } from './structure.controller';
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
 *
 * Les champs personnalisés et la liste blanche des champs modifiables par
 * l'employé (`HRP-035`) y entrent pour la même raison : ils forment le
 * quatrième onglet du même écran `CFG-SET-001`, et la liste blanche sera lue
 * par les dossiers (`HRP-070`) comme les sites le sont déjà.
 */
@Module({
  controllers: [
    SitesController,
    DepartementsController,
    GradesController,
    ChampsPersonnalisesController,
    ChampsModifiablesController,
  ],
  providers: [StructureService, ChampsService],
  // `ChampsService` est exporté pour la garde globale de `HRP-035`, qui lit le
  // périmètre modifiable à chaque écriture d'un employé sur son dossier.
  exports: [StructureService, ChampsService],
})
export class OrganisationModule {}
