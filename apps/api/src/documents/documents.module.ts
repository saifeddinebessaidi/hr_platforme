import { EmployesModule } from '../employes/employes.module';
import { Module } from '@nestjs/common';
import { AuthzModule } from '../authz/authz.module';
import { FichiersModule } from '../fichiers/fichiers.module';
import { NotificationModule } from '../notifications/notification.module';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { RappelsWorker } from './rappels.worker';

/**
 * Documents du dossier employé (HRP-045).
 *
 * Module à part du socle de stockage (`HRP-044`) : celui-ci sait chiffrer et
 * ranger, celui-là sait **qui a le droit de voir quoi**. Les mêler ferait du
 * socle le dépositaire de règles RH qu'il n'a pas à connaître — et que les
 * congés (`HRP-061`) n'ont pas les mêmes.
 */
@Module({
  imports: [FichiersModule, AuthzModule, NotificationModule, EmployesModule],
  controllers: [DocumentsController],
  providers: [DocumentsService, RappelsWorker],
  exports: [DocumentsService, RappelsWorker],
})
export class DocumentsModule {}
