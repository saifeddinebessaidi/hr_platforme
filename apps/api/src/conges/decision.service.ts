import { Injectable } from '@nestjs/common';
import {
  HISTORIQUE_DEMANDES_MAX,
  MOTIF_OBLIGATOIRE,
  NOTIFICATION_TYPES,
  PERMISSIONS,
  REFUS_DECISION,
  STATUT_APRES_DECISION,
  demiJourneesRestantes,
  estSaPropreDemande,
  motifAssezLong,
  motifSuffisant,
  fileTriee,
  prochaineEtape,
  regimeAnnulation,
  transitionDecisionAutorisee,
  type AnnulationVue,
  type DecisionDemande,
  type Decompte,
  type DemandeDetail,
  type DemandeEnAttente,
  type DemandeFiche,
  type EtapeWorkflow,
  type FaitsDemande,
  type NotificationType,
  type RegimeAnnulation,
  type StatutDemande,
  type AgissantPour,
} from '@hrp/shared';
import { runWithAuthzScope, runWithoutAuthzScope } from '../authz/authz-context';
import { ScopeService, type ActeurAutorise } from '../authz/scope.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import type { LeaveRequestStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { DecompteCongesService } from './decompte.service';
import { DemandeCongesService, SELECTION, ficheDe, type LigneDemande } from './demande.service';
import { SoldeCongesService, jourCourant, type ClientSolde } from './solde.service';
import { ResolveurValideur, SOURCE_VERS_BASE } from './valideur.service';
import { DelegationsService } from './delegation.service';
import { WorkflowService, type ResolutionEtape } from '../workflow/workflow.service';

/** Statut d'API → statut PostgreSQL. L'inverse de `STATUT_DEPUIS_BASE`. */
const STATUT_VERS_BASE: Readonly<Record<StatutDemande, LeaveRequestStatus>> = {
  BROUILLON: 'DRAFT',
  EN_ATTENTE: 'PENDING',
  VALIDEE: 'APPROVED',
  REFUSEE: 'REJECTED',
  ANNULEE: 'CANCELLED',
};

/** Ce que chaque décision écrit au solde, et ce qu'elle notifie. */
const EFFETS: Readonly<
  Record<DecisionDemande, { solde: 'consommer' | 'restituer'; notification: NotificationType }>
> = {
  VALIDER: { solde: 'consommer', notification: NOTIFICATION_TYPES.CONGES_DEMANDE_VALIDEE },
  REFUSER: { solde: 'restituer', notification: NOTIFICATION_TYPES.CONGES_DEMANDE_REFUSEE },
  ANNULER: { solde: 'restituer', notification: NOTIFICATION_TYPES.CONGES_DEMANDE_ANNULEE },
};

/**
 * Détail et décision d'une demande de congé (HRP-062, écran `LEA-REQ-002`).
 *
 * Quatre décisions portent ce service.
 *
 * **Le contexte est assemblé au serveur, en une réponse.** Le solde du
 * demandeur, les absences déjà validées dans l'équipe et ses demandes
 * récentes sont ce qui fait la valeur de l'écran (`CA-1`) : un manager
 * décide mieux en voyant que trois personnes de son équipe sont déjà
 * absentes cette semaine. Les laisser à quatre appels séparés aurait rendu
 * possible d'afficher la demande sans son contexte, c'est-à-dire de décider
 * à l'aveugle au premier réseau lent.
 *
 * **La transition et le mouvement de solde tiennent dans une transaction.**
 * `libererDans` et `consommerDans` existent pour ça (`HRP-058`) : une panne
 * entre les deux laisserait une demande refusée dont les jours restent
 * retenus — l'employé aurait perdu du solde sans rien obtenir.
 *
 * **La concurrence se tranche par le statut, pas par un verrou optimiste.**
 * `updateMany` conditionné au statut de départ est atomique en base : si
 * zéro ligne bouge, c'est qu'un autre valideur est passé — et la réponse dit
 * **qui** et **quand** (`CA-4`), sinon le second recommence, puis téléphone.
 *
 * **Le motif est obligatoire au refus** (`EXI-CON-04`, `TST-011`), et il
 * l'est trois fois : au schéma, ici par la fonction pure, et par un `CHECK`
 * en base — l'écran n'est pas le seul chemin d'écriture.
 *
 * Hors de ce service : la règle de désignation du valideur (`HRP-063`),
 * l'annulation par l'employé et le prorata d'une période commencée
 * (`HRP-064`), le tableau de bord (`HRP-065`), les rappels (`HRP-066`).
 */
@Injectable()
export class DecisionCongesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly demandes: DemandeCongesService,
    private readonly decomptes: DecompteCongesService,
    private readonly soldes: SoldeCongesService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditService,
    private readonly scopes: ScopeService,
    private readonly valideurs: ResolveurValideur,
    private readonly workflows: WorkflowService,
    private readonly delegations: DelegationsService,
  ) {}

  // -------------------------------------------------------------------------
  // CA-1 — le détail et son contexte
  // -------------------------------------------------------------------------

  /**
   * La demande, avec tout ce qui permet de trancher.
   *
   * `CA-5` est tenu sans une ligne de code ici : `LeaveRequest` est dans
   * `SCOPED_MODELS`, la portée est une condition de requête, et la demande
   * d'un dossier hors portée **n'existe pas** — 404, jamais 403.
   */
  async detail(id: string, acteur: ActeurAutorise | null): Promise<DemandeDetail> {
    let ligne = await this.prisma.db.leaveRequest.findUnique({
      where: { id },
      select: { ...SELECTION, employeeId: true },
    });

    /*
     * `HRP-127` — hors portée, la délégation peut encore ouvrir la demande :
     * le délégataire tranche pour l'équipe d'un autre, qui n'est pas dans la
     * sienne. Elle est cherchée **seulement sur le chemin d'échec**, et le
     * refus qu'elle explique (`CA-2`, `CA-4`) n'est dit qu'à qui a eu une
     * délégation sur ce dossier — à tout autre, toujours 404.
     */
    let agissantPour: AgissantPour | null = null;
    if (!ligne && acteur) {
      const brute = await runWithoutAuthzScope(
        async () =>
          await this.prisma.db.leaveRequest.findUnique({
            where: { id },
            select: { ...SELECTION, employeeId: true },
          }),
      );
      if (brute) {
        agissantPour = await this.delegations.couvrant(brute.employeeId, acteur.userId);
        if (agissantPour === null) {
          const refus = await this.delegations.refusDeCouverture(brute.employeeId, acteur.userId);
          if (refus !== null) {
            throw ApiException.forbidden('leave request not covered by delegation', [
              { field: 'statut', rule: refus },
            ]);
          }
        } else {
          ligne = brute;
        }
      }
    }
    if (!ligne) throw ApiException.notFound('demande_conge');

    const fiche = ficheDe(ligne as LigneDemande);
    const employeId = ligne.employeeId;
    const calculerDecompte = () =>
      this.decomptes.calculer(employeId, {
        typeCongeId: fiche.typeCongeId,
        debut: fiche.debut,
        fin: fiche.fin,
        debutDemiJournee: fiche.debutDemiJournee,
        finDemiJournee: fiche.finDemiJournee,
      });
    const [demandeur, decompte, absencesEquipe, historique, decision] = await Promise.all([
      this.demandeurDe(ligne.employeeId),
      /*
       * `HRP-127` — le décompte relit le dossier sous la portée de la route :
       * le délégataire, qui n'a pas ce dossier dans son équipe, recevait 404
       * sur la demande que sa notification lui demande de trancher. Hors
       * portée seulement quand la délégation couvre, comme `decider`.
       */
      agissantPour === null
        ? calculerDecompte()
        : runWithoutAuthzScope(async () => await calculerDecompte()),
      this.demandes.absencesEquipe(ligne.employeeId, fiche.debut, fiche.fin),
      this.historiqueDe(ligne.employeeId, id),
      this.decisionDe(fiche),
    ]);

    const type = await this.prisma.db.leaveType.findUnique({
      where: { id: fiche.typeCongeId },
      select: { deductsBalance: true },
    });
    const decompteDuSolde = type?.deductsBalance ?? false;

    const disponible = decompteDuSolde
      ? await this.soldeSiLisible(ligne.employeeId, fiche.typeCongeId, acteur)
      : null;
    const engage = disponible === null ? 0 : await this.engageParLaDemande(id);
    const peutDecider =
      agissantPour !== null ||
      (await this.aLaPorteeSurLeDossier(
        ligne.employeeId,
        PERMISSIONS.CONGES_DEMANDE_VALIDER,
        acteur,
      ));

    return {
      ...fiche,
      demandeur,
      decompte,
      soldeLisible: disponible !== null,
      soldeDemiJournees: disponible === null ? null : disponible + engage,
      soldeApresDemiJournees: disponible,
      decompteDuSolde,
      absencesEquipe,
      historique,
      decision,
      peutDecider: peutDecider && fiche.statut === 'EN_ATTENTE',
      agissantPour:
        agissantPour === null
          ? null
          : { nom: await this.delegations.nomDe(agissantPour.delegantUserId) },
      annulation: await this.annulationPour(fiche, decompte, decompteDuSolde, acteur),
    };
  }

  /**
   * Ce que l'annulation donnerait **pour cet appelant** (`HRP-064`).
   *
   * Deux questions distinctes, et l'ordre compte. D'abord le **droit** : ce
   * dossier est-il dans la portée de l'appelant pour
   * `conges.demande.annuler` ? Sans lui, l'écran ne doit pas même expliquer
   * pourquoi ce serait fermé — `refus` vaut `null`, et la section n'existe
   * pas. Ensuite le **régime**, qui est une fonction pure : c'est lui qui
   * distingue « vous pouvez retirer cette demande » de « cette absence a
   * commencé, voyez les RH ».
   */
  private async annulationPour(
    fiche: DemandeFiche,
    decompte: Decompte,
    decompteDuSolde: boolean,
    acteur: ActeurAutorise | null,
  ): Promise<AnnulationVue> {
    const regime = regimeAnnulation({
      statut: fiche.statut,
      debut: fiche.debut,
      aujourdhui: jourCourant(),
      parLeDemandeur: estSaPropreDemande(
        await this.compteDuDemandeur(fiche.employeId),
        acteur?.userId ?? null,
      ),
    });

    const peutAnnuler = await this.aLaPorteeSurLeDossier(
      fiche.employeId,
      PERMISSIONS.CONGES_DEMANDE_ANNULER,
      acteur,
    );
    if (!peutAnnuler) {
      return { ...regime, autorise: false, refus: null, restitutionDemiJournees: 0 };
    }

    return {
      ...regime,
      restitutionDemiJournees: this.restitutionAnnoncee(fiche, decompte, decompteDuSolde, regime),
    };
  }

  /**
   * Combien de demi-journées l'annulation rendrait.
   *
   * Hors prorata c'est le décompte **figé** à la soumission, celui qui a été
   * réservé — et non le décompte recalculé, qui aurait pu bouger depuis si un
   * jour férié a été ajouté entre-temps. Au prorata c'est le détail jour par
   * jour du décompte courant, seul capable de dire ce qu'il reste après
   * aujourd'hui sans refaire le travail de `HRP-059`.
   */
  private restitutionAnnoncee(
    fiche: DemandeFiche,
    decompte: Decompte,
    decompteDuSolde: boolean,
    regime: RegimeAnnulation,
  ): number {
    if (!decompteDuSolde) return 0;
    return regime.prorata
      ? demiJourneesRestantes(decompte.jours, jourCourant())
      : fiche.demiJournees;
  }

  /**
   * Les demandes qui attendent la décision de ce compte.
   *
   * Le strict nécessaire pour que `LEA-REQ-002` soit **atteignable** avant
   * que `HRP-065` ne livre le tableau de bord : une demande qu'on ne peut
   * ouvrir qu'en tapant son identifiant dans l'URL n'est pas livrée. Le
   * filtre porte sur le valideur **désigné** et non sur la portée, pour la
   * même raison que les checklists (`HRP-055`) : la portée d'un responsable
   * RH lui ouvrirait les demandes de toute l'entreprise, qui ne sont pas
   * « à valider par lui ».
   *
   * **Deux files en une** (`HRP-063`) : celles qui lui sont nommément
   * confiées, et celles que la cascade a renvoyées aux **RH** sans nommer
   * personne (`CA-3`, `CA-5`). Ces dernières ne sont visibles qu'à qui peut
   * valider **à l'échelle de l'entreprise** — un manager, dont la portée est
   * son équipe, ne les voit pas, et c'est la distinction que `RG-CON-04`
   * trace entre les deux échelons.
   *
   * Ses **propres** demandes en sortent toujours (`TST-012`) : un
   * responsable RH ne se lit pas dans sa propre file.
   */
  async fileAValider(userId: string): Promise<DemandeEnAttente[]> {
    const estRh = (await this.valideurs.candidatsRh()).includes(userId);
    // `HRP-127` — les équipes dont il tient la place aujourd'hui.
    const delegants = (await this.delegations.delegantsActifs(userId)).map((d) => d.delegantUserId);

    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.leaveRequest.findMany({
          where: {
            tenantId: requireTenantId(),
            status: 'PENDING',
            /*
             * `HRP-127` — une demande confiée à un délégataire n'est dans sa
             * file que **tant que la délégation court** : la clause nominative
             * écarte la source `DELEGATE`, et la clause d'équipe la rend tant
             * que la date le permet. Le manager revenu la retrouve par la
             * dernière clause, sans qu'aucune tâche l'ait réaffectée.
             */
            OR: [
              { approverUserId: userId, approverSource: { not: 'DELEGATE' } },
              ...(estRh ? [{ approverSource: 'HR' as const }] : []),
              ...(delegants.length > 0
                ? [{ employee: { manager: { userId: { in: delegants } } } }]
                : []),
              { approverSource: 'DELEGATE' as const, employee: { manager: { userId } } },
            ],
            /*
             * Ses **propres** demandes sortent de sa file (`TST-012`).
             *
             * Écrit en `OR` et non `{ not: userId }` : en SQL, `user_id <> $1`
             * vaut `NULL` — donc faux — quand la colonne est nulle, si bien
             * qu'un dossier **sans compte** disparaîtrait de la file au lieu
             * d'en sortir le seul qu'on voulait retirer.
             */
            employee: { OR: [{ userId: null }, { userId: { not: userId } }] },
          },
          select: { ...SELECTION, employee: { select: { firstName: true, lastName: true } } },
        }),
    );

    /*
     * Le **nom du demandeur** est sélectionné ici et non ajouté par l'écran
     * (`HRP-065`, `CA-1`) : une file qui n'annonce que des dates oblige à
     * ouvrir chaque ligne pour savoir qui attend, ce qui est précisément ce
     * qu'un tableau de bord existe pour éviter.
     *
     * L'ordre et l'ancienneté viennent de `fileTriee`, fonction pure : le
     * `orderBy` de la base a disparu parce que deux tris — l'un en SQL,
     * l'autre à l'affichage — finissent par ne plus dire la même chose.
     */
    return fileTriee(
      lignes.map((ligne) => {
        const fiche = ficheDe(ligne as LigneDemande);
        const dossier = (ligne as { employee: { firstName: string; lastName: string } }).employee;
        return {
          id: fiche.id,
          employeId: fiche.employeId,
          nom: `${dossier.firstName} ${dossier.lastName}`,
          typeCode: fiche.typeCode,
          typeLibelle: fiche.typeLibelle,
          typeCouleur: fiche.typeCouleur,
          debut: fiche.debut,
          fin: fiche.fin,
          demiJournees: fiche.demiJournees,
          dureeMinutes: fiche.dureeMinutes,
          soumiseLe: fiche.soumiseLe,
        };
      }),
      jourCourant(),
    );
  }

  // -------------------------------------------------------------------------
  // CA-2, CA-3, CA-4, CA-7 — la décision
  // -------------------------------------------------------------------------

  /**
   * Valider, refuser ou annuler.
   *
   * **Un seul chemin pour les trois.** Les différences — le mouvement de
   * solde, le type de notification, l'obligation du motif — sont des
   * **tables** (`EFFETS`, `MOTIF_OBLIGATOIRE`, `regimeAnnulation`), pas trois
   * méthodes qui auraient fini par ne plus auditer de la même façon ni
   * verrouiller dans le même ordre.
   *
   * `HRP-064` n'a pas ajouté de quatrième geste pour l'employé qui retire sa
   * demande : c'est la même annulation, sous un régime que la relation entre
   * l'acteur et le dossier décide. Un second endpoint aurait eu son propre
   * mouvement de solde et sa propre entrée d'audit, et l'un des deux aurait
   * fini par oublier le verrou.
   */
  async decider(
    id: string,
    decision: DecisionDemande,
    motif: string | null,
    acteurId: string | null,
  ): Promise<DemandeFiche> {
    // La portée décide d'abord : une demande hors portée n'existe pas, et
    // l'appelant ne doit pas apprendre son statut par le message de refus.
    // `HRP-127` — à défaut, la délégation, pour valider ou refuser seulement :
    // annuler une absence accordée reste un geste RH (`HRP-062`).
    const { fiche: avant, agissantPour } = await this.exigerPourDecider(id, decision, acteurId);
    const horsPortee = <T>(travail: () => Promise<T>): Promise<T> =>
      agissantPour === null ? travail() : runWithoutAuthzScope(async () => await travail());
    const parLeDemandeur = estSaPropreDemande(
      await this.compteDuDemandeur(avant.employeId),
      acteurId,
    );

    /*
     * `RG-CON-04`, `TST-012` — **nul ne valide ni ne refuse sa propre
     * demande**, quel que soit le rôle sous lequel il se présente. Posé avant
     * toute autre vérification : c'est une séparation des rôles, pas une
     * question d'état de la demande, et un responsable RH cumulant Manager
     * doit se l'entendre dire avant d'apprendre qu'elle est encore en attente.
     *
     * **L'annulation en est exclue** (`HRP-064`, `EXI-ESP-06`) : retirer sa
     * demande ne s'accorde rien — l'absence disparaît et les jours reviennent.
     * La traiter comme une auto-validation aurait fermé un droit explicite de
     * l'employé.
     *
     * **403 et non 404** : la demande est la sienne, il la voit déjà.
     */
    if (parLeDemandeur && decision !== 'ANNULER') {
      throw ApiException.forbidden('cannot decide on own leave request', [
        { field: 'statut', rule: REFUS_DECISION.AUTO_VALIDATION },
      ]);
    }

    // Le régime d'annulation est une **fonction pure** : qui annule, dans
    // quel état, à quelle date — trois réponses d'une seule lecture.
    const regime =
      decision === 'ANNULER'
        ? regimeAnnulation({
            statut: avant.statut,
            debut: avant.debut,
            aujourdhui: jourCourant(),
            parLeDemandeur,
          })
        : null;

    /*
     * **Le geste d'abord, le motif ensuite** — pour l'annulation seulement.
     *
     * L'ordre inverse, qui est celui du refus (`HRP-062`), répondrait à
     * l'employé « il manque un motif » là où aucun motif n'ouvrirait la
     * porte : `regimeAnnulation` renseigne `motifObligatoire` même quand il
     * refuse, parce qu'il décrit ce que les **RH** auront à fournir. « Ce
     * n'est pas la bonne porte » avant « il manque un mot », donc, comme
     * `HRP-061` ordonne ses contrôles du plus structurel au plus fin.
     */
    if (regime !== null && !regime.autorise) {
      // Deux refus et non un : « déjà traitée » se corrige en rafraîchissant,
      // « réservée aux RH » en décrochant son téléphone (`CA-3`, `CA-5`).
      if (regime.refus === REFUS_DECISION.DEJA_TRAITEE) {
        throw await this.conflitDejaTraitee(avant, decision);
      }
      throw ApiException.conflict('leave request already started', [
        {
          field: 'debut',
          rule: REFUS_DECISION.ANNULATION_RESERVEE_RH,
          params: { debut: avant.debut },
        },
      ]);
    }

    const motifExige = regime === null ? MOTIF_OBLIGATOIRE[decision] : regime.motifObligatoire;
    if (regime === null ? !motifSuffisant(decision, motif) : motifExige && !motifAssezLong(motif)) {
      throw ApiException.validation([{ field: 'motif', rule: REFUS_DECISION.MOTIF_REQUIS }]);
    }

    if (regime === null && !transitionDecisionAutorisee(avant.statut, decision)) {
      throw await this.conflitDejaTraitee(avant, decision);
    }

    /*
     * `CA-6` — le prorata, compté **avant** d'ouvrir la transaction.
     *
     * Il se lit sur le détail jour par jour du décompte (`HRP-059`), seul
     * auteur de la question dans le produit : une soustraction de totaux
     * aurait buté sur le mi-temps du matin et sur le férié tombé au milieu de
     * la période. Le service de solde en fait un **plafond** et ne rend
     * jamais plus que ce qui est retenu.
     */
    const plafond = regime?.prorata === true ? await this.joursNonEcoules(avant) : null;

    /*
     * `CA-2`, `CA-3` — **une validation ne finalise pas toujours**.
     *
     * Quand la demande suit un circuit (`HRP-067`), valider fait passer à
     * l'étape applicable suivante, s'il y en a une. Les étapes non
     * applicables sont **sautées, pas refusées** : une seconde étape qui ne
     * vise que les absences longues ne doit pas bloquer une demande de cinq
     * jours.
     *
     * Les étapes sont relues sur la **version figée** de la demande et non
     * sur celle en vigueur : une demande en cours poursuit le circuit
     * qu'elle a commencé (`CA-5`).
     *
     * `REFUSER` et `ANNULER` ne connaissent pas d'étape : un refus referme
     * la demande entière, et les étapes suivantes ne se déclenchent pas
     * (`CA-4`). C'est la table `STATUT_APRES_DECISION` qui le dit déjà.
     */
    const suivante = decision === 'VALIDER' ? await this.etapeSuivante(avant, acteurId) : null;

    const apres = await horsPortee(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          /*
           * `CA-4` — le `where` porte le statut de départ : deux valideurs
           * simultanés exécutent le même `UPDATE`, un seul touche une ligne. Le
           * verrou est celui de la ligne, posé par PostgreSQL ; un verrou
           * consultatif en plus n'ajouterait rien ici, puisqu'il n'y a qu'une
           * ligne à protéger — à la différence de la création, qui compare une
           * demande à toutes les autres (`HRP-061`).
           */
          const touchees = await tx.leaveRequest.updateMany({
            where: { id, status: STATUT_VERS_BASE[avant.statut] },
            data: suivante
              ? {
                  /*
                   * La demande **reste en attente** : elle change de main, pas
                   * d'état. `decidedAt` et `decidedByUserId` ne sont pas posés —
                   * ils disent qui a tranché *en dernier*, et une demande encore
                   * en attente n'a pas été tranchée. L'étape franchie, elle, est
                   * au journal d'audit : c'est lui qui garde l'histoire.
                   */
                  workflowStep: suivante.etape.position,
                  approverUserId: suivante.resolution.userId,
                  approverSource: SOURCE_VERS_BASE[suivante.resolution.source],
                }
              : {
                  status: STATUT_VERS_BASE[STATUT_APRES_DECISION[decision]],
                  decidedAt: new Date(),
                  decidedByUserId: acteurId,
                  decisionReason: motif?.trim() || null,
                },
          });
          if (touchees.count === 0) return null;

          /*
           * Les jours **dans la même transaction** que le statut : séparés, une
           * panne laisserait une demande refusée dont les jours restent retenus.
           *
           * Une étape intermédiaire **ne touche pas au solde** : la réservation
           * posée à la soumission tient jusqu'à la fin du circuit. Consommer à
           * la première étape aurait retiré des jours d'une absence que la
           * seconde peut encore refuser.
           */
          const effet = EFFETS[decision];
          const rendu = suivante
            ? 0
            : effet.solde === 'consommer'
              ? await this.soldes.consommerDans(tx as unknown as ClientSolde, id, acteurId)
              : // `restituer` et non `liberer` : après une validation il ne reste
                // aucune réservation à défaire, et une annulation ne rendrait rien.
                await this.soldes.restituerDans(
                  tx as unknown as ClientSolde,
                  id,
                  acteurId,
                  plafond,
                );

          const ligne = await tx.leaveRequest.findUniqueOrThrow({
            where: { id },
            select: SELECTION,
          });
          const fiche = ficheDe(ligne as LigneDemande);

          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.DECIDER,
              resourceType: AUDIT_RESOURCES.DEMANDE_CONGE,
              resourceId: id,
              actorUserId: acteurId,
              reason: motif?.trim() ?? null,
              before: { statut: avant.statut },
              after: {
                statut: fiche.statut,
                debut: fiche.debut,
                fin: fiche.fin,
                demiJournees: fiche.demiJournees,
                /*
                 * Ce que le geste a **effectivement** rendu (`HRP-064`, audit).
                 *
                 * Le chiffre figure ici et nulle part ailleurs : le solde étant
                 * la somme d'une table de mouvements, « combien cette annulation
                 * a-t-elle rendu ? » se répondrait par un calcul, et un prorata
                 * recalculé six mois plus tard ne retrouverait pas la date qui
                 * l'a produit.
                 */
                joursRestituesDemiJournees: effet.solde === 'consommer' ? 0 : rendu,
                ...(regime?.prorata === true ? { prorata: true } : {}),
                // `HRP-067` — l'étape franchie et celle qui suit : c'est le
                // journal d'audit qui garde l'histoire du circuit, la colonne
                // `decided_*` ne dit que la décision finale.
                ...(suivante
                  ? {
                      etapeFranchie: avant.etapeCircuit ?? 1,
                      etapeSuivante: suivante.etape.position,
                    }
                  : {}),
                /*
                 * `HRP-127`, `CA-3` — l'acteur est le délégataire (`actorUserId`),
                 * le titulaire du droit est nommé ici avec la délégation qui l'a
                 * prêté : « qui a agi, et au nom de qui ».
                 */
                ...(agissantPour !== null
                  ? {
                      agissantPour: {
                        delegationId: agissantPour.delegationId,
                        delegantUserId: agissantPour.delegantUserId,
                      },
                    }
                  : {}),
              },
            },
            tx,
          );

          return fiche;
        }),
    );

    // La transaction n'a rien touché : quelqu'un est passé entre la lecture
    // et l'écriture. On relit pour nommer qui, plutôt que de dire « conflit ».
    if (apres === null) {
      throw await this.conflitDejaTraitee(
        await horsPortee(async () => await this.exiger(id)),
        decision,
      );
    }

    // `HRP-127`, `CA-8` — le délégant apprend qu'on a tranché en son nom.
    if (agissantPour !== null && acteurId !== null) {
      await this.delegations.informerDuGeste(agissantPour, id, acteurId);
    }

    // **Hors de la transaction** (`HRP-060`) : une panne du service de
    // notification ne doit pas défaire une décision déjà prise.
    if (suivante) {
      // `CA-3` — c'est le valideur de l'étape suivante qu'on prévient, pas
      // l'employé : sa demande n'a pas été tranchée, elle a changé de main.
      await this.notifierLEtape(apres, suivante.resolution.aPrevenir);
    } else {
      await this.notifier(apres, decision, motif, { parLeDemandeur, motifExige });
    }

    return apres;
  }

  /**
   * L'étape applicable suivante, ou `null` si la validation finalise.
   *
   * Les étapes sont relues sur la **version figée** de la demande (`CA-5`) :
   * une demande en cours poursuit le circuit qu'elle a commencé, même si
   * l'administrateur en a enregistré un autre depuis.
   *
   * `CA-6` est tenu sans une ligne ici : la résolution de l'étape porte
   * elle-même la règle absolue, et reporte au niveau supérieur quand elle
   * tombe sur le demandeur.
   */
  private async etapeSuivante(
    demande: DemandeFiche,
    acteurId: string | null,
  ): Promise<{ etape: EtapeWorkflow; resolution: ResolutionEtape } | null> {
    if (demande.workflowId === null || demande.etapeCircuit === null) return null;

    const etapes = await this.workflows.etapesDe(demande.workflowId);
    const etape = prochaineEtape(etapes, await this.faitsDe(demande), demande.etapeCircuit);
    if (!etape) return null;

    const resolution = await this.workflows.resoudreEtape(etape, demande.employeId, 'CONGES');

    /*
     * `CA-6` — si l'étape suivante revient à l'acteur qui vient de valider,
     * on ne la lui confie pas : il la validerait d'un second clic, ce qui
     * ferait d'un circuit à deux étapes un circuit à une. Le report au
     * niveau supérieur est déjà la règle de `resoudreEtape` ; ici on ferme
     * le cas particulier qu'elle ne voit pas, celui du **même valideur deux
     * fois de suite**.
     */
    if (resolution.userId !== null && resolution.userId === acteurId) {
      return this.etapeSuivanteApres(demande, etape.position, acteurId);
    }

    return { etape, resolution };
  }

  /** Le même calcul, une étape plus loin. Sert au report de `CA-6`. */
  private async etapeSuivanteApres(
    demande: DemandeFiche,
    position: number,
    acteurId: string | null,
  ): Promise<{ etape: EtapeWorkflow; resolution: ResolutionEtape } | null> {
    return this.etapeSuivante({ ...demande, etapeCircuit: position }, acteurId);
  }

  /**
   * Les faits d'une demande, tels qu'une condition d'étape les interroge.
   *
   * Assemblés **ici et nulle part ailleurs** : la création pose la même
   * question (`HRP-067`), et deux assemblages auraient fini par ne pas
   * compter la durée de la même façon — l'un en demi-journées, l'autre en
   * jours, sur un circuit dont le seuil est dix.
   */
  private async faitsDe(demande: DemandeFiche): Promise<FaitsDemande> {
    return {
      dureeJours: demande.demiJournees / 2,
      typeCongeCode: demande.typeCode,
    };
  }

  /** Le valideur de l'étape suivante est prévenu, comme à la soumission. */
  private async notifierLEtape(
    demande: DemandeFiche,
    destinataires: readonly string[],
  ): Promise<void> {
    if (destinataires.length === 0) return;

    const demandeur = await this.demandeurDe(demande.employeId);
    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER,
      destinataires,
      resourceId: demande.id,
      variables: { demandeur: demandeur.nom, debut: demande.debut, fin: demande.fin },
    });
  }

  /**
   * Les demi-journées de l'absence qui ne sont pas encore écoulées.
   *
   * Le décompte est **recalculé** et non relu sur la ligne : la ligne porte
   * un total figé à la soumission, qui ne dit pas quel jour vaut quoi — et
   * c'est précisément ce qu'il faut savoir pour couper la période en deux.
   */
  private async joursNonEcoules(demande: DemandeFiche): Promise<number> {
    const decompte = await this.decomptes.calculer(demande.employeId, {
      typeCongeId: demande.typeCongeId,
      debut: demande.debut,
      fin: demande.fin,
      debutDemiJournee: demande.debutDemiJournee,
      finDemiJournee: demande.finDemiJournee,
    });
    return demiJourneesRestantes(decompte.jours, jourCourant());
  }

  // -------------------------------------------------------------------------
  // Détails
  // -------------------------------------------------------------------------

  /**
   * Le disponible du demandeur, **lu sous la portée de
   * `conges.solde.consulter`** — qui n'est pas celle que la route déclare.
   *
   * La permission est détenue par **tout le monde** (rôle Employé implicite),
   * en portée `propre` : la tester par sa seule présence répondrait « oui »
   * à n'importe qui, ce qui est exactement l'erreur que la portée existe pour
   * éviter. La question est donc « ce dossier est-il dans *ma* portée pour
   * cette permission-là ? », et elle se pose en posant la condition.
   *
   * Le résultat est **`null` quand c'est fermé**, jamais zéro : un zéro se
   * lirait « cette personne n'a plus rien », ce qui est une information, et
   * fausse (`HRP-040`).
   */
  private async soldeSiLisible(
    employeId: string,
    typeCongeId: string,
    acteur: ActeurAutorise | null,
  ): Promise<number | null> {
    if (
      !(await this.aLaPorteeSurLeDossier(employeId, PERMISSIONS.CONGES_SOLDE_CONSULTER, acteur))
    ) {
      return null;
    }
    return this.demandes.disponible(employeId, typeCongeId);
  }

  /**
   * Ce que cette demande retient ou a consommé, en demi-journées.
   *
   * Le disponible est la somme de tous les mouvements (`HRP-058`) : dès le
   * dépôt, il compte déjà la réservation. Retrancher encore la durée la
   * compterait deux fois. Une demande refusée ou annulée ne retient plus rien.
   *
   * Hors portée : appelé une fois le droit sur le solde établi.
   */
  private async engageParLaDemande(demandeId: string): Promise<number> {
    const total = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.leaveBalanceMovement.aggregate({
          where: { requestId: demandeId },
          _sum: { quantityHalfDays: true },
        }),
    );
    return -(total._sum.quantityHalfDays ?? 0);
  }

  /**
   * Ce dossier est-il dans la portée de l'appelant pour cette permission ?
   *
   * On pose la condition et on relit le dossier : c'est la **même** mécanique
   * que celle de la garde, et non une seconde lecture de la portée qui aurait
   * fini par en différer.
   */
  private async aLaPorteeSurLeDossier(
    employeId: string,
    permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS],
    acteur: ActeurAutorise | null,
  ): Promise<boolean> {
    if (!acteur) return false;

    const portee = this.scopes.conditionPour(permission, acteur);
    if (!portee) return false;

    // `await` **à l'intérieur** : une promesse Prisma ne s'exécute qu'à sa
    // résolution, et la rendre sans l'attendre la ferait repasser par la
    // portée qu'on croyait avoir quittée — celle de la route, bien plus
    // large ici que celle du solde.
    const visible = await runWithAuthzScope(
      portee,
      async () =>
        await this.prisma.db.employee.findUnique({
          where: { id: employeId },
          select: { id: true },
        }),
    );
    return visible !== null;
  }

  /**
   * Le compte du demandeur.
   *
   * **Hors portée** : la règle absolue ne doit pas dépendre de ce que
   * l'appelant a le droit de lire — un décideur qui ne verrait pas le
   * dossier ne verrait pas non plus qu'il s'agit du sien.
   */
  private async compteDuDemandeur(employeId: string): Promise<string | null> {
    const dossier = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findUnique({
          where: { id: employeId },
          select: { userId: true },
        }),
    );
    return dossier?.userId ?? null;
  }

  /**
   * La demande à trancher, et la délégation par laquelle on la tranche.
   *
   * **La portée d'abord** : celui qui a le dossier dans son périmètre agit
   * en son nom propre, même s'il tient aussi une délégation. La délégation
   * n'est cherchée qu'à défaut, et seulement pour valider ou refuser.
   */
  private async exigerPourDecider(
    id: string,
    decision: DecisionDemande,
    acteurId: string | null,
  ): Promise<{ fiche: DemandeFiche; agissantPour: AgissantPour | null }> {
    const ligne = await this.prisma.db.leaveRequest.findUnique({
      where: { id },
      select: SELECTION,
    });
    if (ligne) return { fiche: ficheDe(ligne as LigneDemande), agissantPour: null };
    if (decision === 'ANNULER' || acteurId === null) throw ApiException.notFound('demande_conge');

    const brute = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.leaveRequest.findUnique({ where: { id }, select: SELECTION }),
    );
    if (!brute) throw ApiException.notFound('demande_conge');
    const fiche = ficheDe(brute as LigneDemande);

    const agissantPour = await this.delegations.couvrant(fiche.employeId, acteurId);
    if (agissantPour !== null) return { fiche, agissantPour };

    // `CA-2`, `CA-4` — 403 à qui a eu une délégation sur ce dossier, 404 à tout autre.
    const refus = await this.delegations.refusDeCouverture(fiche.employeId, acteurId);
    if (refus !== null) {
      throw ApiException.forbidden('leave request not covered by delegation', [
        { field: 'statut', rule: refus },
      ]);
    }
    throw ApiException.notFound('demande_conge');
  }

  private async exiger(id: string): Promise<DemandeFiche> {
    const ligne = await this.prisma.db.leaveRequest.findUnique({
      where: { id },
      select: SELECTION,
    });
    if (!ligne) throw ApiException.notFound('demande_conge');
    return ficheDe(ligne as LigneDemande);
  }

  /**
   * `CA-4` — « déjà traitée », en disant par qui et quand.
   *
   * **409 et non 404** : la demande existe et l'appelant a le droit de la
   * voir ; c'est son état qui s'oppose au geste. Et **avec un nom** : « cette
   * demande a déjà été traitée » sans auteur laisse le second valideur
   * rafraîchir, réessayer, puis appeler son collègue.
   */
  private async conflitDejaTraitee(
    demande: DemandeFiche,
    decision: DecisionDemande,
  ): Promise<ApiException> {
    const prise = await this.decisionDe(demande);
    return ApiException.conflict(`leave request already decided: ${demande.statut}`, [
      {
        field: 'statut',
        rule: REFUS_DECISION.DEJA_TRAITEE,
        params: {
          statut: demande.statut,
          decision,
          ...(prise?.le ? { le: prise.le } : {}),
          ...(prise?.parNom ? { par: prise.parNom } : {}),
        },
      },
    ]);
  }

  /**
   * Qui a tranché, et quand.
   *
   * La lecture du compte **sort de la portée** : le décideur est souvent un
   * responsable RH que l'employé ne voit pas dans son périmètre, et lui
   * répondre « traitée par personne » serait faux. Seul son nom en sort.
   */
  private async decisionDe(demande: DemandeFiche): Promise<DemandeDetail['decision']> {
    if (demande.decideLe === null) return null;

    const ligne = await this.prisma.db.leaveRequest.findUnique({
      where: { id: demande.id },
      select: { decisionReason: true, decidedByUserId: true },
    });

    const parNom =
      ligne?.decidedByUserId == null ? null : await this.nomDuCompte(ligne.decidedByUserId);

    return {
      statut: demande.statut,
      le: demande.decideLe,
      parNom,
      motif: ligne?.decisionReason ?? null,
    };
  }

  private async nomDuCompte(userId: string): Promise<string | null> {
    return runWithoutAuthzScope(async () => {
      const dossier = await this.prisma.db.employee.findFirst({
        where: { userId },
        select: { firstName: true, lastName: true },
      });
      if (dossier) return `${dossier.firstName} ${dossier.lastName}`;

      const compte = await this.prisma.db.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      return compte?.email ?? null;
    });
  }

  /** Le demandeur, tel que `CA-1` l'exige : qui, quel poste, où. */
  private async demandeurDe(employeId: string): Promise<DemandeDetail['demandeur']> {
    const dossier = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findUnique({
          where: { id: employeId },
          select: {
            firstName: true,
            lastName: true,
            jobTitle: true,
            department: { select: { name: true } },
            site: { select: { name: true } },
          },
        }),
    );
    if (!dossier) throw ApiException.notFound('employe');

    return {
      employeId,
      nom: `${dossier.firstName} ${dossier.lastName}`,
      poste: dossier.jobTitle,
      departement: dossier.department?.name ?? null,
      site: dossier.site?.name ?? null,
    };
  }

  /**
   * Les demandes récentes du demandeur (`CA-1`).
   *
   * La demande en cours en est **retirée** : elle est déjà à l'écran, et la
   * revoir dans son propre historique se lit comme un doublon. La lecture
   * sort de la portée pour la même raison que les absences d'équipe — un
   * manager en portée `equipe` les verrait, un responsable RH en portée
   * `entreprise` aussi, mais le demandeur lui-même, en portée `propre`, est
   * ici le cas normal et fonctionne : c'est la cohérence qui est visée, pas
   * une ouverture.
   */
  private async historiqueDe(employeId: string, sauf: string): Promise<DemandeFiche[]> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.leaveRequest.findMany({
          where: { employeeId: employeId, id: { not: sauf } },
          select: SELECTION,
          orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
          take: HISTORIQUE_DEMANDES_MAX,
        }),
    );
    return lignes.map((ligne) => ficheDe(ligne as LigneDemande));
  }

  /**
   * L'employé est prévenu, **avec le motif en cas de refus** (`TST-011`).
   *
   * Le destinataire est le **compte du demandeur**, et un dossier sans compte
   * ne reçoit rien : notifier dans le vide est sans effet, mais inventer un
   * destinataire serait une fuite.
   *
   * **Sauf quand c'est lui qui a agi** (`HRP-064`, `CA-1`, `CA-2`) : la
   * notification part alors vers le **valideur**, à rebours des trois autres.
   * Se raconter à soi-même le geste qu'on vient de faire n'apprend rien ; ne
   * rien envoyer du tout laisserait un manager valider une demande retirée la
   * veille, ou compter sans quelqu'un qui sera finalement là.
   */
  private async notifier(
    demande: DemandeFiche,
    decision: DecisionDemande,
    motif: string | null,
    contexte: { parLeDemandeur: boolean; motifExige: boolean },
  ): Promise<void> {
    if (decision === 'ANNULER' && contexte.parLeDemandeur) {
      await this.notifierLeValideur(demande);
      return;
    }

    const dossier = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findUnique({
          where: { id: demande.employeId },
          select: { userId: true },
        }),
    );
    if (!dossier?.userId) return;

    await this.notifications.envoyer({
      type: EFFETS[decision].notification,
      destinataires: [dossier.userId],
      resourceId: demande.id,
      variables: {
        debut: demande.debut,
        fin: demande.fin,
        ...(contexte.motifExige ? { motif: (motif ?? '').trim() } : {}),
      },
    });
  }

  /**
   * Le valideur apprend que la demande lui échappe (`HRP-064`).
   *
   * **La population quand il n'y a pas de personne** : une demande confiée
   * aux RH n'a pas de valideur nommé (`HRP-063`), et la prévenir revient à
   * prévenir ceux qui l'auraient traitée — exactement ce que fait la
   * réaffectation. Personne de désigné et aucun candidat RH : rien ne part,
   * plutôt que d'inventer un destinataire.
   */
  private async notifierLeValideur(demande: DemandeFiche): Promise<void> {
    const destinataires =
      demande.valideurId === null ? await this.valideurs.candidatsRh() : [demande.valideurId];
    if (destinataires.length === 0) return;

    const demandeur = await this.demandeurDe(demande.employeId);

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.CONGES_DEMANDE_RETIREE,
      destinataires,
      resourceId: demande.id,
      variables: { demandeur: demandeur.nom, debut: demande.debut, fin: demande.fin },
    });
  }
}
