import { Module } from '@nestjs/common';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';

/**
 * Assistant de mise en route (HRP-048).
 *
 * Module à part, et volontairement **sans dépendance métier** : il ne crée ni
 * site, ni département, ni employé. Il regarde ce qui existe et dit ce qui
 * manque ; chaque étape renvoie vers l'écran qui sait faire (`CA-6`). Lui
 * donner la capacité d'écrire ferait un second chemin de création, avec ses
 * propres règles et ses propres oublis.
 */
@Module({
  controllers: [AssistantController],
  providers: [AssistantService],
  exports: [AssistantService],
})
export class AssistantModule {}
