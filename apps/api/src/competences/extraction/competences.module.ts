import { Module } from '@nestjs/common';
import { AuthzModule } from '../authz/authz.module';
import { DocumentsModule } from '../documents/documents.module';
import { EmployesModule } from '../employes/employes.module';
import { FichiersModule } from '../fichiers/fichiers.module';
import { NotificationModule } from '../notifications/notification.module';
import { CompetencesController } from './competences.controller';
import { CompetencesService } from './competences.service';
import { ExtractionCompetencesController } from './extraction/extraction.controller';
import { ExtractionCompetencesService } from './extraction/extraction.service';
import { ExtractionCompetencesWorker } from './extraction/extraction.worker';
import { FOURNISSEUR_EXTRACTION, FournisseurLexicalLocal } from './extraction/fournisseur';

/** Référentiel de compétences (`HRP-105`, `EXI-POS-03`). */
@Module({
  imports: [AuthzModule, EmployesModule, DocumentsModule, FichiersModule, NotificationModule],
  controllers: [CompetencesController, ExtractionCompetencesController],
  providers: [
    CompetencesService,
    // `HRP-130` — l'extraction assistée. Le fournisseur est **le seul**
    // point à changer pour en brancher un autre, une fois sa région et sa
    // politique de conservation validées.
    { provide: FOURNISSEUR_EXTRACTION, useClass: FournisseurLexicalLocal },
    ExtractionCompetencesService,
    ExtractionCompetencesWorker,
  ],
  exports: [CompetencesService, ExtractionCompetencesWorker],
})
export class CompetencesModule {}
