import { Global, Module } from '@nestjs/common';
import { AuthzModule } from '../../authz/authz.module';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

/**
 * Journal d'audit (HRP-026).
 *
 * `@Global` comme `PrismaModule`, et pour la même raison : à peu près chaque
 * module métier à venir consigne quelque chose. L'alternative serait un
 * `imports: [AuditModule]` répété dans quarante modules, dont l'oubli se
 * traduirait par une trace manquante — c'est-à-dire par le défaut que ce
 * ticket existe pour empêcher.
 */
@Global()
@Module({
  imports: [AuthzModule],
  controllers: [AuditController],
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
