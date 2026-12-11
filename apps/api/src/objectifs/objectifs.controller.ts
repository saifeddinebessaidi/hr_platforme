import {
  PERMISSIONS,
  SCOPES,
  ajouterJalonSchema,
  cloturerObjectifSchema,
  creerObjectifSchema,
  grantedScope,
  mettreAJourObjectifSchema,
  modifierJalonSchema,
  modifierObjectifSchema,
  statutJalonSchema,
  type AjouterJalonInput,
  type CloturerObjectifInput,
  type CreerObjectifInput,
  type MettreAJourObjectifInput,
  type ModifierJalonInput,
  type ModifierObjectifInput,
  type Objectif,
  type Scope,
  type StatutJalonInput,
} from '@hrp/shared';
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { RelationDossierService } from '../employes/relation-dossier.service';
import { EmployeCourant } from '../moi/employe-courant.guard';
import { exigerMonDossier } from '../moi/mon-dossier';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectifsService, type DroitsObjectif } from './objectifs.service';

const idSchema = z.string().uuid();

function droitsDe(requete: Request): DroitsObjectif {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  const droits = requete.auth?.rights;
  const miseAJour =
    droits === undefined
      ? undefined
      : grantedScope(droits, PERMISSIONS.PERFORMANCE_OBJECTIF_METTRE_A_JOUR);
  return {
    userId,
    peutCreer:
      droits !== undefined &&
      grantedScope(droits, PERMISSIONS.PERFORMANCE_OBJECTIF_CREER) !== undefined,
    peutMettreAJour: miseAJour !== undefined,
    // En portée `propre`, le geste ne vaut que sur son propre dossier.
    mettreAJourSurAutrui: miseAJour !== undefined && miseAJour.scope !== SCOPES.PROPRE,
  };
}

/** Une **liste** des portées qui ouvrent au-delà de soi (`HRP-080`, `HRP-105`). */
const PORTEES_EQUIPE: readonly Scope[] = [
  SCOPES.EQUIPE_DIRECTE,
  SCOPES.SOUS_ARBRE,
  SCOPES.DEPARTEMENT,
  SCOPES.SITE,
];

/**
 * Objectifs et plans de développement (HRP-126, `EXI-PER-10`).
 *
 * **Trois permissions, trois gestes** (`HRP-017`) : `consulter` lit,
 * `creer` fixe, réécrit avant clôture, pose les jalons et clôt — l'employé
 * ne la détient pas, et c'est ce qui lui répond 403 sur le critère (`CA-8`) —,
 * `mettre_a_jour` renseigne l'avancement et coche les jalons, **partagée**
 * entre l'employé et son manager (`CA-3`).
 */
@Controller()
export class ObjectifsController {
  constructor(
    private readonly objectifs: ObjectifsService,
    private readonly relations: RelationDossierService,
    private readonly prisma: PrismaService,
  ) {}

  /** `CA-7` — mes objectifs, tous, avec leur avancement et leurs jalons. */
  @Get('moi/objectifs')
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_CONSULTER)
  async mesObjectifs(
    @EmployeCourant() employeId: string,
    @Req() requete: Request,
  ): Promise<Objectif[]> {
    return this.objectifs.duDossier(employeId, droitsDe(requete));
  }

  /** L'onglet « Objectifs » de la fiche — la portée dit de quels dossiers (`CA-9`). */
  @Get('employes/:id/objectifs')
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_CONSULTER)
  async duDossier(@Param('id') id: string, @Req() requete: Request): Promise<Objectif[]> {
    return this.objectifs.duDossier(idSchema.parse(id), droitsDe(requete));
  }

  /** `CA-1` — fixer un objectif. */
  @Post('employes/:id/objectifs')
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_CREER)
  async creer(
    @Param('id') id: string,
    @Body(zodPipe(creerObjectifSchema)) corps: CreerObjectifInput,
    @Req() requete: Request,
  ): Promise<Objectif> {
    return this.objectifs.creer(idSchema.parse(id), corps, droitsDe(requete));
  }

  /**
   * `CA-6` — les objectifs de la période, sur l'écran d'évaluation. La route
   * déclare `performance.evaluation.saisir` : elle désigne les évaluateurs
   * (`HRP-081`), et la relation à l'évaluation fait le reste.
   */
  @Get('performance/evaluations/:id/objectifs')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_SAISIR)
  async dePeriodeEvaluee(@Param('id') id: string, @Req() requete: Request): Promise<Objectif[]> {
    const monDossier = await exigerMonDossier(this.prisma, requete, 'evaluation');
    return this.objectifs.dePeriodeEvaluee(idSchema.parse(id), monDossier);
  }

  /** `CA-8` — avant clôture seulement ; la réécriture du critère est consignée. */
  @Patch('objectifs/:id')
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_CREER)
  async modifier(
    @Param('id') id: string,
    @Body(zodPipe(modifierObjectifSchema)) corps: ModifierObjectifInput,
    @Req() requete: Request,
  ): Promise<Objectif> {
    return this.objectifs.modifier(idSchema.parse(id), corps, droitsDe(requete));
  }

  /** `CA-2` — ajouter un jalon. */
  @Post('objectifs/:id/jalons')
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_CREER)
  async ajouterJalon(
    @Param('id') id: string,
    @Body(zodPipe(ajouterJalonSchema)) corps: AjouterJalonInput,
    @Req() requete: Request,
  ): Promise<Objectif> {
    return this.objectifs.ajouterJalon(idSchema.parse(id), corps, droitsDe(requete));
  }

  @Patch('objectifs/:id/jalons/:jalonId')
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_CREER)
  async modifierJalon(
    @Param('id') id: string,
    @Param('jalonId') jalonId: string,
    @Body(zodPipe(modifierJalonSchema)) corps: ModifierJalonInput,
    @Req() requete: Request,
  ): Promise<Objectif> {
    return this.objectifs.modifierJalon(
      idSchema.parse(id),
      idSchema.parse(jalonId),
      corps,
      droitsDe(requete),
    );
  }

  /** `CA-3` — cocher un jalon, geste partagé. */
  @Post('objectifs/:id/jalons/:jalonId/statut')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_METTRE_A_JOUR)
  async statutJalon(
    @Param('id') id: string,
    @Param('jalonId') jalonId: string,
    @Body(zodPipe(statutJalonSchema)) corps: StatutJalonInput,
    @Req() requete: Request,
  ): Promise<Objectif> {
    return this.objectifs.statutJalon(
      idSchema.parse(id),
      idSchema.parse(jalonId),
      corps,
      droitsDe(requete),
    );
  }

  /** `CA-3` — avancement et commentaire, datés et signés. */
  @Post('objectifs/:id/mises-a-jour')
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_METTRE_A_JOUR)
  async mettreAJour(
    @Param('id') id: string,
    @Body(zodPipe(mettreAJourObjectifSchema)) corps: MettreAJourObjectifInput,
    @Req() requete: Request,
  ): Promise<Objectif> {
    return this.objectifs.mettreAJour(idSchema.parse(id), corps, droitsDe(requete));
  }

  /** Clore : une issue déclarée. */
  @Post('objectifs/:id/cloturer')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_CREER)
  async cloturer(
    @Param('id') id: string,
    @Body(zodPipe(cloturerObjectifSchema)) corps: CloturerObjectifInput,
    @Req() requete: Request,
  ): Promise<Objectif> {
    return this.objectifs.cloturer(idSchema.parse(id), corps, droitsDe(requete));
  }

  /** `CA-5` — confirmer la compétence proposée, par la porte du référentiel. */
  @Post('objectifs/:id/competence/confirmer')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_CREER)
  async confirmerCompetence(@Param('id') id: string, @Req() requete: Request): Promise<Objectif> {
    return this.deciderCompetence(idSchema.parse(id), 'CONFIRMEE', requete);
  }

  /** `CA-5` — écarter la proposition : rien n'est écrit au référentiel. */
  @Post('objectifs/:id/competence/ecarter')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.PERFORMANCE_OBJECTIF_CREER)
  async ecarterCompetence(@Param('id') id: string, @Req() requete: Request): Promise<Objectif> {
    return this.deciderCompetence(idSchema.parse(id), 'ECARTEE', requete);
  }

  /**
   * La relation au dossier, sous la portée de **`creer`** : c'est elle qui
   * fait du geste une validation de manager ou de RH au référentiel
   * (`HRP-105`, la source se déduit, elle ne se reçoit pas).
   */
  private async deciderCompetence(
    id: string,
    decision: 'CONFIRMEE' | 'ECARTEE',
    requete: Request,
  ): Promise<Objectif> {
    const droits = droitsDe(requete);
    const objectif = await this.objectifs.lireLigne(id);
    const portee =
      requete.auth?.rights === undefined
        ? undefined
        : grantedScope(requete.auth.rights, PERMISSIONS.PERFORMANCE_OBJECTIF_CREER);
    const relation = await this.relations.pour(objectif.employeeId, {
      tous: portee?.scope === SCOPES.ENTREPRISE,
      equipe: portee !== undefined && PORTEES_EQUIPE.includes(portee.scope),
      userId: droits.userId,
    });
    return this.objectifs.decider(id, decision, relation, droits);
  }
}
