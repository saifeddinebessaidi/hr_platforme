import { Module } from '@nestjs/common';
import { AuthzModule } from '../authz/authz.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { CompositionService } from './composition.service';
import { ExecutionsRapportWorker } from './generateur/executions-rapport.worker';
import {
  ExportRapportsComposesController,
  GenerateurEquipeController,
  GenerateurRhController,
  GestionRapportsComposesController,
} from './generateur/generateur.controller';
import { GenerateurRapportsService } from './generateur/generateur.service';
import { RapportsComposesService } from './generateur/rapports-composes.service';
import { IndicateursService } from './indicateurs.service';
import { PlanificationsController } from './planification/planifications.controller';
import { PlanificationsService } from './planification/planifications.service';
import { RapportsPlanifiesWorker } from './planification/rapports-planifies.worker';
import { RapportsController, RapportsEquipeController } from './rapports.controller';
import { FOURNISSEUR_SYNTHESE, RedactionLocaleParGabarits } from './synthese/fournisseur';
import { SyntheseRapportsController } from './synthese/synthese.controller';
import { SyntheseRapportsService } from './synthese/synthese.service';

/**
 * Reporting (EP-06) — le socle (`HRP-095`).
 *
 * Le service est exporté : le tableau de bord (`HRP-096`), le détail de
 * rapport (`HRP-097`) et le générateur (`HRP-132`) lisent le **même**
 * moteur, ce qui est la forme que prend `RG-REP-01` dans le code.
 */
@Module({
  imports: [AuthzModule, WorkflowModule],
  controllers: [
    // Avant `RapportsController` : ses routes littérales ne doivent pas
    // passer derrière un paramètre (`HRP-096`, même précaution).
    SyntheseRapportsController,
    // `HRP-132` — la lecture d'abord : ses routes littérales (`catalogue`,
    // `estimer`, `executions/:id`) passent avant le `:id` de la gestion.
    GenerateurRhController,
    GenerateurEquipeController,
    GestionRapportsComposesController,
    ExportRapportsComposesController,
    RapportsController,
    RapportsEquipeController,
    PlanificationsController,
  ],
  providers: [
    IndicateursService,
    CompositionService,
    PlanificationsService,
    RapportsPlanifiesWorker,
    // `HRP-131` — le seul rédacteur livré est local : aucun modèle extérieur.
    { provide: FOURNISSEUR_SYNTHESE, useClass: RedactionLocaleParGabarits },
    SyntheseRapportsService,
    GenerateurRapportsService,
    RapportsComposesService,
    ExecutionsRapportWorker,
  ],
  exports: [IndicateursService, CompositionService, RapportsPlanifiesWorker],
})
export class RapportsModule {}
