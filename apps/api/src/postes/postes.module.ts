import { Module } from '@nestjs/common';
import { AuthzModule } from '../authz/authz.module';
import { NotificationModule } from '../notifications/notification.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { CandidatsInternesService } from './candidats.service';
import { CandidatureInterneService } from './candidature.service';
import { CorrespondanceController } from './correspondance.controller';
import { CorrespondanceService } from './correspondance.service';
import { ModelesPosteController } from './modeles.controller';
import { ModelesPosteService } from './modeles.service';
import { InformationManagerWorker } from './information-manager.worker';
import { MobiliteController } from './mobilite.controller';
import { PublicationsController } from './publications.controller';
import { PublicationsService } from './publications.service';
import { MobiliteService } from './mobilite.service';
import { DemandesPosteController } from './postes.controller';
import { PostesService } from './postes.service';
import { RecrutementService } from './recrutement.service';

/**
 * Postes et mobilité interne (EP-07).
 *
 * Pour l'instant : la **demande de poste et son circuit** (`HRP-106`) et le
 * **catalogue de fiches de poste** (`HRP-109`), dont la demande copie le
 * contenu plutôt que de le référencer, et le **moteur de correspondance
 * interne** (`HRP-110`), dont `HRP-111` livrera l'écran. Les candidatures
 * internes (`HRP-112`), le suivi de publication externe (`HRP-114`) et la
 * clôture « pourvu » (`HRP-115`) s'y sont ajoutés — un module est un domaine
 * de permissions (`HRP-021`), et c'est celui que l'offre ouvre ou ferme.
 *
 * `RecrutementService` y est fourni **et exporté** : il est l'abonné du
 * domaine aux mouvements de dossier (`ABONNES_DOSSIER`, `HRP-088`), que
 * `EmployesModule` branche. Le sens de la dépendance reste celui du
 * découpage — `EmployesModule` importe `PostesModule`, jamais l'inverse.
 *
 * Il importe le **moteur de circuits** et non le module des congés : le
 * moteur en est sorti avec ce ticket, parce qu'une approbation de poste n'a
 * rien à demander au domaine des absences (`HRP-105`, même arbitrage).
 */
@Module({
  // `AuthzModule` pour `HierarchyService` : la lecture compose le périmètre
  // de la portée **et** la relation, que la portée ne peut pas contenir.
  imports: [AuthzModule, WorkflowModule, NotificationModule],
  controllers: [
    DemandesPosteController,
    ModelesPosteController,
    CorrespondanceController,
    MobiliteController,
    PublicationsController,
  ],
  providers: [
    PostesService,
    ModelesPosteService,
    CandidatsInternesService,
    CorrespondanceService,
    CandidatureInterneService,
    MobiliteService,
    PublicationsService,
    RecrutementService,
    InformationManagerWorker,
  ],
  exports: [
    PostesService,
    ModelesPosteService,
    CandidatsInternesService,
    CorrespondanceService,
    CandidatureInterneService,
    MobiliteService,
    PublicationsService,
    RecrutementService,
  ],
})
export class PostesModule {}
