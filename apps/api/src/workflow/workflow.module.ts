import { Module } from '@nestjs/common';
import { PopulationService } from './population.service';
import { WorkflowService } from './workflow.service';
import { WorkflowsController } from './workflow.controller';

/**
 * Circuits de validation configurables (HRP-067), **transverses au domaine**.
 *
 * Le moteur est né dans `conges/`, et il y est resté tant qu'un seul domaine
 * s'en servait. `HRP-106` en est le second : laisser le module des postes
 * importer celui des congés pour décider d'une approbation aurait créé
 * l'endroit qu'on modifie « pour les congés » sans voir ce qu'on casse
 * ailleurs — c'est l'arbitrage de `RelationDossierService` (`HRP-105`), repris
 * tel quel.
 *
 * Ce que le déplacement a révélé, et qu'une simple réutilisation aurait tu :
 * la population de recours était câblée sur `conges.demande.valider`. Elle est
 * désormais **déclarée par domaine** (`PERMISSION_POPULATION_PAR_DOMAINE`), un
 * `Record` total dont l'oubli ne compile pas. Sans cela, une demande
 * d'ouverture de poste sans valideur serait partie vers ceux qui approuvent
 * les absences, et rien ne l'aurait signalé.
 */
@Module({
  controllers: [WorkflowsController],
  providers: [WorkflowService, PopulationService],
  exports: [WorkflowService, PopulationService],
})
export class WorkflowModule {}
