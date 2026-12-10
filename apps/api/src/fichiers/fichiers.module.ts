import { Module } from '@nestjs/common';
import { FichiersController } from './fichiers.controller';
import { FichiersService } from './fichiers.service';
import { LiensFichiers } from './liens-fichiers.service';

/**
 * Socle de stockage de fichiers (HRP-044).
 *
 * Module à part, et non un coin du module employés : les justificatifs de
 * congé (`HRP-061`) et les imports (`HRP-047`) y déposent aussi, et les y
 * faire passer par le domaine employés obligerait chaque module à l'importer
 * pour un service d'infrastructure.
 */
@Module({
  controllers: [FichiersController],
  providers: [FichiersService, LiensFichiers],
  exports: [FichiersService, LiensFichiers],
})
export class FichiersModule {}
