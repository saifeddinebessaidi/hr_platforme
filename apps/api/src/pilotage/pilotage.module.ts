import { Module } from '@nestjs/common';
import { EmployesModule } from '../employes/employes.module';
import { PerformanceModule } from '../performance/performance.module';
import { ActionsPilotageController } from './actions.controller';
import { ActionsPilotageService } from './actions.service';

/**
 * Pilotage quotidien des RH — « à traiter aujourd'hui ».
 *
 * Le module **lit** et ne possède rien : chaque domaine garde ses règles, ses
 * gestes et ses écrans ; ici on range ce qu'ils disent déjà.
 */
@Module({
  imports: [PerformanceModule, EmployesModule],
  controllers: [ActionsPilotageController],
  providers: [ActionsPilotageService],
})
export class PilotageModule {}
