import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { HierarchyService } from './hierarchy.service';
import { MatriceService } from './matrice.service';
import { RolesController } from './roles.controller';
import { PermissionCatalogService } from './permission-catalog.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RolesService } from './roles.service';
import { ScopeService } from './scope.service';

/**
 * Modèle d'autorisation et son application à l'exécution.
 *
 * `HRP-016` modélise — catalogue, rôles, attributions, droits effectifs ;
 * `HRP-017` applique — portée, garde, extension Prisma. La garde et
 * l'intercepteur sont enregistrés **globalement** par `AppModule` : une garde
 * fournie par ce module ne s'appliquerait qu'à ses propres routes, ce qui est
 * l'inverse du refus par défaut.
 *
 * L'écran d'édition de la matrice est `HRP-098`.
 */
@Module({
  imports: [PrismaModule],
  controllers: [RolesController],
  providers: [
    PermissionCatalogService,
    RolesService,
    MatriceService,
    RoleAssignmentService,
    HierarchyService,
    ScopeService,
  ],
  exports: [
    PermissionCatalogService,
    RolesService,
    MatriceService,
    RoleAssignmentService,
    HierarchyService,
    ScopeService,
  ],
})
export class AuthzModule {}
