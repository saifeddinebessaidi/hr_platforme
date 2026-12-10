import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { json } from 'express';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AssistantModule } from './assistant/assistant.module';
import { AuthModule } from './auth/auth.module';
import { RoutageBaseMiddleware } from './common/middleware/routage.middleware';
import { SessionMiddleware } from './auth/session.middleware';
import { IntegrationsModule } from './integrations/integrations.module';
import { JetonServiceMiddleware } from './integrations/jeton-service.middleware';
import { AuthzModule } from './authz/authz.module';
import { AuthzScopeInterceptor } from './authz/authz-scope.interceptor';
import { PermissionGuard } from './authz/permission.guard';
import { AuditModule } from './common/audit/audit.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { SecuriteMiddleware } from './common/middleware/securite.middleware';
import { LimiteDebitGuard } from './common/rate-limit/limite-debit.guard';
import { TraceMiddleware } from './common/middleware/trace.middleware';
import { TenantContextMiddleware } from './common/tenant/tenant-context.middleware';
import { CompetencesModule } from './competences/competences.module';
import { ConfidentialiteModule } from './confidentialite/confidentialite.module';
import { ConsoleModule } from './console/console.module';
import { EmployesModule } from './employes/employes.module';
import { DocumentsController } from './documents/documents.controller';
import { DocumentsModule } from './documents/documents.module';
import { FichiersModule } from './fichiers/fichiers.module';
import { ImportsController } from './imports/imports.controller';
import { ImportsModule } from './imports/imports.module';
import { HealthModule } from './health/health.module';
import { MailModule } from './mail/mail.module';
import { MoiModule } from './moi/moi.module';
import { NotificationModule } from './notifications/notification.module';
import { EmployeCourantGuard } from './moi/employe-courant.guard';
import { ChampsEmployeGuard } from './organisation/champs-employe.guard';
import { PerformanceModule } from './performance/performance.module';
import { CongesModule } from './conges/conges.module';
import { PostesModule } from './postes/postes.module';
import { PrimesModule } from './primes/primes.module';
import { ObjectifsModule } from './objectifs/objectifs.module';
import { WorkflowModule } from './workflow/workflow.module';
import { OrganisationModule } from './organisation/organisation.module';
import { PilotageModule } from './pilotage/pilotage.module';
import { PrismaModule } from './prisma/prisma.module';
import { RapportsModule } from './rapports/rapports.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    PrismaModule,
    AuditModule,
    AuthModule,
    AuthzModule,
    MailModule,
    MoiModule,
    NotificationModule,
    OrganisationModule,
    WorkflowModule,
    CongesModule,
    PostesModule,
    PrimesModule,
    ObjectifsModule,
    EmployesModule,
    PerformanceModule,
    PilotageModule,
    RapportsModule,
    CompetencesModule,
    ConfidentialiteModule,
    FichiersModule,
    DocumentsModule,
    ImportsModule,
    AssistantModule,
    IntegrationsModule,
    ConsoleModule,
    UsersModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    // Garde **globale**, et c'est tout l'intérêt : une garde qu'il faut penser
    // à poser ne protège que ce à quoi on a pensé. Sans décorateur, l'endpoint
    // est refusé (HRP-017, CA-1).
    { provide: APP_GUARD, useClass: PermissionGuard },
    // Après la garde : il ouvre, pour la durée du handler, la portée qu'elle
    // vient de calculer. L'extension Prisma la lit de là.
    { provide: APP_INTERCEPTOR, useClass: AuthzScopeInterceptor },
    // Liste blanche des champs modifiables par l'employé (HRP-035). Globale
    // pour la même raison que la précédente, même si elle ne tranche que les
    // routes marquées `@ModificationParEmploye()` : une garde de sécurité
    // qu'il faut penser à poser protège ce à quoi on a pensé, pas le reste.
    { provide: APP_GUARD, useClass: ChampsEmployeGuard },
    // `RG-SEC-02` — l'identité de l'employé vient de la session sous `moi/`,
    // jamais d'un paramètre (`HRP-068`). Globale pour la même raison que les
    // deux précédentes : une règle de forme doit valoir pour les endpoints
    // qu'on ajoutera, pas seulement pour ceux auxquels on a pensé.
    { provide: APP_GUARD, useClass: EmployeCourantGuard },
    // Limitation de débit des endpoints sensibles (`HRP-101`, `CA-6`).
    // **En dernier**, et l'ordre est le fond de l'affaire : un appel refusé
    // faute de droit ne doit pas consommer le quota de l'acteur, sinon
    // épuiser le quota de quelqu'un d'autre ne demanderait qu'une rafale
    // d'appels interdits.
    { provide: APP_GUARD, useClass: LimiteDebitGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Ordre significatif, et seul ordre correct :
    //  0. en-têtes de sécurité — avant tout ce qui peut répondre (HRP-101) ;
    //  1. corrélation — pour que tout le reste soit journalisable (HRP-008) ;
    //  1b. routage — la base de l'entreprise nommée, où vit sa session (HRP-136) ;
    //  2. session — elle seule détermine l'acteur, et donc le tenant (HRP-013) ;
    //  2b. jeton de service — l'autre façon de dire qui appelle (HRP-134) ;
    //      il efface l'acteur du cookie et donne, lui aussi, le tenant ;
    //  3. isolation — elle ouvre la portée à partir de cet acteur (HRP-011).
    //
    // Inverser 2 et 3 reviendrait à ouvrir la portée avant de savoir qui
    // appelle : aucune requête authentifiée ne serait filtrée. Et placer les
    // en-têtes ailleurs qu'en premier les ferait manquer à toute réponse
    // émise avant eux — un corps trop volumineux, une route inconnue.
    consumer
      .apply(
        SecuriteMiddleware,
        TraceMiddleware,
        RoutageBaseMiddleware,
        SessionMiddleware,
        JetonServiceMiddleware,
        TenantContextMiddleware,
      )
      .forRoutes('*path');

    // Un dépôt de document (`HRP-045`) comme un fichier d'import (`HRP-047`)
    // portent leur contenu en base64 : la limite par défaut d'Express —
    // 100 ko — les refuserait. Elle est relevée **sur ce
    // seul contrôleur**, et non globalement : un corps de 16 Mo accepté
    // partout ferait de chaque endpoint une porte à saturer.
    //
    // Le plafond laisse la place à l'encodage, qui gonfle d'un tiers le
    // maximum de 10 Mo posé par `HRP-044`.
    consumer.apply(json({ limit: '16mb' })).forRoutes(DocumentsController, ImportsController);
  }
}
