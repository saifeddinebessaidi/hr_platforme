import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  changerRolesSchema,
  changerStatutUtilisateurSchema,
  idUtilisateurSchema,
  utilisateursQuerySchema,
  type ChangerRolesInput,
  type ChangerStatutUtilisateurInput,
  type Paginated,
  type ResultatChangementStatut,
  type RoleAttribuable,
  type UtilisateurAdmin,
  type UtilisateursQuery,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { UtilisateursService, type ActeurAdministration } from './utilisateurs.service';

/**
 * Administration des comptes d'une entreprise (HRP-024, écran `PLT-USR-001`).
 *
 * Quatre permissions distinctes, et non une seule « administration des
 * utilisateurs » : consulter l'annuaire des comptes, changer des rôles et
 * couper un accès n'engagent pas la même chose, et un client doit pouvoir
 * confier l'une sans les autres. Le découpage vient du catalogue
 * (`HRP-016`), pas d'une décision prise ici.
 *
 * Aucun identifiant d'entreprise n'est accepté en paramètre : la portée vient
 * de la session (`HRP-011`). Un compte d'une autre entreprise est donc
 * introuvable, et répond **404** — jamais 403, qui révélerait son existence.
 */
@Controller('utilisateurs')
export class UtilisateursController {
  constructor(private readonly utilisateurs: UtilisateursService) {}

  /** Liste paginée, avec recherche et filtres par statut et par rôle (`CA-1`). */
  @Get()
  @RequierePermission(PERMISSIONS.ADMINISTRATION_UTILISATEUR_CONSULTER)
  async lister(
    @Query(zodPipe(utilisateursQuerySchema)) query: UtilisateursQuery,
  ): Promise<Paginated<UtilisateurAdmin>> {
    return this.utilisateurs.lister(query);
  }

  /**
   * Les rôles attribuables, ceux créés par l'entreprise compris (`HRP-098`).
   *
   * Sous la permission de cet écran et non celle de la matrice : attribuer un
   * rôle demande son nom et ses portées, pas ce qu'il permet.
   */
  @Get('roles')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_UTILISATEUR_CONSULTER)
  async roles(): Promise<RoleAttribuable[]> {
    return this.utilisateurs.rolesAttribuables();
  }

  /**
   * Remplace le jeu de rôles d'un compte (`CA-2`, `CA-4`).
   *
   * `administration.utilisateur.modifier` et non `administration.role.configurer` :
   * attribuer un rôle existant à quelqu'un et **redéfinir ce que ce rôle
   * permet** (`HRP-098`) sont deux pouvoirs d'ampleur très différente.
   */
  @Patch(':id/roles')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_UTILISATEUR_MODIFIER)
  async changerRoles(
    @Param('id', zodPipe(idUtilisateurSchema)) id: string,
    @Body(zodPipe(changerRolesSchema)) body: ChangerRolesInput,
    @Req() request: Request,
  ): Promise<UtilisateurAdmin> {
    return this.utilisateurs.changerRoles(id, body, acteurDe(request));
  }

  /**
   * Active ou désactive un compte (`HRP-024` CA-3, `HRP-025`).
   *
   * La réponse ne rend pas que le compte : elle nomme **ce qu'il laisse en
   * plan** (`HRP-025`, CA-5). Une demande dont il était le valideur ne
   * disparaît pas avec son accès, et l'administrateur doit l'apprendre au
   * moment où il coupe — pas la semaine suivante, par la personne qui attend.
   */
  @Patch(':id/statut')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_UTILISATEUR_DESACTIVER)
  async changerStatut(
    @Param('id', zodPipe(idUtilisateurSchema)) id: string,
    @Body(zodPipe(changerStatutUtilisateurSchema)) body: ChangerStatutUtilisateurInput,
    @Req() request: Request,
  ): Promise<ResultatChangementStatut<UtilisateurAdmin>> {
    return this.utilisateurs.changerStatut(id, body.statut, acteurDe(request), body.motif);
  }

  /**
   * Déclenche une réinitialisation de mot de passe (`CA-5`).
   *
   * `204` et un corps vide : il n'y a rien à rendre, et surtout rien à
   * **montrer**. Un mot de passe provisoire renvoyé ici serait un accès de
   * l'administrateur au compte de son collègue.
   */
  @Post(':id/reinitialiser-mot-de-passe')
  @HttpCode(204)
  @RequierePermission(PERMISSIONS.ADMINISTRATION_UTILISATEUR_MODIFIER)
  async reinitialiser(
    @Param('id', zodPipe(idUtilisateurSchema)) id: string,
    @Req() request: Request,
  ): Promise<void> {
    await this.utilisateurs.forcerReinitialisation(id, acteurDe(request));
  }
}

/**
 * Acteur de l'opération, tiré de la session.
 *
 * Les rôles sont passés explicitement au journal : ils répondent à « à quel
 * titre cette personne a-t-elle agi ce jour-là », et un rôle retiré depuis
 * réécrirait la réponse (`HRP-026`).
 */
function acteurDe(request: Request): ActeurAdministration {
  return {
    userId: request.auth?.userId ?? '',
    roles: request.auth?.roles ?? [],
  };
}
