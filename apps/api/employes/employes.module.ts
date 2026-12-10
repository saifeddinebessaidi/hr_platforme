import { AuthzModule } from '../authz/authz.module';
import { Module } from '@nestjs/common';
import { ConsoleModule } from '../console/console.module';
import { NotificationModule } from '../notifications/notification.module';
import { PerformanceModule } from '../performance/performance.module';
import { ReaffectationEvaluationsService } from '../performance/reaffectation.service';
import { OrganisationModule } from '../organisation/organisation.module';
import { UsersModule } from '../users/users.module';
import { AnnuaireController } from './annuaire.controller';
import { AnnuaireService } from './annuaire.service';
import { EffetsWorker } from './effets.worker';
import { EmployesController } from './employes.controller';
import { ChangementsDossierController } from './changements.controller';
import { ChangementsDossierService } from './changements.service';
import { WorkflowModule } from '../workflow/workflow.module';
import { OrganigrammeController } from './organigramme.controller';
import { OrganigrammeExportService } from './export-organigramme/organigramme-export.service';
import { OrganigrammeService } from './organigramme.service';
import { HistoriqueService } from './historique.service';
import { ChecklistController } from './checklist.controller';
import { ChecklistService } from './checklist.service';
import { ChecklistsWorker } from './checklists.worker';
import { DepartsWorker } from './departs.worker';
import { RelationDossierService } from './relation-dossier.service';
import { EmployesService } from './employes.service';
import { PostesModule } from '../postes/postes.module';
import { RecrutementService } from '../postes/recrutement.service';
import { ABONNES_DOSSIER, EvenementsDossierService } from './evenements';

/**
 * Dossiers employés (HRP-036).
 *
 * Le service a précédé son contrôleur : il est consommé sans passer par HTTP
 * — le plafond d'effectif (`HRP-021`), la tâche des départs (`HRP-038`), et
 * demain l'import CSV (`HRP-047`) comme l'organigramme (`HRP-050`). Les
 * endpoints de l'écran `EMP-PRO-002` sont arrivés avec `HRP-039`.
 *
 * Il importe `ConsoleModule` pour `AbonnementService` : la limite d'effectif
 * appartient au contrat d'abonnement, pas au domaine employés. L'y recopier
 * donnerait deux plafonds qui finiraient par différer. Et `UsersModule` pour
 * `DesactivationService`, par lequel passe la coupure d'accès d'un départ
 * (`HRP-038`) — point d'ancrage unique de `HRP-025`, plutôt qu'un second
 * chemin qui oublierait la moitié des effets.
 *
 * Et `OrganisationModule` pour `ChampsService` : les champs personnalisés
 * sont déclarés là-bas (`HRP-035`) et validés ici à chaque écriture d'un
 * dossier. Le sens de la dépendance est le bon — la structure est lue par les
 * dossiers, jamais l'inverse.
 *
 * Et `PerformanceModule` pour l'abonné de `HRP-088` : un changement de
 * manager réaffecte les évaluations en cours, et un départ les annule. Le
 * sens de la dépendance est celui du découpage — les dossiers disent ce qui
 * est arrivé, `RG-EVA-07` vit chez la performance, qui écoute. L'inverse
 * aurait fermé le cycle.
 *
 * Et `NotificationModule` pour les checklists (`HRP-055`) : un rappel de
 * tâche échue et l'avis de clôture passent par le canal commun de
 * `HRP-028`, jamais par un second mécanisme d'envoi.
 */
@Module({
  imports: [
    ConsoleModule,
    UsersModule,
    OrganisationModule,
    NotificationModule,
    PerformanceModule,
    // `RecrutementService` (HRP-115) : le dossier créé depuis une demande de
    // poste lui est rattaché **dans la transaction de sa création**. Le sens
    // de la dépendance est celui du découpage — les postes ne connaissent
    // pas les dossiers, les dossiers annoncent (`HRP-088`).
    PostesModule,
    // `RelationDossierService` (HRP-105) remonte la hiérarchie pour savoir si
    // l'appelant est le manager direct du dossier.
    AuthzModule,
    // `PopulationService` : les approbateurs d'un changement à quatre yeux.
    WorkflowModule,
  ],
  controllers: [
    // Avant `EmployesController` : `/employes/:id` capterait sinon
    // `/employes/changements`.
    ChangementsDossierController,
    EmployesController,
    AnnuaireController,
    OrganigrammeController,
    ChecklistController,
  ],
  providers: [
    EmployesService,
    ChangementsDossierService,
    EvenementsDossierService,
    // Le jeton existe depuis `HRP-088` et se remplit ici, sans que le
    // diffuseur connaisse le domaine (`HRP-025`, même fabrique). Les primes
    // s'y ajouteront le jour où elles suivront les mutations.
    {
      provide: ABONNES_DOSSIER,
      useFactory: (performance: ReaffectationEvaluationsService, postes: RecrutementService) => [
        performance,
        postes,
      ],
      inject: [ReaffectationEvaluationsService, RecrutementService],
    },
    DepartsWorker,
    AnnuaireService,
    HistoriqueService,
    EffetsWorker,
    OrganigrammeService,
    OrganigrammeExportService,
    ChecklistService,
    ChecklistsWorker,
    RelationDossierService,
  ],
  exports: [
    EmployesService,
    // Lu par le centre d'actions RH : `enAttente()`.
    ChangementsDossierService,
    DepartsWorker,
    HistoriqueService,
    EffetsWorker,
    ChecklistService,
    ChecklistsWorker,
    // « À quel titre j'ouvre ce dossier » sert aux documents (`HRP-045`) et
    // aux compétences (`HRP-105`) : une seule définition, exportée.
    RelationDossierService,
  ],
})
export class EmployesModule {}
