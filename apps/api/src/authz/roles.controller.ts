import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  PERMISSIONS,
  dupliquerRoleSchema,
  majPermissionsSchema,
  type ApercuMatrice,
  type DupliquerRole,
  type MajPermissions,
  type MatriceRoles,
  type RoleMatrice,
} from '@hrp/shared';
import { z } from 'zod';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { MatriceService } from './matrice.service';
import { RequierePermission } from './permission.decorator';
import { RolesService } from './roles.service';

const idSchema = z.uuid();

/**
 * La matrice rôles × permissions (`HRP-098`, écran `CFG-ROL-001`).
 *
 * **Deux permissions et non une** (`HRP-024`, `HRP-034`, `HRP-077`) :
 * `administration.role.consulter` ouvre l'écran — l'Auditeur la détient et
 * doit pouvoir relire qui peut quoi —, `administration.role.configurer`
 * autorise à écrire. C'est ce qui rend la lecture seule possible sans la
 * bricoler à l'affichage.
 *
 * **L'aperçu est déclaré en lecture** et n'écrit rien (`HRP-078`) : il
 * annonce l'impact d'un changement à qui ne pourra peut-être pas
 * l'enregistrer, ce qui est exactement ce qu'on veut d'un aperçu.
 *
 * Un rôle d'une autre entreprise est **introuvable** (404), jamais refusé :
 * l'extension d'isolation a déjà filtré (`HRP-011`).
 */
@Controller('roles')
export class RolesController {
  constructor(
    private readonly matrice: MatriceService,
    private readonly roles: RolesService,
  ) {}

  /** La matrice entière : permissions par domaine, rôles en colonnes (`CA-1`). */
  @Get('matrice')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_ROLE_CONSULTER)
  async lireLaMatrice(): Promise<MatriceRoles> {
    return this.matrice.lire();
  }

  /** L'impact d'un changement, avant de l'enregistrer (`CA-5`). */
  @Post(':id/permissions/apercu')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.ADMINISTRATION_ROLE_CONSULTER)
  async apercu(
    @Param('id', zodPipe(idSchema)) roleId: string,
    @Body(zodPipe(majPermissionsSchema)) corps: MajPermissions,
  ): Promise<ApercuMatrice> {
    return this.matrice.apercu(roleId, corps);
  }

  /** Le jeu complet de permissions d'un rôle (`CA-3`, `CA-4`, `CA-7`). */
  @Patch(':id/permissions')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER)
  async modifier(
    @Param('id', zodPipe(idSchema)) roleId: string,
    @Body(zodPipe(majPermissionsSchema)) corps: MajPermissions,
  ): Promise<RoleMatrice> {
    return this.matrice.modifier(roleId, corps);
  }

  /** Dupliquer pour personnaliser — la réponse à `CA-2`. */
  @Post(':id/dupliquer')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER)
  async dupliquer(
    @Param('id', zodPipe(idSchema)) roleId: string,
    @Body(zodPipe(dupliquerRoleSchema)) corps: DupliquerRole,
  ): Promise<RoleMatrice> {
    return this.matrice.dupliquer(roleId, corps);
  }

  /**
   * Supprime un rôle personnalisé (`CA-8`).
   *
   * **204 sans corps** (`HRP-024`) : il n'y a rien à rendre d'une ressource
   * qui n'existe plus. Le refus d'un rôle encore attribué vit dans
   * `RolesService.supprimer`, qui est le seul chemin.
   */
  @Delete(':id')
  @HttpCode(204)
  @RequierePermission(PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER)
  async supprimer(@Param('id', zodPipe(idSchema)) roleId: string): Promise<void> {
    await this.roles.supprimer(roleId);
  }
}
