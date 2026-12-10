import { Module } from '@nestjs/common';
import { NotificationModule } from '../notifications/notification.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { BudgetsPrimeController } from './budgets.controller';
import { CircuitPrimeController } from './circuit.controller';
import { CircuitPrimeService } from './circuit.service';
import { BudgetsPrimeService } from './budgets.service';
import { PlanificationPrimeController } from './planification.controller';
import { PlanificationPrimeService } from './planification.service';
import { PolitiquesPrimeController } from './politiques.controller';
import { PolitiquesPrimeService } from './politiques.service';
import { RecommandationsPrimeController } from './recommandations.controller';
import { RecommandationsPrimeService } from './recommandations.service';
import { SimulationPrimeService } from './simulation.service';
import {
  HistoriquePrimesController,
  MesPrimesController,
  VersementPrimeController,
} from './versement.controller';
import { VersementPrimeService } from './versement.service';

/**
 * Primes (EP-08).
 *
 * Pour l'instant : la **politique de primes** (`HRP-117`, `HRP-118`) et le
 * **budget par département** (`HRP-119`). Le calcul (`HRP-120`) l'a rejoint, puis
 * le circuit d'approbation (`HRP-122`) : un module est un domaine de permissions
 * (`HRP-021`), et c'est celui que l'offre ouvre ou ferme.
 *
 * **Il n'importe aucun autre module.** La politique (`HRP-117`) ne lit ni
 * score ni salaire : elle **déclare** comment on s'en servira. La simulation
 * (`HRP-118`) les rapproche enfin, mais en **lecture seule et par la base**,
 * sans passer par les services de la performance ni des employés — elle
 * n'écrit rien et n'a donc aucun geste à leur emprunter (`CA-4`). C'est
 * `HRP-120` qui produira les recommandations, et c'est là que la
 * dépendance, si elle est nécessaire, se déclarera.
 *
 * **`HRP-122` y ajoute deux imports, et seulement ceux-là** : le moteur de
 * circuits (`HRP-067`, réutilisé pour la troisième fois après les congés et
 * les postes) et les notifications. Ni la performance ni les employés : le
 * circuit tranche des primes déjà calculées, et ne relit rien de ce qui les a
 * produites.
 */
@Module({
  imports: [WorkflowModule, NotificationModule],
  controllers: [
    PolitiquesPrimeController,
    BudgetsPrimeController,
    RecommandationsPrimeController,
    PlanificationPrimeController,
    CircuitPrimeController,
    VersementPrimeController,
    HistoriquePrimesController,
    MesPrimesController,
  ],
  providers: [
    PolitiquesPrimeService,
    SimulationPrimeService,
    BudgetsPrimeService,
    RecommandationsPrimeService,
    PlanificationPrimeService,
    CircuitPrimeService,
    VersementPrimeService,
  ],
  exports: [
    PolitiquesPrimeService,
    SimulationPrimeService,
    BudgetsPrimeService,
    RecommandationsPrimeService,
    CircuitPrimeService,
  ],
})
export class PrimesModule {}
