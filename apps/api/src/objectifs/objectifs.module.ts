import { Module } from '@nestjs/common';
import { CompetencesModule } from '../competences/competences.module';
import { EmployesModule } from '../employes/employes.module';
import { NotificationModule } from '../notifications/notification.module';
import { JalonsEchusWorker } from './jalons.worker';
import { ObjectifsController } from './objectifs.controller';
import { ObjectifsService } from './objectifs.service';

/**
 * Objectifs et plans de développement (HRP-126, `EXI-PER-10`).
 *
 * Un module à part et non une pièce de `PerformanceModule` : l'objectif
 * **ne lit ni n'écrit une note** — son intégration au score est hors
 * périmètre —, et il dépend du référentiel de compétences (`CA-5`), ce que
 * la performance n'a pas à porter. Il lit l'évaluation par la fonction pure
 * d'accès (`ouEvaluationLisible`), sans importer le module.
 */
@Module({
  imports: [CompetencesModule, EmployesModule, NotificationModule],
  controllers: [ObjectifsController],
  providers: [ObjectifsService, JalonsEchusWorker],
  exports: [ObjectifsService],
})
export class ObjectifsModule {}
