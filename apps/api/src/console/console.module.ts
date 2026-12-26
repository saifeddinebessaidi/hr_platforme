import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuthzModule } from '../authz/authz.module';
import { UsersModule } from '../users/users.module';
import { AbonnementService } from './abonnement.service';
import { AdministrateursConsoleService } from './administrateurs.service';
import { BasesConsoleController } from './bases.controller';
import { BasesConsoleService } from './bases.service';
import { CreationEntrepriseService } from './creation-entreprise.service';
import { EntreprisesConsoleController } from './entreprises.controller';
import { EntreprisesConsoleService } from './entreprises.service';

/**
 * Console d'exploitation de la plateforme (HRP-019 et suivants).
 *
 * Module **distinct** de l'application RH, et destiné à le rester : c'est ici
 * que vivront la création d'entreprise (`HRP-020`) et la suspension
 * (`HRP-021`). Les garder à part de l'administration d'entreprise évite la
 * confusion la plus coûteuse du produit — « administrer une entreprise » et
 * « administrer la plateforme » ne sont pas le même métier, et ne doivent pas
 * partager de code par commodité.
 */
@Module({
  // `PrismaModule` et `AuditModule` sont globaux : les réimporter ici
  // n'ajouterait rien qu'une ligne à maintenir.
  // `AuthModule` pour les sessions : suspendre une entreprise, c'est fermer
  // les siennes (`HRP-021`, CA-3).
  imports: [AuthModule, AuthzModule, UsersModule],
  controllers: [EntreprisesConsoleController, BasesConsoleController],
  providers: [
    EntreprisesConsoleService,
    CreationEntrepriseService,
    AbonnementService,
    AdministrateursConsoleService,
    BasesConsoleService,
  ],
  exports: [AbonnementService],
})
export class ConsoleModule {}
