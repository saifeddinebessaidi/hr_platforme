import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  PERMISSIONS,
  changerOffreSchema,
  changerStatutSchema,
  consoleEntreprisesQuerySchema,
  creerEntrepriseSchema,
  designerAdministrateurSchema,
  idEntrepriseSchema,
  idUtilisateurSchema,
  retirerAdministrateurSchema,
  type AdministrateurEntreprise,
  type ChangerOffreInput,
  type ChangerStatutInput,
  type ConsoleEntreprisesQuery,
  type CreerEntrepriseInput,
  type DesignerAdministrateurInput,
  type EntrepriseConsole,
  type EntrepriseCreee,
  type EntrepriseFiche,
  type Paginated,
  type RetirerAdministrateurInput,
  type SyntheseConsole,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { AbonnementService } from './abonnement.service';
import { AdministrateursConsoleService } from './administrateurs.service';
import { CreationEntrepriseService } from './creation-entreprise.service';
import { EntreprisesConsoleService } from './entreprises.service';

/**
 * Console opérateur — entreprises clientes (HRP-019, écran `OPS-CMP-001`).
 *
 * Hors de l'application RH, et pas seulement par son URL : la permission
 * exigée appartient au domaine `plateforme`, que seul le rôle Opérateur
 * détient et seulement en portée `PLATEFORME`. Un Administrateur entreprise,
 * si large que soit sa portée dans son entreprise, ne la détient pas — d'où le
 * 403 de `CA-2`, qui n'est pas un cas particulier codé ici mais la
 * conséquence du catalogue.
 *
 * Symétriquement, l'opérateur n'a aucune portée tenant ouverte : toute requête
 * qu'il tenterait sur une table RH échouerait avant d'atteindre la base
 * (`HRP-022`).
 */
@Controller('console/entreprises')
export class EntreprisesConsoleController {
  constructor(
    private readonly entreprises: EntreprisesConsoleService,
    private readonly creation: CreationEntrepriseService,
    private readonly abonnements: AbonnementService,
    private readonly administrateurs: AdministrateursConsoleService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Liste paginée des entreprises, avec recherche et filtre d'état (`CA-1`,
   * `CA-3`).
   *
   * Aucune donnée RH n'y figure (`CA-4`) : le contrat `EntrepriseConsole` est
   * figé dans `@hrp/shared`, et le test d'intégration compare les clés de la
   * réponse à cette liste plutôt qu'à sa propre idée de ce qu'elle contient.
   */
  @Get()
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE)
  async lister(
    @Query(zodPipe(consoleEntreprisesQuerySchema)) query: ConsoleEntreprisesQuery,
    @Req() request: Request,
  ): Promise<Paginated<EntrepriseConsole>> {
    const page = await this.entreprises.lister(query);

    // L'accès à la console est journalisé : c'est le seul endroit depuis
    // lequel l'éditeur regarde ses clients, et un regard non tracé est
    // exactement ce que le cloisonnement de `HRP-022` promet d'éviter.
    //
    // `tenantId: null` — l'acte est un acte de plateforme, il n'appartient au
    // journal d'aucune entreprise. Détaché, et sans l'attendre : la trace ne
    // doit pas faire payer l'affichage.
    void this.audit.consignerDetache({
      resourceType: AUDIT_RESOURCES.ENTREPRISE,
      action: AUDIT_ACTIONS.CONSULTER,
      tenantId: null,
      // Les rôles sont passés explicitement : le contexte d'audit les tire de
      // la portée tenant (`HRP-026`), qu'un opérateur n'a pas. Sans cela, la
      // trace ne dirait pas **à quel titre** l'acte a eu lieu — ce qui est la
      // question qu'on pose à un journal d'audit des mois plus tard.
      actorRoles: request.auth?.roles,
      // Les critères, pas leurs valeurs : « on a cherché par nom », jamais le
      // nom cherché — un terme de recherche désigne un client (HRP-008).
      after: {
        criteres: [...(query.recherche ? ['recherche'] : []), ...(query.statut ? ['statut'] : [])],
        resultats: page.total,
      },
    });

    return page;
  }

  /** Chiffres d'en-tête. Déclarée avant `:id`, qui la capterait sinon. */
  @Get('synthese')
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE)
  async synthese(): Promise<SyntheseConsole> {
    return this.entreprises.synthese();
  }

  /**
   * Crée une entreprise et invite son premier Propriétaire (`HRP-020`, CA-1).
   *
   * L'opérateur ne choisit aucun mot de passe : le compte naît `invité` et
   * c'est le parcours d'invitation qui en définit un (`HRP-023`). Il n'obtient
   * d'ailleurs aucun accès à l'entreprise qu'il vient de créer — la portée
   * `PLATEFORME` n'ouvre aucune ligne RH (`CA-4`, `HRP-022`).
   */
  /**
   * Fiche d'exploitation d'une entreprise (`HRP-021`, écran `OPS-CMP-003`).
   *
   * Même contrat que la liste : état, offre, compteurs. Aucun employé, aucun
   * congé, aucune évaluation — la console ne les lit pas (`HRP-022`).
   */
  @Get(':id')
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE)
  async fiche(@Param('id', zodPipe(idEntrepriseSchema)) id: string): Promise<EntrepriseFiche> {
    return this.abonnements.fiche(id);
  }

  /**
   * Suspend ou réactive une entreprise (`HRP-021`, CA-1 à CA-3, CA-5).
   *
   * `PATCH` et non deux verbes `suspendre` / `reactiver` : c'est le même champ
   * qui change, dans les deux sens, et la bascule doit refuser un aller-retour
   * involontaire — ce qu'un unique endpoint sait faire en comparant à l'état
   * courant.
   */
  @Patch(':id/statut')
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_SUSPENDRE)
  async changerStatut(
    @Param('id', zodPipe(idEntrepriseSchema)) id: string,
    @Body(zodPipe(changerStatutSchema)) body: ChangerStatutInput,
    @Req() request: Request,
  ): Promise<EntrepriseFiche> {
    return this.abonnements.changerStatut(
      id,
      body,
      request.auth?.userId ?? null,
      request.auth?.roles ?? [],
    );
  }

  /** Change l'offre souscrite — plafond d'effectif et modules (`HRP-021`, CA-4, CA-5). */
  @Patch(':id/offre')
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_ABONNEMENT_GERER)
  async changerOffre(
    @Param('id', zodPipe(idEntrepriseSchema)) id: string,
    @Body(zodPipe(changerOffreSchema)) body: ChangerOffreInput,
    @Req() request: Request,
  ): Promise<EntrepriseFiche> {
    return this.abonnements.changerOffre(
      id,
      body,
      request.auth?.userId ?? null,
      request.auth?.roles ?? [],
    );
  }

  /** Les comptes d'administration de l'entreprise, et eux seuls. */
  @Get(':id/administrateurs')
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_ADMINISTRATEURS_GERER)
  async listerAdministrateurs(
    @Param('id', zodPipe(idEntrepriseSchema)) id: string,
  ): Promise<AdministrateurEntreprise[]> {
    return this.administrateurs.lister(id);
  }

  /** Désigne un administrateur, ou renvoie l'invitation de celui qui attend. */
  @Post(':id/administrateurs')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_ADMINISTRATEURS_GERER)
  async designerAdministrateur(
    @Param('id', zodPipe(idEntrepriseSchema)) id: string,
    @Body(zodPipe(designerAdministrateurSchema)) body: DesignerAdministrateurInput,
    @Req() request: Request,
  ): Promise<AdministrateurEntreprise[]> {
    return this.administrateurs.designer(id, body.email, operateurDe(request));
  }

  /** Retire les rôles d'administration. Le compte, lui, reste. */
  @Delete(':id/administrateurs/:userId')
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_ADMINISTRATEURS_GERER)
  async retirerAdministrateur(
    @Param('id', zodPipe(idEntrepriseSchema)) id: string,
    @Param('userId', zodPipe(idUtilisateurSchema)) userId: string,
    @Body(zodPipe(retirerAdministrateurSchema)) body: RetirerAdministrateurInput,
    @Req() request: Request,
  ): Promise<AdministrateurEntreprise[]> {
    return this.administrateurs.retirer(id, userId, body.motif, operateurDe(request));
  }

  @Post()
  @HttpCode(201)
  @RequierePermission(PERMISSIONS.PLATEFORME_ENTREPRISE_CREER)
  async creer(
    @Body(zodPipe(creerEntrepriseSchema)) body: CreerEntrepriseInput,
    @Req() request: Request,
  ): Promise<EntrepriseCreee> {
    return this.creation.creer(body, request.auth?.userId ?? null, request.auth?.roles ?? []);
  }
}

/** L'opérateur, tel que la session le nomme. */
function operateurDe(request: Request): { userId: string | null; roles: readonly string[] } {
  return { userId: request.auth?.userId ?? null, roles: request.auth?.roles ?? [] };
}
