import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  codeIndicateurSchema,
  etatPlanificationSchema,
  planificationRapportSchema,
  politiquePiecesJointesSchema,
  type DestinataireEligible,
  type EnvoiRapportOuvert,
  type PlanificationRapportVue,
  type PlanificationsRapport,
  type PolitiquePiecesJointes,
  type SaisiePlanificationRapport,
} from '@hrp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission, SessionRequise } from '../../authz/permission.decorator';
import { ApiException } from '../../common/errors/api-exception';
import { zodPipe } from '../../common/pipes/zod-validation.pipe';
import { PlanificationsService } from './planifications.service';

const identifiant = zodPipe(z.uuid());
const destinatairesQuery = zodPipe(z.object({ indicateur: codeIndicateurSchema }).strict());

/**
 * Rapports planifiés (`HRP-129`, `EXI-REP-04`).
 *
 * **Une permission propre** (`rapports.planification.gerer`) et non celle de
 * lecture : lire un rapport ne dit pas qu'on peut le faire envoyer à
 * d'autres, chaque mois, sans y penser. Et elle ne donne **rien à lire** —
 * chaque destinataire reçoit le rapport calculé sur son périmètre.
 *
 * **La politique des pièces jointes est une décision de confidentialité**
 * (`CA-5`) : elle se règle sous `administration.confidentialite.configurer`,
 * celle qui règle déjà la rétention (`HRP-099`), et non sous le droit de
 * planifier — qui pourrait sinon ouvrir lui-même la porte qu'il emprunte.
 */
@Controller('rapports')
export class PlanificationsController {
  constructor(private readonly planifications: PlanificationsService) {}

  @Get('planifications')
  @RequierePermission(PERMISSIONS.RAPPORTS_PLANIFICATION_GERER)
  async lister(): Promise<PlanificationsRapport> {
    return this.planifications.lister();
  }

  /** Les comptes proposables, avec la porte que chacun empruntera (`CA-4`). */
  @Get('planifications/destinataires')
  @RequierePermission(PERMISSIONS.RAPPORTS_PLANIFICATION_GERER)
  async destinataires(
    @Query(destinatairesQuery) query: { indicateur: SaisiePlanificationRapport['indicateur'] },
  ): Promise<readonly DestinataireEligible[]> {
    return this.planifications.destinatairesEligibles(query.indicateur);
  }

  @Post('planifications')
  @RequierePermission(PERMISSIONS.RAPPORTS_PLANIFICATION_GERER)
  async creer(
    @Body(zodPipe(planificationRapportSchema)) corps: SaisiePlanificationRapport,
    @Req() requete: Request,
  ): Promise<PlanificationRapportVue> {
    return this.planifications.creer(corps, acteur(requete));
  }

  /** Déclarée **avant** `:id` : Nest essaie les routes dans l'ordre. */
  @Put('planifications/politique')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_CONFIDENTIALITE_CONFIGURER)
  async definirPolitique(
    @Body(zodPipe(politiquePiecesJointesSchema)) corps: PolitiquePiecesJointes,
    @Req() requete: Request,
  ): Promise<PolitiquePiecesJointes> {
    return this.planifications.definirPolitique(corps, acteur(requete));
  }

  @Put('planifications/:id')
  @RequierePermission(PERMISSIONS.RAPPORTS_PLANIFICATION_GERER)
  async modifier(
    @Param('id', identifiant) id: string,
    @Body(zodPipe(planificationRapportSchema)) corps: SaisiePlanificationRapport,
    @Req() requete: Request,
  ): Promise<PlanificationRapportVue> {
    return this.planifications.modifier(id, corps, acteur(requete));
  }

  @Post('planifications/:id/etat')
  @RequierePermission(PERMISSIONS.RAPPORTS_PLANIFICATION_GERER)
  async changerEtat(
    @Param('id', identifiant) id: string,
    @Body(zodPipe(etatPlanificationSchema)) corps: { active: boolean },
    @Req() requete: Request,
  ): Promise<PlanificationRapportVue> {
    return this.planifications.changerEtat(id, corps.active, acteur(requete));
  }

  /**
   * Le lien d'un courriel (`CA-8`).
   *
   * **Une session et non une permission** : le destinataire lit par la porte
   * RH ou par celle de l'équipe, et une route ne déclare qu'un marqueur
   * (`HRP-017`). C'est la **relation** qui ouvre — l'envoi est le sien, sinon
   * 404 —, et la permission s'applique ensuite, normalement, sur l'écran du
   * rapport où ce lien conduit. Sans session, la connexion s'interpose
   * (`proxy.ts`) et ramène ici.
   */
  @Get('envois/:id')
  @SessionRequise()
  async ouvrirEnvoi(
    @Param('id', identifiant) id: string,
    @Req() requete: Request,
  ): Promise<EnvoiRapportOuvert> {
    return this.planifications.ouvrirEnvoi(id, acteur(requete));
  }
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}
