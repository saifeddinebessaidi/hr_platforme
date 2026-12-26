import {
  PERMISSIONS,
  correspondanceQuerySchema,
  approuverEtapePosteSchema,
  cloreDemandePosteSchema,
  creerDemandePosteSchema,
  grantedScope,
  listerDemandesPosteSchema,
  modifierDemandePosteSchema,
  previsualiserCandidatsSchema,
  pourvoirDemandePosteSchema,
  refuserEtapePosteSchema,
  type ApprouverEtapePosteInput,
  type CloreDemandePosteInput,
  type CreerDemandePosteInput,
  type DemandePosteFiche,
  type ApercuCandidatsInterne,
  type CorrespondancePoste,
  type CorrespondanceQuery,
  type ListerDemandesPosteInput,
  type Paginated,
  type PostePilotageLigne,
  type ModifierDemandePosteInput,
  type PrevisualiserCandidatsInput,
  type PourvoirDemandePosteInput,
  type PreRemplissageEmploye,
  type ReferentielDemandePoste,
} from '@hrp/shared';
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { RequierePermission } from '../authz/permission.decorator';
import type { ActeurAutorise } from '../authz/scope.service';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { CandidatsInternesService } from './candidats.service';
import { CorrespondanceService } from './correspondance.service';
import { PostesService } from './postes.service';
import { RecrutementService } from './recrutement.service';

/**
 * Demandes de poste (`HRP-106`, `EXI-POS-01`, `RG-POS-01`).
 *
 * **Quatre permissions, quatre populations**, et aucune n'est la commodité
 * d'une autre :
 *
 *  • `postes.demande.consulter` ouvre la lecture — tout le monde la détient,
 *    et c'est la **portée** qui partage (`HRP-058`, `HRP-060`) ;
 *  • `postes.demande.creer` désigne ceux qui demandent — les managers ;
 *  • `postes.demande.valider` désigne ceux qui tranchent une étape, et donne
 *    du même geste la population de recours du circuit (`HRP-065`, même
 *    triple usage) ;
 *  • `postes.demande.gerer` désigne les RH, qui ouvrent, pourvoient et
 *    clôturent un poste déjà validé.
 *
 * `valider` et `gerer` ne se confondent pas : la première **autorise**
 * l'ouverture, la seconde l'**exécute** (`RG-POS-01`). C'est l'arbitrage de
 * `HRP-086` entre soumettre et finaliser, reposé ici — laisser celui qui
 * exécute être celui qui décide aurait supprimé le moment où on relit.
 *
 * **Aucune entrée de menu** : l'écran est `HRP-107`, et `HRP-086`, `HRP-087`
 * comme `HRP-089` ont livré leurs gestes sans le leur. Une entrée visible
 * doit mener là où son porteur a quelque chose à lire (`HRP-090`).
 */

const idSchema = z.uuid();

@Controller('postes/demandes')
export class DemandesPosteController {
  constructor(
    private readonly postes: PostesService,
    private readonly candidats: CandidatsInternesService,
    private readonly correspondances: CorrespondanceService,
    private readonly recrutement: RecrutementService,
  ) {}

  /**
   * `CA-3` de `HRP-107` — l'aperçu de faisabilité interne.
   *
   * **Déclaré sous `postes.demande.creer`** : c'est un geste de rédaction, il
   * répond à « vaut-il la peine d'ouvrir ce poste en interne ? » pendant
   * qu'on saisit. Le réserver à `consulter`, que tout le monde détient,
   * aurait ouvert à chacun un compteur sur les compétences de l'entreprise.
   *
   * **Un `POST` qui n'écrit rien**, comme la simulation de `HRP-057` et
   * l'aperçu de `HRP-060` : les exigences sont un corps, pas une chaîne de
   * requête, et un `GET` à trente compétences n'aurait pas tenu dans une URL.
   * Il n'engage rien et ne réserve rien.
   *
   * **Avant l'identifiant de demande**, et c'est voulu : la route est
   * littérale (`previsualiser-candidats`), donc elle ne peut pas être prise
   * pour un `:id` — Nest résout dans l'ordre de déclaration.
   */
  @Post('previsualiser-candidats')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_CREER)
  async previsualiserCandidats(
    @Body(zodPipe(previsualiserCandidatsSchema)) corps: PrevisualiserCandidatsInput,
  ): Promise<ApercuCandidatsInterne> {
    return this.candidats.previsualiser(corps);
  }

  /**
   * Départements et rôles proposés par le formulaire et par les filtres.
   *
   * Le manager dépose des demandes mais ne détient pas
   * `organisation.structure.consulter` : ses listes restaient vides.
   */
  @Get('referentiel')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_CONSULTER)
  async referentiel(): Promise<ReferentielDemandePoste> {
    return this.postes.referentiel();
  }

  /**
   * La liste de pilotage (`HRP-108`, `POS-LST-001`).
   *
   * **Un seul endpoint et non un second pour les RH** : la population est
   * décidée par la **portée** de `postes.demande.consulter` — l'équipe d'un
   * manager, l'entreprise d'un responsable RH (`CA-4`) —, et un second
   * endpoint aurait fini par ne plus filtrer la même population, la plus
   * large étant celle qu'on aurait servie sans s'en apercevoir (`HRP-097`).
   * La colonne budgétaire suit le **droit** et non l'endpoint (`CA-6`).
   */
  @Get()
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_CONSULTER)
  async lister(
    @Query(zodPipe(listerDemandesPosteSchema)) query: ListerDemandesPosteInput,
    @Req() requete: Request,
  ): Promise<Paginated<PostePilotageLigne>> {
    return this.postes.lister(query, this.acteur(requete), budgetLisible(requete));
  }

  /**
   * La correspondance interne d'un poste (`HRP-111`, `POS-MAT-001`).
   *
   * **Sa propre permission** (`postes.correspondance.consulter`) et non celle
   * de la demande : la liste classée n'est pas une vue du poste, c'est une
   * lecture du profil de compétences de chaque employé — `postes.demande.
   * consulter`, que le rôle Employé implicite accorde à tout le monde, aurait
   * ouvert cet inventaire à l'entreprise entière. Elle est **sensible** : son
   * refus part au journal (`HRP-042`) et sa **consultation** y part aussi
   * (`CA-6`), ce que seuls les documents sensibles et les exports font.
   *
   * **Déclarée avant `:id`** — la route est littérale après l'identifiant,
   * donc sans ambiguïté, mais l'ordre de déclaration reste celui que Nest
   * suit (`HRP-107`).
   */
  @Get(':id/correspondance')
  @RequierePermission(PERMISSIONS.POSTES_CORRESPONDANCE_CONSULTER)
  async correspondance(
    @Param('id') id: string,
    @Query(zodPipe(correspondanceQuerySchema)) query: CorrespondanceQuery,
    @Req() requete: Request,
  ): Promise<CorrespondancePoste> {
    return this.correspondances.pourLaDemande(
      this.identifiant(id),
      query,
      requete.auth?.userId ?? null,
    );
  }

  /**
   * Inviter un employé à postuler (`CA-4`).
   *
   * **Une notification, et rien d'autre** : il n'existe aucune table de
   * candidature avant `HRP-112`, si bien que « la candidature reste un acte
   * de l'employé » est une impossibilité de structure et non une précaution
   * (`HRP-072`, `HRP-090`, `HRP-110`, même technique).
   *
   * Sous la permission de la **correspondance** et non sous celle des
   * candidatures : on invite quelqu'un qu'on vient de voir dans cette liste,
   * et c'est elle qui décide qui peut le faire. **204 sans corps** — on a
   * signalé un poste, il ne s'est rien passé d'autre (`HRP-024`).
   */
  @Post(':id/inviter/:employeId')
  @RequierePermission(PERMISSIONS.POSTES_CORRESPONDANCE_CONSULTER)
  @HttpCode(204)
  async inviter(
    @Param('id') id: string,
    @Param('employeId') employeId: string,
    @Req() requete: Request,
  ): Promise<void> {
    await this.correspondances.inviter(
      this.identifiant(id),
      this.identifiant(employeId),
      requete.auth?.userId ?? null,
    );
  }

  @Get(':id')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_CONSULTER)
  async lire(@Param('id') id: string, @Req() requete: Request): Promise<DemandePosteFiche> {
    return this.postes.lire(this.identifiant(id), budgetLisible(requete), this.acteur(requete));
  }

  @Post()
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_CREER)
  async creer(
    @Body(zodPipe(creerDemandePosteSchema)) corps: CreerDemandePosteInput,
    @Req() requete: Request,
  ): Promise<{ id: string }> {
    const id = await this.postes.creer(corps, requete.auth?.userId ?? null);
    return { id };
  }

  @Patch(':id')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_CREER)
  @HttpCode(204)
  async modifier(
    @Param('id') id: string,
    @Body(zodPipe(modifierDemandePosteSchema)) corps: ModifierDemandePosteInput,
    @Req() requete: Request,
  ): Promise<void> {
    await this.postes.modifier(this.identifiant(id), corps, this.acteur(requete));
  }

  @Post(':id/soumettre')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_CREER)
  @HttpCode(204)
  async soumettre(@Param('id') id: string, @Req() requete: Request): Promise<void> {
    await this.postes.soumettre(this.identifiant(id), this.acteur(requete));
  }

  /** `CA-2` — l'étape en cours est franchie, ou la demande est validée. */
  @Post(':id/approuver')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_VALIDER)
  @HttpCode(204)
  async approuver(
    @Param('id') id: string,
    @Body(zodPipe(approuverEtapePosteSchema)) corps: ApprouverEtapePosteInput,
    @Req() requete: Request,
  ): Promise<void> {
    await this.postes.decider(
      this.identifiant(id),
      'APPROUVEE',
      corps.commentaire ?? null,
      this.acteur(requete),
    );
  }

  /** `CA-3` — le motif est obligatoire, et la demande revient en brouillon. */
  @Post(':id/refuser')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_VALIDER)
  @HttpCode(204)
  async refuser(
    @Param('id') id: string,
    @Body(zodPipe(refuserEtapePosteSchema)) corps: { motif: string },
    @Req() requete: Request,
  ): Promise<void> {
    await this.postes.decider(this.identifiant(id), 'REFUSEE', corps.motif, this.acteur(requete));
  }

  /** `CA-1`, `RG-POS-01` — réservé à une demande validée, par construction. */
  @Post(':id/ouvrir-interne')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_GERER)
  @HttpCode(204)
  async ouvrirInterne(@Param('id') id: string, @Req() requete: Request): Promise<void> {
    await this.postes.avancer(this.identifiant(id), 'ouvrir_interne', null, this.acteur(requete));
  }

  /*
   * **`POST :id/ouvrir-externe` a disparu** (`HRP-114`, écart assumé).
   *
   * `RG-POS-03` exige qu'un poste publié en externe référence sa plateforme
   * et le lien de son offre. Un geste nu « ouvrir en externe » aurait laissé
   * un poste publié que rien ne référence — la règle contournée par la porte
   * d'à côté, et `TST-020` tenu sur un chemin que personne n'emprunte.
   * L'ouverture externe passe donc par
   * `POST :id/publications` (`PublicationsController`), qui porte la
   * plateforme, le lien et la justification de `HRP-113` dans le même corps
   * et la même transaction. Ce n'est pas un renommage — que `HRP-079`
   * refuserait — c'est une porte qui ne doit plus exister.
   */

  /**
   * Déclarer le poste pourvu (`HRP-115`, `CA-2`, `CA-3`).
   *
   * **Le mode est déclaré, jamais inféré** de la présence d'un identifiant :
   * un champ oublié aurait fait d'une mobilité une embauche, c'est-à-dire un
   * second dossier pour celui qu'on vient de promouvoir (`HRP-036`).
   *
   * La réponse n'est **pas vide** : elle porte le pré-remplissage, pour que
   * l'écran sache s'il enchaîne sur une mutation ou sur une création sans
   * rejouer la règle (`HRP-069`, `HRP-070`).
   */
  @Post(':id/pourvoir')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_GERER)
  async pourvoir(
    @Param('id') id: string,
    @Body(zodPipe(pourvoirDemandePosteSchema)) corps: PourvoirDemandePosteInput,
    @Req() requete: Request,
  ): Promise<PreRemplissageEmploye> {
    return this.recrutement.pourvoir(this.identifiant(id), corps, this.acteur(requete));
  }

  /**
   * `CA-1`, `CA-5` — le formulaire du nouveau dossier, pré-rempli.
   *
   * **Un `GET` à part et non un champ de la fiche** : il ne se lit qu'une
   * fois le poste pourvu, et l'attacher à la fiche aurait proposé
   * d'embaucher sur un poste encore ouvert.
   */
  @Get(':id/pre-remplissage-employe')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_GERER)
  async preRemplissage(
    @Param('id') id: string,
    @Req() requete: Request,
  ): Promise<PreRemplissageEmploye> {
    return this.recrutement.preRemplissage(this.identifiant(id), this.acteur(requete));
  }

  @Post(':id/clore')
  @RequierePermission(PERMISSIONS.POSTES_DEMANDE_GERER)
  @HttpCode(204)
  async clore(
    @Param('id') id: string,
    @Body(zodPipe(cloreDemandePosteSchema)) corps: CloreDemandePosteInput,
    @Req() requete: Request,
  ): Promise<void> {
    await this.recrutement.clore(this.identifiant(id), corps.motif, this.acteur(requete));
  }

  private identifiant(id: string): string {
    const resultat = idSchema.safeParse(id);
    if (!resultat.success) throw ApiException.notFound('demande_poste');
    return resultat.data;
  }

  /**
   * L'appelant, tel que la session l'a établi.
   *
   * La garde a déjà exigé une session et une permission : ce refus ne tombe
   * donc jamais en pratique, il existe pour que le type ne mente pas.
   */
  private acteur(requete: Request): ActeurAutorise {
    const auth = requete.auth;
    if (!auth) throw ApiException.forbidden();
    return { userId: auth.userId, tenantId: auth.tenantId ?? null, rights: auth.rights };
  }
}

/**
 * `CA-7` — la fourchette est-elle lisible par cet appelant ?
 *
 * Par la **présence** de la permission et non par sa portée, et c'est
 * acceptable ici alors que `HRP-062` l'interdisait pour le solde : là-bas
 * `conges.solde.consulter` était détenue par **tout le monde** en portée
 * `propre`, si bien que la tester par sa seule présence répondait « oui » à
 * n'importe qui. `postes.budget.consulter` n'est accordée ni au rôle Employé
 * implicite ni à l'Auditeur, et un test de la matrice le fige.
 */
function budgetLisible(requete: Request): boolean {
  const droits = requete.auth?.rights;
  if (droits === undefined) return false;
  return grantedScope(droits, PERMISSIONS.POSTES_BUDGET_CONSULTER) !== undefined;
}
