import { Module } from '@nestjs/common';
import { AccesEvaluationService } from './acces-evaluation.service';
import {
  CalibrationController,
  MesCalibrationsController,
  ParametresEvaluationController,
  ValidationsEvaluationController,
} from './calibration.controller';
import { CalibrationService } from './calibration.service';
import { CampagneController } from './campagne.controller';
import { CampagneService } from './campagne.service';
import { DetailEvaluationService } from './detail.service';
import { EntretienService } from './entretien.service';
import { EvaluationController } from './evaluation.controller';
import { EvaluationService } from './evaluation.service';
import { FinalisationService } from './finalisation.service';
import { HistoriquePerformanceController } from './historique.controller';
import { HistoriquePerformanceService } from './historique.service';
import { ModeleEvaluationController } from './modele.controller';
import { ModeleEvaluationService } from './modele.service';
import { MonEvaluationService } from './mon-evaluation.service';
import { RappelsEvaluationWorker } from './rappels.worker';
import { ReaffectationEvaluationsService } from './reaffectation.service';
import { ReouvertureService } from './reouverture.service';
import { SaisieEvaluationService } from './saisie.service';
import { ScoreService } from './score.service';
import { SuiviCampagneService } from './suivi.service';
import { ValidationN2Service } from './validation-n2.service';

/**
 * Performance — évaluations (EP-05).
 *
 * Le service a précédé son contrôleur (`HRP-075`), comme celui des dossiers
 * (`HRP-036`) et celui de la politique de congés (`HRP-056`) : les endpoints
 * sont arrivés avec l'écran `PERF-TPL-001` (`HRP-077`), et la campagne qui
 * s'y adosse arrive avec `HRP-078`.
 */
@Module({
  controllers: [
    ModeleEvaluationController,
    CampagneController,
    EvaluationController,
    HistoriquePerformanceController,
    // `HRP-135` — validation N+2 et calibration.
    ParametresEvaluationController,
    ValidationsEvaluationController,
    CalibrationController,
    MesCalibrationsController,
  ],
  providers: [
    AccesEvaluationService,
    ModeleEvaluationService,
    CampagneService,
    SuiviCampagneService,
    HistoriquePerformanceService,
    EvaluationService,
    ScoreService,
    SaisieEvaluationService,
    DetailEvaluationService,
    EntretienService,
    MonEvaluationService,
    FinalisationService,
    ReouvertureService,
    ReaffectationEvaluationsService,
    ValidationN2Service,
    CalibrationService,
    // `HRP-093` — la tâche quotidienne de rappel. Aucun contrôleur : elle ne
    // s'appelle pas, elle s'exécute (`HRP-058`, `HRP-066`, même arbitrage).
    RappelsEvaluationWorker,
  ],
  exports: [
    ModeleEvaluationService,
    CampagneService,
    EvaluationService,
    ScoreService,
    SaisieEvaluationService,
    FinalisationService,
    ReouvertureService,
    // Exporté pour `MoiModule` : l'écran de l'évalué vit sous `/moi/`
    // (`HRP-068`), mais la règle est celle du domaine performance.
    MonEvaluationService,
    // Exporté pour `MoiModule` : `CA-4` montre les actions en retard sur le
    // tableau de bord de leur responsable.
    EntretienService,
    // Exporté pour `MoiModule` : `/moi/performance/historique` est la même
    // lecture que celle de la fiche, vue par l'évalué (`HRP-094`).
    HistoriquePerformanceService,
    // Exporté pour `EmployesModule`, qui l'abonne aux mouvements de dossier
    // (`HRP-088`). Le sens de la dépendance est celui du découpage : les
    // dossiers ne connaissent pas `RG-EVA-07`, c'est la performance qui
    // écoute.
    ReaffectationEvaluationsService,
    // Exporté pour `PilotageModule` : le centre d'actions RH lit le retard
    // des évaluateurs tel que le suivi le compte, sans le recalculer.
    SuiviCampagneService,
  ],
})
export class PerformanceModule {}
