import { Module } from '@nestjs/common';
import { EmployesModule } from '../employes/employes.module';
import { UsersModule } from '../users/users.module';
import { CorrespondancesService } from './correspondances.service';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';

/**
 * Import en masse des employés (HRP-047).
 *
 * Module à part du domaine employés : il n'ajoute aucune règle au dossier, il
 * en applique les règles **en lot**. Il importe `UsersModule` pour les
 * invitations (`CA-7`), qui ne sont pas une affaire de dossier.
 */
@Module({
  imports: [UsersModule, EmployesModule],
  controllers: [ImportsController],
  providers: [ImportsService, CorrespondancesService],
  exports: [ImportsService],
})
export class ImportsModule {}
