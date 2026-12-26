import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  REFUS_DEMANDE,
  annulerDemandeSchema,
  creerDemandeSchema,
  idStructureSchema,
  refuserDemandeSchema,
  simulerDemandeSchema,
  validerDemandeSchema,
  type AnnulerDemandeInput,
  type ApercuDemande,
  type CreerDemandeInput,
  type Decompte,
  type DemandeDetail,
  type DemandeEnAttente,
  type DemandeFiche,
  type RefuserDemandeInput,
  type SimulerDemandeInput,
  type TypeCongeFiche,
  type ValiderDemandeInput,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { DecisionCongesService } from './decision.service';
import { DemandeCongesService } from './demande.service';
import { PolitiqueCongesService } from './politique.service';

/**
 * Demandes de congé — écran `LEA-REQ-001` (HRP-060).
 *
 * **Aucun endpoint n'accepte d'identifiant d'employé** (`RG-SEC-02`). Le
 * dossier se déduit de la session, et c'est la seule protection qui tienne :
 * désactiver un champ au formulaire n'empêche personne d'écrire une requête,
 * et poser des congés au nom d'un collègue est exactement ce qu'une telle
 * requête permettrait. La lecture d'une demande, elle, prend bien un
 * identifiant — celui de la **demande** — et la portée d'autorisation décide
 * qui la voit (`LeaveRequest` dans `SCOPED_MODELS`) : celle d'un collègue
 * répond 404, jamais 403.
 *
 * L'aperçu est un **endpoint à part** et non un drapeau `simulation` sur la
 * création, comme l'analyse d'import (`HRP-047`) et la simulation de règle
 * (`HRP-057`) : un booléen qu'on inverse un jour transforme un aperçu en
 * écriture. Il est en `POST` bien qu'il n'écrive rien — il porte un corps,
 * et c'est le verbe qui transporte un corps.
 */

const CONSULTER = PERMISSIONS.CONGES_DEMANDE_CONSULTER;
const SOUMETTRE = PERMISSIONS.CONGES_DEMANDE_SOUMETTRE;
const VALIDER = PERMISSIONS.CONGES_DEMANDE_VALIDER;
const ANNULER = PERMISSIONS.CONGES_DEMANDE_ANNULER;

@Controller('conges/demandes')
export class DemandesCongeController {
  constructor(
    private readonly demandes: DemandeCongesService,
    private readonly decisions: DecisionCongesService,
    private readonly politique: PolitiqueCongesService,
    private readonly prisma: PrismaService,
  ) {}

  /** Mes demandes, les plus récentes d'abord (`CA-5`). */
  @Get()
  @RequierePermission(CONSULTER)
  async lister(@Req() requete: Request): Promise<DemandeFiche[]> {
    return this.demandes.lister(await this.monDossier(requete));
  }

  /**
   * L'aperçu (`CA-1`, `CA-3`, `CA-6`).
   *
   * `204`… non : `200` avec un corps. Le code est forcé parce que Nest rend
   * `201` sur un `POST`, et un aperçu ne crée rien — un `201` sur une lecture
   * ferait écrire aux clients une gestion d'erreur à l'envers.
   */
  @Post('simuler')
  @HttpCode(200)
  @RequierePermission(SOUMETTRE)
  async simuler(
    @Req() requete: Request,
    @Body(zodPipe(simulerDemandeSchema)) body: SimulerDemandeInput,
  ): Promise<ApercuDemande> {
    return this.demandes.simuler(await this.monDossier(requete), body);
  }

  /**
   * Les types qu'on peut demander.
   *
   * `GET /conges/types` est l'écran de **configuration** et porte sa
   * permission : un employé y recevait 403, et son formulaire de demande une
   * liste vide. Demander un congé suppose d'en lire les types ouverts — eux
   * seuls, les archivés n'ont rien à y faire. Déclarée avant `:id`.
   */
  @Get('types')
  @RequierePermission(SOUMETTRE)
  async types(): Promise<TypeCongeFiche[]> {
    return this.politique.listerTypes();
  }

  /** L'envoi (`CA-5`). */
  @Post()
  @RequierePermission(SOUMETTRE)
  async creer(
    @Req() requete: Request,
    @Body(zodPipe(creerDemandeSchema)) body: CreerDemandeInput,
  ): Promise<DemandeFiche> {
    return this.demandes.creer(await this.monDossier(requete), body, requete.auth?.userId ?? null);
  }

  /**
   * La file du valideur — zone 1 de `LEA-DSH-001` (`HRP-065`, `CA-1`).
   *
   * Déclarée **avant** `:id` : Nest résout les routes dans l'ordre, et
   * `a-valider` serait sinon pris pour un identifiant.
   *
   * Elle porte le **nom du demandeur**, son **ancienneté** et son **retard**,
   * tous dérivés : un tableau de bord existe pour éviter d'ouvrir chaque
   * ligne, et un « en retard » stocké mentirait entre deux passes de tâche.
   */
  @Get('a-valider')
  @RequierePermission(VALIDER)
  async aValider(@Req() requete: Request): Promise<DemandeEnAttente[]> {
    const userId = requete.auth?.userId;
    return userId === undefined ? [] : this.decisions.fileAValider(userId);
  }

  /**
   * Le détail et son contexte — écran `LEA-REQ-002` (`CA-1`).
   *
   * `CA-5` ne demande aucune ligne ici : `LeaveRequest` est dans
   * `SCOPED_MODELS`, et la demande d'un dossier hors portée n'existe pas —
   * 404, jamais 403.
   */
  @Get(':id')
  @RequierePermission(CONSULTER)
  async lire(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Req() requete: Request,
  ): Promise<DemandeDetail> {
    return this.decisions.detail(id, requete.auth ?? null);
  }

  /** `CA-3` — la réservation devient une prise effective. */
  @Post(':id/valider')
  @HttpCode(200)
  @RequierePermission(VALIDER)
  async valider(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(validerDemandeSchema)) body: ValiderDemandeInput,
    @Req() requete: Request,
  ): Promise<DemandeFiche> {
    return this.decisions.decider(id, 'VALIDER', body.motif ?? null, requete.auth?.userId ?? null);
  }

  /** `CA-2`, `TST-011` — motif obligatoire, jours restitués, employé notifié. */
  @Post(':id/refuser')
  @HttpCode(200)
  @RequierePermission(VALIDER)
  async refuser(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(refuserDemandeSchema)) body: RefuserDemandeInput,
    @Req() requete: Request,
  ): Promise<DemandeFiche> {
    return this.decisions.decider(id, 'REFUSER', body.motif, requete.auth?.userId ?? null);
  }

  /**
   * L'annulation — un seul endpoint pour les deux cas (`HRP-064`).
   *
   * `EXI-ESP-06` donne à l'employé le droit de **retirer** sa demande, et les
   * RH gardent celui de défaire une absence accordée. Ce sont deux
   * populations et deux régimes, mais une seule écriture : même transition,
   * même mouvement de libération, même entrée d'audit. Deux routes
   * — « retirer » et « annuler » — auraient fini par ne plus restituer de la
   * même façon, et l'une des deux aurait oublié le verrou.
   *
   * La permission est `conges.demande.annuler`, accordée à **tout le monde**
   * en portée `propre` : la portée décide donc qui atteint quelle demande, et
   * la demande d'un collègue répond **404** (`CA-4`). Ce que la portée ne dit
   * pas — un motif est-il exigé ? la période a-t-elle commencé ? — est tranché
   * par `regimeAnnulation`, au service.
   *
   * Le corps accepte un motif **facultatif** : son obligation dépend de la
   * relation entre l'acteur et le dossier, que le schéma ne connaît pas
   * (`CA-6`).
   */
  @Post(':id/annuler')
  @HttpCode(200)
  @RequierePermission(ANNULER)
  async annuler(
    @Param('id', zodPipe(idStructureSchema)) id: string,
    @Body(zodPipe(annulerDemandeSchema)) body: AnnulerDemandeInput,
    @Req() requete: Request,
  ): Promise<DemandeFiche> {
    return this.decisions.decider(id, 'ANNULER', body.motif ?? null, requete.auth?.userId ?? null);
  }

  /** Le détail jour par jour : il explique le décompte, il ne l'engage pas. */
  @Get(':id/decompte')
  @RequierePermission(CONSULTER)
  async detail(@Param('id', zodPipe(idStructureSchema)) id: string): Promise<Decompte> {
    return this.demandes.detail(id);
  }

  /**
   * Le dossier du compte en session.
   *
   * **422 et non 404** quand le compte n'en a pas, à la différence des soldes
   * : lire un solde inexistant est une absence de donnée, poser un congé sans
   * dossier est une saisie impossible, et l'écran doit pouvoir le dire —
   * « votre compte n'est rattaché à aucun dossier employé ».
   */
  private async monDossier(requete: Request): Promise<string> {
    const userId = requete.auth?.userId;
    const dossier =
      userId === undefined
        ? null
        : await this.prisma.db.employee.findFirst({ where: { userId }, select: { id: true } });

    if (!dossier) {
      throw ApiException.validation([{ field: 'employeId', rule: REFUS_DEMANDE.SANS_DOSSIER }]);
    }
    return dossier.id;
  }
}

/**
 * Onglet « Congés » de la fiche employé (`EMP-PRO-001`, `HRP-040`).
 *
 * Racine propre : la ressource est le **dossier**, et non « mes demandes ».
 * La route déclare `conges.demande.consulter`, si bien que c'est la portée de
 * cette permission qui décide — l'équipe directe pour un manager, l'entreprise
 * pour les RH, soi-même pour un salarié — et qu'aucun contrôleur ne filtre
 * (`HRP-017`). Un dossier hors portée répond **404 et non une liste vide**
 * (`HRP-045`) : une liste vide laisserait croire que la personne ne prend
 * jamais de congés.
 */
@Controller('employes/:employeId/demandes-conge')
export class DemandesCongeEmployeController {
  constructor(private readonly demandes: DemandeCongesService) {}

  @Get()
  @RequierePermission(CONSULTER)
  async lister(
    @Param('employeId', zodPipe(idStructureSchema)) employeId: string,
  ): Promise<DemandeFiche[]> {
    return this.demandes.listerDuDossier(employeId);
  }
}
