import { Module } from '@nestjs/common';
import { AuthzModule } from '../authz/authz.module';
import { AcquisitionWorker } from './acquisition.worker';
import { CalendrierCongeController } from './calendrier.controller';
import { CalendrierCongesService } from './calendrier.service';
import { DecompteEmployeController, MonDecompteController } from './decompte.controller';
import { DecompteCongesService } from './decompte.service';
import { DecisionCongesService } from './decision.service';
import { DemandeCongesService } from './demande.service';
import { DemandesCongeController, DemandesCongeEmployeController } from './demandes.controller';
import {
  CalendriersFeriesController,
  ReglesAcquisitionController,
  TypesCongeController,
} from './conges.controller';
import { PolitiqueCongesService } from './politique.service';
import { SoldeCongesService } from './solde.service';
import { CollecteurCongesReaffectation, ReaffectationValideurWorker } from './reaffectation.worker';
import { RappelsCongesWorker } from './rappels.worker';
import { ResolveurValideur } from './valideur.service';
import { FichiersModule } from '../fichiers/fichiers.module';
import { JustificatifsCongeController } from './justificatifs.controller';
import { WorkflowModule } from '../workflow/workflow.module';
import { MesSoldesController, SoldesEmployeController } from './soldes.controller';

/**
 * Congés (EP-03). Pour l'instant : la **politique** (HRP-056).
 *
 * Module à part dès la modélisation, et non un coin du module organisation :
 * les demandes (`HRP-061`), les soldes (`HRP-058`) et le calendrier d'équipe
 * (`HRP-064`) s'y ajouteront, et c'est ce module que l'offre active ou non —
 * un module est un domaine de permissions (`HRP-021`).
 *
 * Les endpoints CRUD de l'écran `CFG-LEA-001` (`HRP-057`) y vivent, un
 * contrôleur par racine d'URL : `@Controller` tient une racine, et la
 * convention d'API (`HRP-007`) veut une ressource par racine. Le service est
 * exporté parce que la structure le lit déjà — un site cite un calendrier.
 */
import { DelegationsCongeController } from './delegations.controller';
import { DelegationsService } from './delegation.service';
import { DelegationsWorker } from './delegations.worker';

@Module({
  // `AuthzModule` pour `ScopeService` : `LEA-REQ-002` lit le solde du
  // demandeur **sous la portée de `conges.solde.consulter`**, qui n'est pas
  // celle que la route déclare (`HRP-062`).
  // `WorkflowModule` : le moteur de circuits a quitté ce module avec
  // `HRP-106`, qui en est le second domaine — il n'avait jamais rien de
  // congés, et l'y laisser aurait fait dépendre les postes des absences.
  imports: [AuthzModule, FichiersModule, WorkflowModule],
  controllers: [
    TypesCongeController,
    ReglesAcquisitionController,
    CalendriersFeriesController,
    MesSoldesController,
    SoldesEmployeController,
    MonDecompteController,
    DecompteEmployeController,
    DemandesCongeController,
    DemandesCongeEmployeController,
    CalendrierCongeController,
    JustificatifsCongeController,
    DelegationsCongeController,
  ],
  providers: [
    PolitiqueCongesService,
    SoldeCongesService,
    DecompteCongesService,
    DemandeCongesService,
    DecisionCongesService,
    CalendrierCongesService,
    ResolveurValideur,
    DelegationsService,
    DelegationsWorker,
    CollecteurCongesReaffectation,
    AcquisitionWorker,
    ReaffectationValideurWorker,
    RappelsCongesWorker,
  ],
  // `SoldeCongesService` est exporté pour `HRP-061` : réserver, libérer et
  // consommer sont des conséquences d'une demande, et c'est le module des
  // demandes qui les déclenchera — jamais un second chemin d'écriture.
  // `DecompteCongesService` est exporté pour la même raison : `HRP-061`
  // décomptera la demande qu'il enregistre, et `HRP-064` les jours qu'il
  // affiche. Le décompte a **un seul auteur** (`RG-CON-03`).
  exports: [
    PolitiqueCongesService,
    SoldeCongesService,
    DecompteCongesService,
    DemandeCongesService,
    DecisionCongesService,
    ResolveurValideur,
    // Exporté pour `UsersModule` : la coupure d'un accès signale ce qu'elle
    // laisse en plan, sans le réaffecter (`HRP-025`, CA-5).
    CollecteurCongesReaffectation,
    ReaffectationValideurWorker,
    RappelsCongesWorker,
  ],
})
export class CongesModule {}
