import { Module } from '@nestjs/common';
import { NotificationModule } from '../notifications/notification.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { AppelServiceInterceptor } from './appel-service.interceptor';
import { ElementsPaieService } from './elements-paie.service';
import {
  JetonsServiceController,
  PaieController,
  ServicePaieController,
} from './integrations.controller';
import { JetonServiceMiddleware } from './jeton-service.middleware';
import { JetonsServiceService } from './jetons-service.service';

/**
 * Intégration paie et SIRH (`HRP-134`). Le module **lit** les congés et les
 * primes sans dépendre de leurs modules : il lit leurs tables par le client
 * filtré, comme le reporting (`HRP-095`), et ne leur demande aucun geste.
 */
@Module({
  imports: [NotificationModule, WorkflowModule],
  controllers: [JetonsServiceController, PaieController, ServicePaieController],
  providers: [
    JetonsServiceService,
    ElementsPaieService,
    AppelServiceInterceptor,
    JetonServiceMiddleware,
  ],
  exports: [JetonsServiceService],
})
export class IntegrationsModule {}
