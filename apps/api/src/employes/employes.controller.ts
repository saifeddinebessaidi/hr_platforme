import { Body, Controller, Get, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  REFUS_EMPLOYE,
  bornesEmbauche,
  dateEmbaucheAdmise,
  type ProchainCode,
  grantedScope,
  ongletsVisibles,
  projeterFiche,
  creerEmployeSchema,
  definirSalaireSchema,
  employeQuerySchema,
  idEmployeSchema,
  corrigerEntreeSchema,
  modifierEmployeAvecEffetSchema,
  valeursLisibles,
  separerSaisie,
  type ChangementDemande,
  type ReponseChangementEnAttente,
  type CreerEmployeInput,
  type DefinirSalaireInput,
  type EmployeFiche,
  type EmployeQuery,
  type CorrigerEntreeInput,
  type EntreeHistorique,
  type EntreeHistoriqueAffichee,
  type FicheEmployeComplete,
  type ModifierEmployeAvecEffetInput,
  type ReponseSalaire,
  type SalaireFiche,
  type ValeurChamp,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { ApiException } from '../common/errors/api-exception';
import { ChampsService } from '../organisation/champs.service';
import { peutLireChampSensible } from '../organisation/citations';
import { acteur } from './changements.controller';
import { ChangementsDossierService } from './changements.service';
import { EmployesService } from './employes.service';
import { HistoriqueService, jourDe } from './historique.service';

/**
 * Dossiers employés — écran `EMP-PRO-002` (HRP-039).
 *
 * Trois choses y sont portées par le contrôleur et non par le service, parce
 * qu'elles dépendent de **qui appelle** et que le service, lui, est appelé
 * aussi par l'import CSV (`HRP-047`) et la tâche des départs (`HRP-038`) :
 *
 *  • la permission, déclarée une fois par endpoint et appliquée par la garde
 *    globale (`HRP-017`) ;
 *  • le retrait des **champs personnalisés sensibles** de la réponse
 *    (`HRP-035`, CA-5) — retirés, jamais masqués ;
 *  • le **salaire**, qui n'est pas une section de la fiche mais une ressource
 *    à part (`CA-2`) : il n'est jamais rendu avec le dossier, même à qui a le
 *    droit de le lire. C'est en le rendant « par défaut à ceux qui peuvent »
 *    qu'un montant finit dans un export écrit pour autre chose.
 *
 * La portée (`equipe_directe`, `propre`…) n'apparaît nulle part : elle est
 * posée par `SCOPED_MODELS` sur le modèle `Employee`, et un dossier hors
 * portée répond donc **404** sans qu'aucune ligne ne soit écrite ici
 * (`CA-6`).
 */
@Controller('employes')
export class EmployesController {
  constructor(
    private readonly employes: EmployesService,
    private readonly champs: ChampsService,
    private readonly historique: HistoriqueService,
    private readonly changements: ChangementsDossierService,
  ) {}

  @Get()
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CONSULTER)
  async lister(
    @Query(zodPipe(employeQuerySchema)) query: EmployeQuery,
    @Req() request: Request,
  ): Promise<EmployeFiche[]> {
    return this.lisibles(await this.employes.lister(query), request);
  }

  /** Le matricule de la prochaine embauche : affiché, jamais saisi. */
  @Get('prochain-matricule')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CREER)
  async prochainMatricule(): Promise<ProchainCode> {
    return { code: await this.employes.prochainMatricule() };
  }

  /**
   * La fiche, telle que l'écran `EMP-PRO-001` l'ouvre (`HRP-040`).
   *
   * Elle porte trois choses et non une : le dossier **projeté** selon les
   * droits de l'appelant (`CA-3`), le manager à afficher avec son
   * accessibilité (`CA-1`, `CA-5`), et la liste des onglets ouverts
   * (`CA-2`). Les trois répondent à la même requête parce qu'elles décrivent
   * le même écran — les séparer ferait trois allers-retours pour une page, et
   * trois occasions d'afficher un état incohérent.
   */
  @Get(':id')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CONSULTER)
  async lire(
    @Param('id', zodPipe(idEmployeSchema)) id: string,
    @Req() request: Request,
  ): Promise<FicheEmployeComplete> {
    const dossier = await this.employes.lire(id);
    const employe = await this.lisible(dossier, request);

    // Consigné **après** la projection : ce qui est tracé est ce qui a été
    // livré, pas ce qui existe en base (`DoD`).
    await this.employes.consignerConsultation(id, await this.sensiblesLivres(employe, request));

    return {
      employe,
      manager: await this.employes.managerAffiche(dossier.managerId),
      managerAttendu: await this.employes.managerAttendu(id),
      onglets: ongletsVisibles(request.auth?.rights.keys() ?? []).map((onglet) => onglet.id),
    };
  }

  /**
   * Collaborateurs directs — onglet « Équipe » (`CA-2`).
   *
   * Même permission que la fiche — `ONGLETS_FICHE` le déclare une fois, pour
   * l'écran comme pour l'endpoint, ce qui leur interdit de diverger. Un
   * appelant sans `employes.fiche.consulter` reçoit donc 403 ici comme sur la
   * fiche, et l'onglet ne lui est pas proposé.
   */
  @Get(':id/equipe')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CONSULTER)
  async equipe(
    @Param('id', zodPipe(idEmployeSchema)) id: string,
    @Req() request: Request,
  ): Promise<EmployeFiche[]> {
    return this.lisibles(await this.employes.equipe(id), request);
  }

  /** `CA-1` — le dossier naît en pré-intégration, jamais dans un autre état. */
  @Post()
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CREER)
  async creer(
    @Body(zodPipe(creerEmployeSchema)) body: CreerEmployeInput,
    @Req() request: Request,
  ): Promise<EmployeFiche> {
    // Ici et non dans le service : c'est une règle de **saisie**, qui écarte
    // une année mal tapée. Une date passée est admise.
    const aujourdhui = jourDe(new Date());
    if (!dateEmbaucheAdmise(body.dateEmbauche, aujourdhui)) {
      throw ApiException.validation([
        {
          field: 'dateEmbauche',
          rule: REFUS_EMPLOYE.DATE_EMBAUCHE_HORS_BORNES,
          params: { ...bornesEmbauche(aujourdhui) },
        },
      ]);
    }
    return this.lisible(await this.employes.creer(body), request);
  }

  /**
   * Modification partielle. Ni le matricule, ni la date d'embauche, ni le
   * statut — ce dernier a son propre point d'entrée et sa propre entrée
   * d'audit (`HRP-042`).
   */
  @Patch(':id')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_MODIFIER)
  async modifier(
    @Param('id', zodPipe(idEmployeSchema)) id: string,
    @Body(zodPipe(modifierEmployeAvecEffetSchema)) body: ModifierEmployeAvecEffetInput,
    @Req() request: Request,
  ): Promise<EmployeFiche & ChangementDemande> {
    const { dateEffet, motif, ...champs } = body;
    const effet = {
      ...(dateEffet === undefined ? {} : { dateEffet }),
      ...(motif === undefined ? {} : { motif }),
    };
    // Quatre yeux : poste, département, site, grade et manager ne
    // s'appliquent pas ici — ils deviennent une **demande** qu'un autre
    // compte tranche. Elle est préparée **avant** toute écriture : un
    // rattachement archivé ou une boucle refusent la requête entière plutôt
    // que d'enregistrer l'adresse et de perdre le reste en silence.
    const { structurels, autres } = separerSaisie(champs);
    const prepare = await this.changements.preparer(id, structurels, effet);
    // La date d'effet et le motif décrivent un changement structurant : ils
    // voyagent avec la demande quand il y en a une.
    const fiche = await this.employes.modifier(id, autres, prepare === null ? effet : {});
    const changement =
      prepare === null ? null : await this.changements.enregistrer(prepare, acteur(request));
    return { ...(await this.lisible(fiche, request)), changement };
  }

  /**
   * Le changement structurant **en attente** sur ce dossier, s'il y en a un —
   * le bandeau de la fiche. Lu sous `employes.fiche.consulter` : qui voit le
   * dossier voit qu'un changement le concerne, et c'est ce qui évite qu'un
   * second gestionnaire saisisse le même déménagement sans le savoir.
   */
  @Get(':id/changement')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_CONSULTER)
  async changementEnAttente(
    @Param('id', zodPipe(idEmployeSchema)) id: string,
    @Req() request: Request,
  ): Promise<ReponseChangementEnAttente> {
    await this.employes.lire(id);
    return { changement: await this.changements.enAttentePour(id, acteur(request)) };
  }

  // -------------------------------------------------------------------------
  // Historique professionnel — HRP-043
  // -------------------------------------------------------------------------

  /**
   * Le parcours du dossier (`CA-3`).
   *
   * Sa **propre permission** : lire le poste et le manager d'aujourd'hui est
   * une chose, relire dix ans de mobilités en est une autre. Les entrées de
   * salaire sont retirées sans `employes.salaire.consulter` (`CA-4`) —
   * retirées, pas masquées : « salaire modifié le 3 mars » dit déjà qu'il y a
   * eu une augmentation.
   */
  @Get(':id/historique')
  @RequierePermission(PERMISSIONS.EMPLOYES_HISTORIQUE_CONSULTER)
  async lireHistorique(
    @Param('id', zodPipe(idEmployeSchema)) id: string,
    @Req() request: Request,
  ): Promise<EntreeHistoriqueAffichee[]> {
    // La fiche d'abord : hors portée, elle répond 404, et l'historique ne doit
    // pas être un chemin détourné vers un dossier qu'on ne peut pas ouvrir.
    await this.employes.lire(id);
    return this.historique.lister(id, peutLireSalaire(request));
  }

  /**
   * Marque une entrée **corrigée** (`CA-5`).
   *
   * Un `PATCH` sur une sous-ressource dédiée, et non un `DELETE` : l'entrée ne
   * disparaît pas. Une erreur de saisie effacée laisserait un trou que
   * personne ne saurait expliquer le jour d'un litige.
   */
  @Patch(':id/historique/:entreeId')
  @RequierePermission(PERMISSIONS.EMPLOYES_FICHE_MODIFIER)
  async corrigerHistorique(
    @Param('id', zodPipe(idEmployeSchema)) id: string,
    @Param('entreeId', zodPipe(idEmployeSchema)) entreeId: string,
    @Body(zodPipe(corrigerEntreeSchema)) body: CorrigerEntreeInput,
  ): Promise<EntreeHistorique> {
    await this.employes.lire(id);
    return this.historique.corriger(entreeId, body.motif);
  }

  // -------------------------------------------------------------------------
  // Salaire — ressource à part, permission à part (`CA-2`)
  // -------------------------------------------------------------------------

  /**
   * Salaire courant, **enveloppé** : `{ salaire: null }` quand le dossier
   * n'en porte aucun.
   *
   * Pas un 404 : le dossier existe, c'est le montant qui manque, et un 404
   * enverrait l'écran afficher « employé introuvable ». Pas un `null` nu non
   * plus — un corps vide se confond avec une réponse tronquée, et l'écran ne
   * saurait pas distinguer « aucun salaire » de « rien reçu ».
   */
  @Get(':id/salaire')
  @RequierePermission(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER)
  async lireSalaire(@Param('id', zodPipe(idEmployeSchema)) id: string): Promise<ReponseSalaire> {
    return { salaire: await this.employes.lireSalaire(id) };
  }

  /**
   * Pose ou remplace le salaire courant.
   *
   * `PUT` et non `PATCH` : un salaire se remplace en entier — montant, devise
   * et date d'effet forment une seule déclaration, et un montant modifié sans
   * sa date d'effet ne veut rien dire.
   */
  @Put(':id/salaire')
  @RequierePermission(PERMISSIONS.EMPLOYES_SALAIRE_MODIFIER)
  async definirSalaire(
    @Param('id', zodPipe(idEmployeSchema)) id: string,
    @Body(zodPipe(definirSalaireSchema)) body: DefinirSalaireInput,
  ): Promise<SalaireFiche> {
    return this.employes.definirSalaire(id, body.montant, body.devise, body.effetAu);
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Retire d'une fiche tout ce que l'appelant n'a pas le droit de lire.
   *
   * Deux retraits, et tous deux **retirent** plutôt que de masquer :
   *
   *  • les **coordonnées personnelles** sans `employes.coordonnees.consulter`
   *    (`CA-3`) — rendues à `null`, elles repartiraient telles quelles au
   *    premier enregistrement et effaceraient des données jamais affichées ;
   *  • les **champs personnalisés sensibles** sans le droit correspondant
   *    (`HRP-035`, CA-5) — un libellé rendu avec `•••` dirait déjà qu'il
   *    existe et qu'il est rempli.
   *
   * Les champs **archivés sont chargés eux aussi** : un dossier garde la
   * valeur d'un champ qu'on a cessé de proposer, et ne lire que les champs
   * actifs laisserait passer celle d'un champ sensible archivé — le genre de
   * fuite qui apparaît des mois après la décision qui l'a créée.
   */
  private async lisibles(fiches: EmployeFiche[], request: Request): Promise<EmployeFiche[]> {
    const droits = { coordonnees: peutLireCoordonnees(request) };
    const peutLireSensible = peutLireChampSensible(request);

    const champs = peutLireSensible ? [] : await this.champs.listerChamps(true, true);

    return fiches.map((fiche) => {
      const projetee = projeterFiche(fiche, droits);
      if (peutLireSensible) return projetee;

      return {
        ...projetee,
        champsPersonnalises: valeursLisibles(
          projetee.champsPersonnalises as Record<string, ValeurChamp>,
          champs,
          false,
        ),
      };
    });
  }

  private async lisible(fiche: EmployeFiche, request: Request): Promise<EmployeFiche> {
    return (await this.lisibles([fiche], request))[0] as EmployeFiche;
  }

  /**
   * Codes des champs sensibles **effectivement livrés** par cette lecture.
   *
   * Vide quand l'appelant n'a pas le droit — la projection les a déjà
   * retirés —, vide aussi quand le dossier n'en porte aucun : il n'y a alors
   * rien à tracer, et une entrée d'audit par lecture d'annuaire rendrait le
   * journal illisible.
   */
  private async sensiblesLivres(fiche: EmployeFiche, request: Request): Promise<string[]> {
    if (!peutLireChampSensible(request)) return [];

    const champs = await this.champs.listerChamps(true, true);
    const sensibles = new Set(champs.filter((champ) => champ.sensible).map((champ) => champ.code));

    return Object.keys(fiche.champsPersonnalises).filter((code) => sensibles.has(code));
  }
}

/** L'appelant détient-il `employes.salaire.consulter` (`HRP-043`, CA-4) ? */
function peutLireSalaire(request: Request): boolean {
  const droits = request.auth?.rights;
  return (
    droits !== undefined &&
    grantedScope(droits, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER) !== undefined
  );
}

/**
 * L'appelant détient-il `employes.coordonnees.consulter` (`CA-3`) ?
 *
 * Lu sur les droits effectifs de la requête, comme son jumeau des champs
 * sensibles : la garde a déjà résolu les rôles une fois, et les relire
 * ouvrirait la porte à deux réponses différentes dans la même requête.
 */
function peutLireCoordonnees(request: Request): boolean {
  const droits = request.auth?.rights;
  return (
    droits !== undefined &&
    grantedScope(droits, PERMISSIONS.EMPLOYES_COORDONNEES_CONSULTER) !== undefined
  );
}
