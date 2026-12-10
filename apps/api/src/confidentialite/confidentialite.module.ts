import { Module } from '@nestjs/common';
import { FichiersModule } from '../fichiers/fichiers.module';
import { ConfidentialiteController, DonneesEmployeController } from './confidentialite.controller';
import { AnonymisationService } from './anonymisation.service';
import { DemandesService } from './demandes.service';
import { ExportPersonnelService } from './export-personnel.service';
import { RetentionService } from './retention.service';
import { RetentionWorker } from './retention.worker';

/**
 * Données et confidentialité (`HRP-099`, écran `CFG-PRV-001`).
 *
 * Le module dépend des **fichiers** et de rien d'autre du domaine : l'export
 * passe par le stockage chiffré de `HRP-044`, et l'anonymisation comme la
 * rétention écrivent directement, chacune sous la porte de purge qui la
 * concerne. Lui faire importer les congés, les évaluations et les documents
 * pour appeler leurs services aurait créé des dépendances croisées pour des
 * suppressions que le schéma décrit déjà par ses cascades.
 */
@Module({
  imports: [FichiersModule],
  controllers: [ConfidentialiteController, DonneesEmployeController],
  providers: [
    RetentionService,
    RetentionWorker,
    AnonymisationService,
    DemandesService,
    ExportPersonnelService,
  ],
  exports: [RetentionService, AnonymisationService],
})
export class ConfidentialiteModule {}
