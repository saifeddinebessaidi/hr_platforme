import { Injectable } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  REFUS_DEMANDE,
  controler,
  creerDemandeSchema,
  premierRefus,
  simulerDemandeSchema,
  type AbsenceCollegue,
  type ApercuDemande,
  type CreerDemandeInput,
  type Decompte,
  type DemandeFiche,
  type EntreeControles,
  type RefusControle,
  type SimulerDemandeInput,
  type SourceValideur,
  type StatutDemande,
  type ControlePlafondAnnuel,
  type DemiJournee,
  type NatureConge,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { toDetails } from '../common/pipes/zod-validation.pipe';
import { requireTenantId } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { DecompteCongesService } from './decompte.service';
import { ResolveurValideur, SOURCE_VERS_BASE } from './valideur.service';
import { WorkflowService, premiereEtape } from '../workflow/workflow.service';

/** Ce que `safeParse` rend, réduit à ce que ce fichier en lit. */
type SafeParse<T> =
  { success: true; data: T } | { success: false; error: Parameters<typeof toDetails>[0] };
import {
  SoldeCongesService,
  jourCourant,
  verrouillerLeDossier,
  type ClientSolde,
} from './solde.service';

/** Le client de transaction, vu par ce service. */
export type ClientDemandes = Pick<PrismaService['db'], 'leaveRequest'>;

const logger = createLogger('conges');

/**
 * Demandes de congé (HRP-060, écran `LEA-REQ-001`).
 *
 * Quatre décisions portent ce service.
 *
 * **L'aperçu et l'envoi passent par le même décompte.** `simuler` et `creer`
 * appellent tous deux `DecompteCongesService` (`HRP-059`) : un aperçu calculé
 * autrement que l'envoi serait un mensonge poli, et c'est exactement le
 * mensonge que `CA-3` demande d'éviter — « l'envoi est désactivé et le motif
 * affiché » ne vaut que si le motif est celui que le serveur opposera.
 *
 * **L'aperçu n'engage rien et ne verrouille rien.** Il lit le disponible hors
 * transaction ; entre l'aperçu et l'envoi, le solde peut bouger. C'est
 * assumé : l'envoi revérifie sous verrou (`HRP-058`, `CA-3`), et un aperçu
 * qui réserverait transformerait chaque hésitation en consommation.
 *
 * **La création et la réservation tiennent dans une seule transaction.**
 * `reserverDans` existe pour ça : créée d'un côté et réservée de l'autre, une
 * demande survivrait à un solde insuffisant, et l'employé verrait une absence
 * enregistrée que rien n'honore.
 *
 * **L'employé vient de la session, jamais du corps** (`RG-SEC-02`). Le
 * contrôleur résout le dossier depuis `userId` et le service n'offre aucun
 * point d'entrée qui l'accepte en paramètre d'un appelant web.
 *
 * Hors de ce service : les quatre contrôles de `HRP-061` (chevauchement,
 * préavis, période passée, justificatif exigé) — seul le solde est tenu ici,
 * et il l'est parce que `reserver` le tient depuis `HRP-058`.
 */
@Injectable()
export class DemandeCongesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly decomptes: DecompteCongesService,
    private readonly soldes: SoldeCongesService,
    private readonly notifications: NotificationService,
    private readonly audit: AuditService,
    private readonly valideurs: ResolveurValideur,
    private readonly workflows: WorkflowService,
  ) {}

  // -------------------------------------------------------------------------
  // Aperçu — CA-1, CA-3, CA-6
  // -------------------------------------------------------------------------

  /**
   * Ce que la demande coûterait, sans rien engager.
   *
   * Le service **valide sa propre entrée** : le contrôleur n'est pas le seul
   * chemin d'écriture (`HRP-036`), et un appel interne mal formé doit être
   * refusé ici plutôt que de produire un aperçu faux.
   */
  async simuler(employeId: string, saisie: SimulerDemandeInput): Promise<ApercuDemande> {
    const entree = this.valider(simulerDemandeSchema, saisie);
    const type = await this.exigerType(entree.typeCongeId);
    const brut = await this.decomptes.calculer(employeId, entree);
    // Une autorisation se compte en minutes : ses demi-journées valent zéro.
    const decompte = type.nature === 'AUTORISATION' ? { ...brut, demiJournees: 0 } : brut;

    const disponible = type.deductsBalance
      ? await this.disponible(employeId, entree.typeCongeId)
      : 0;

    return {
      decompte,
      dureeMinutes: type.nature === 'AUTORISATION' ? (entree.dureeMinutes ?? null) : null,
      soldeAvantDemiJournees: disponible,
      soldeApresDemiJournees: disponible - decompte.demiJournees,
      decompteDuSolde: type.deductsBalance,
      // Un congé sans solde ne peut pas en manquer : poser la question
      // reviendrait à comparer un besoin à un compteur qui n'existe pas.
      suffisant: !type.deductsBalance || disponible >= decompte.demiJournees,
      justificatifRequis: type.requiresProof,
      absencesEquipe: await this.absencesEquipe(employeId, entree.debut, entree.fin),
      // `HRP-061` — **tous** les refus, pour corriger en une passe. L'envoi
      // s'arrêtera au premier, mais les deux listes sortent de la même
      // fonction : un refus montré est un refus opposé, et réciproquement.
      refus: controler(
        await this.contexteDesControles(employeId, entree, {
          // À l'aperçu, la pièce n'est pas encore déposée : le formulaire
          // sait s'il en a une, le serveur ne le saura qu'à l'envoi.
          justificatifJoint: false,
        }),
      ),
    };
  }

  /**
   * Ce que les contrôles lisent : le dossier, la politique du type, les
   * demandes actives.
   *
   * **Une seule méthode** pour l'aperçu et pour l'envoi. Deux assemblages du
   * même contexte auraient fini par ne plus charger la même chose — par
   * exemple en oubliant, d'un côté, d'exclure la demande en cours de
   * modification —, et l'aperçu aurait cessé de prédire l'envoi.
   *
   * La lecture des demandes existantes **sort de la portée** : le contexte
   * est assemblé pour un dossier que l'appelant a déjà le droit de viser, et
   * sous portée `propre` un responsable RH ne verrait aucune des demandes
   * qu'il doit pourtant comparer.
   */
  private async contexteDesControles(
    employeId: string,
    entree: {
      typeCongeId: string;
      debut: string;
      fin: string;
      motifDerogation?: string | null | undefined;
      titre?: string | null | undefined;
      motif?: string | null | undefined;
      heureDebutMinutes?: number | null | undefined;
      dureeMinutes?: number | null | undefined;
      debutDemiJournee: DemiJournee;
      finDemiJournee: DemiJournee;
    },
    options: { justificatifJoint: boolean; client?: ClientDemandes },
  ): Promise<EntreeControles> {
    const client = options.client ?? (this.prisma.db as unknown as ClientDemandes);
    const type = await this.exigerType(entree.typeCongeId);

    // `await` **à l'intérieur** : une promesse Prisma ne s'exécute qu'à sa
    // résolution, et la rendre sans l'attendre la ferait repasser par la
    // portée qu'on croyait avoir quittée (corrigé en `HRP-062`).
    const dossier = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findUnique({
          where: { id: employeId },
          select: { status: true },
        }),
    );
    if (!dossier) throw ApiException.notFound('employe');

    // `RG-CON-01` porte sur **toutes** les demandes actives du dossier, tous
    // types confondus : un jour pris en congé payé ne peut pas l'être aussi
    // en maladie. Le filtre par statut est ici, en base, et non répété dans
    // la fonction pure — filtrer deux fois à deux endroits, c'est filtrer
    // différemment un jour.
    const existantes = await runWithoutAuthzScope(
      async () =>
        await client.leaveRequest.findMany({
          where: {
            employeeId: employeId,
            status: { in: ['PENDING', 'APPROVED'] },
            startDate: { lte: versDate(entree.fin) },
            endDate: { gte: versDate(entree.debut) },
          },
          select: {
            id: true,
            leaveTypeId: true,
            startDate: true,
            endDate: true,
            status: true,
            startMinute: true,
            durationMinutes: true,
          },
        }),
    );

    const autorisation = type.nature === 'AUTORISATION';
    const decompte =
      autorisation || type.annualCapHalfDays !== null
        ? await this.decomptes.calculer(employeId, entree)
        : null;

    return {
      periode: {
        debut: entree.debut,
        fin: entree.fin,
        heureDebutMinutes: autorisation ? entree.heureDebutMinutes : null,
        dureeMinutes: autorisation ? entree.dureeMinutes : null,
      },
      aujourdhui: jourCourant(),
      statutEmploye: dossier.status,
      politique: {
        preavisJours: type.noticeDays,
        derogationPreavisAutorisee: type.allowsWaiver,
        regularisationAutorisee: type.allowsBackdated,
        justificatifRequis: type.requiresProof,
      },
      demandesExistantes: existantes.map((ligne) => ({
        id: ligne.id,
        debut: jour(ligne.startDate),
        fin: jour(ligne.endDate),
        statut: ligne.status,
        heureDebutMinutes: ligne.startMinute,
        dureeMinutes: ligne.durationMinutes,
      })),
      motifDerogation: entree.motifDerogation ?? null,
      justificatifJoint: options.justificatifJoint,
      ...(autorisation
        ? {
            autorisation: {
              creneauMinutes: type.slotMinutes ?? 30,
              plafondJournalierMinutes: type.dailyCapMinutes ?? 0,
              titre: entree.titre ?? null,
              motif: entree.motif || null,
              jourTravaille: (decompte?.demiJournees ?? 0) > 0,
              minutesDejaPosees: existantes
                .filter((ligne) => ligne.leaveTypeId === entree.typeCongeId)
                .reduce((total, ligne) => total + (ligne.durationMinutes ?? 0), 0),
            },
          }
        : {}),
      ...(type.annualCapHalfDays !== null && decompte !== null
        ? {
            plafondAnnuel: await this.plafondAnnuel(
              client,
              employeId,
              entree.typeCongeId,
              type.annualCapHalfDays,
              decompte,
            ),
          }
        : {}),
    };
  }

  /**
   * Où en est-on du plafond annuel ?
   *
   * Une demande appartient à l'année de son **premier jour** : c'est la règle
   * la plus simple à recompter à la main, et une absence à cheval sur le
   * nouvel an ne consomme ainsi qu'un seul plafond.
   */
  private async plafondAnnuel(
    client: ClientDemandes,
    employeId: string,
    typeCongeId: string,
    plafondDemiJournees: number,
    decompte: Decompte,
  ): Promise<ControlePlafondAnnuel> {
    const annee = Number((decompte.jours[0]?.date ?? jourCourant()).slice(0, 4));
    const deja = await runWithoutAuthzScope(
      async () =>
        await client.leaveRequest.findMany({
          where: {
            employeeId: employeId,
            leaveTypeId: typeCongeId,
            status: { in: ['PENDING', 'APPROVED'] },
            startDate: {
              gte: versDate(`${String(annee)}-01-01`),
              lte: versDate(`${String(annee)}-12-31`),
            },
          },
          select: { halfDays: true },
        }),
    );
    return {
      annee,
      plafondDemiJournees,
      dejaPoseDemiJournees: deja.reduce((total, ligne) => total + ligne.halfDays, 0),
      demandeDemiJournees: decompte.demiJournees,
    };
  }

  // -------------------------------------------------------------------------
  // Envoi — CA-5
  // -------------------------------------------------------------------------

  async creer(
    employeId: string,
    saisie: CreerDemandeInput,
    acteurId: string | null,
  ): Promise<DemandeFiche> {
    const entree = this.valider(creerDemandeSchema, saisie);
    const type = await this.exigerType(entree.typeCongeId);

    if (type.status !== 'ACTIVE') {
      throw ApiException.validation([{ field: 'typeCongeId', rule: REFUS_DEMANDE.TYPE_INACTIF }]);
    }

    const decompte = await this.decomptes.calculer(employeId, entree);
    const autorisation = type.nature === 'AUTORISATION';
    // Une autorisation n'a pas de demi-journée à décompter ; son jour non
    // travaillé est refusé par les contrôles, avec son propre message.
    if (!autorisation && decompte.demiJournees <= 0) {
      // Une demande qui ne décompte rien n'est pas une demande : une semaine
      // entière de jours fériés ne se pose pas, elle est déjà chômée.
      throw ApiException.validation([{ field: 'debut', rule: 'demande-sans-jour-decompte' }]);
    }

    const justificatifId = await this.resoudreLeJustificatif(
      entree.justificatifId ?? null,
      acteurId,
    );

    /*
     * Qui validera, résolu **à la soumission** et figé (`HRP-063`, `CA-6`).
     *
     * Deux chemins, et le second est le défaut : si l'entreprise a dessiné
     * un circuit (`HRP-067`), c'est sa **première étape applicable** qui
     * désigne ; sinon, la cascade de `RG-CON-04`. L'absence de configuration
     * n'est pas une absence de circuit, c'est le circuit par défaut — aucune
     * entreprise n'a à configurer quoi que ce soit pour poser un congé.
     *
     * Le circuit retenu est **figé sur la demande** avec sa version : une
     * demande en cours poursuit celui qu'elle a commencé (`CA-5`).
     */
    const circuit = await this.workflows.enVigueur('CONGES');
    const demiJournees = autorisation ? 0 : decompte.demiJournees;
    const faits = { dureeJours: demiJournees / 2, typeCongeCode: type.code };
    const etape = circuit ? premiereEtape(circuit.etapes, faits) : null;

    const valideur = etape
      ? await this.workflows.resoudreEtape(etape, employeId, 'CONGES')
      : await this.valideurs.pour(employeId);

    const cree = await this.prisma.db.$transaction(async (tx) => {
      /*
       * `CA-5` — le verrou est pris **avant** de lire les demandes
       * existantes, et il porte sur le **dossier** et non sur le couple
       * (dossier, type) : `RG-CON-01` interdit le chevauchement tous types
       * confondus, et un verrou par type laisserait passer deux demandes
       * simultanées sur deux types différents aux mêmes dates. Celui de
       * `reserverDans` (`HRP-058`) est plus fin et vient après — toujours
       * dans cet ordre, donc sans interblocage possible.
       */
      await verrouillerLeDossier(tx as unknown as ClientSolde, employeId);

      const refus = premierRefus(
        await this.contexteDesControles(employeId, entree, {
          justificatifJoint: justificatifId !== null,
          client: tx as unknown as ClientDemandes,
        }),
      );
      if (refus) this.refuser(refus);

      const demande = await tx.leaveRequest.create({
        data: {
          tenantId: requireTenantId(),
          employeeId: employeId,
          leaveTypeId: entree.typeCongeId,
          startDate: versDate(entree.debut),
          endDate: versDate(entree.fin),
          startHalf: entree.debutDemiJournee === 'MATIN' ? 'MORNING' : 'AFTERNOON',
          endHalf: entree.finDemiJournee === 'MATIN' ? 'MORNING' : 'AFTERNOON',
          halfDays: demiJournees,
          title: entree.titre ?? null,
          startMinute: autorisation ? (entree.heureDebutMinutes ?? null) : null,
          durationMinutes: autorisation ? (entree.dureeMinutes ?? null) : null,
          status: 'PENDING',
          reason: entree.motif ?? null,
          waiverReason: entree.motifDerogation ?? null,
          proofFileId: justificatifId,
          approverUserId: valideur.userId,
          approverSource: SOURCE_VERS_BASE[valideur.source],
          // Les deux colonnes vont ensemble, et un `CHECK` le tient : une
          // demande suit un circuit à une étape donnée, ou n'en suit aucun.
          workflowId: etape ? (circuit?.id ?? null) : null,
          workflowStep: etape ? etape.position : null,
        },
        select: SELECTION,
      });

      // Dans **la même transaction** : un solde insuffisant doit emporter la
      // demande avec lui, sinon l'employé en garde une que rien n'honore.
      // Le verrou consultatif est pris là, et tenu jusqu'au commit.
      // Une autorisation se compte en heures : elle ne retient aucun jour.
      if (!autorisation) {
        await this.soldes.reserverDans(
          tx as unknown as ClientSolde,
          {
            employeId,
            typeCongeId: entree.typeCongeId,
            quantiteDemiJournees: demiJournees,
            /*
             * **Aujourd'hui, pas le premier jour du congé** (corrigé en
             * `HRP-062`). La réservation retient les jours *maintenant* : les
             * dater au début de l'absence les faisait sortir du solde affiché,
             * qui s'arrête au jour courant (`HRP-058`), alors que le contrôle
             * de réservation, lui, somme tout. L'écran montrait donc vingt
             * demi-journées disponibles là où quatre étaient déjà retenues —
             * et `consommer` date déjà la prise du jour où elle est décidée.
             */
            dateEffet: jourCourant(),
            demandeId: demande.id,
          },
          acteurId,
        );
      }

      const fiche = ficheDe(demande);
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.DEMANDE_CONGE,
          resourceId: fiche.id,
          actorUserId: acteurId,
          after: {
            typeCode: fiche.typeCode,
            debut: fiche.debut,
            fin: fiche.fin,
            demiJournees: fiche.demiJournees,
            ...(fiche.dureeMinutes === null ? {} : { dureeMinutes: fiche.dureeMinutes }),
          },
        },
        tx,
      );

      return fiche;
    });

    // **Hors de la transaction** : une panne du service de notification ne
    // doit pas faire perdre la demande — le valideur la retrouvera dans sa
    // file, la demande ne se repose pas (`HRP-055`).
    await this.notifierLeValideur(cree, valideur.aPrevenir);

    return cree;
  }

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  /**
   * Les demandes d'un dossier, les plus récentes d'abord.
   *
   * Aucun filtre écrit à la main : la portée d'autorisation (`LeaveRequest`
   * dans `SCOPED_MODELS`) fait que la demande d'un collègue n'existe pas.
   */
  async lister(employeId: string): Promise<DemandeFiche[]> {
    const lignes = await this.prisma.db.leaveRequest.findMany({
      where: { employeeId: employeId },
      select: SELECTION,
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
    });
    return lignes.map(ficheDe);
  }

  /**
   * Les demandes d'un dossier, sous la portée de la route (`HRP-040`).
   *
   * Le dossier est cherché **d'abord** : `Employee` et `LeaveRequest` sont tous
   * deux dans `SCOPED_MODELS`, et sans cette lecture un dossier hors portée
   * rendrait une liste vide au lieu d'un 404.
   */
  async listerDuDossier(employeId: string): Promise<DemandeFiche[]> {
    const dossier = await this.prisma.db.employee.findFirst({
      where: { id: employeId },
      select: { id: true },
    });
    if (!dossier) throw ApiException.notFound('employe');
    return this.lister(employeId);
  }

  async lire(id: string): Promise<DemandeFiche> {
    const ligne = await this.prisma.db.leaveRequest.findUnique({
      where: { id },
      select: SELECTION,
    });
    if (!ligne) throw ApiException.notFound('demande_conge');
    return ficheDe(ligne);
  }

  /** Le détail jour par jour d'une demande : il explique, il n'engage pas. */
  async detail(id: string): Promise<Decompte> {
    const ligne = await this.prisma.db.leaveRequest.findUnique({
      where: { id },
      select: { ...SELECTION, employeeId: true },
    });
    if (!ligne) throw ApiException.notFound('demande_conge');

    const fiche = ficheDe(ligne);
    return this.decomptes.calculer(ligne.employeeId, {
      typeCongeId: fiche.typeCongeId,
      debut: fiche.debut,
      fin: fiche.fin,
      debutDemiJournee: fiche.debutDemiJournee,
      finDemiJournee: fiche.finDemiJournee,
    });
  }

  // -------------------------------------------------------------------------
  // Détails
  // -------------------------------------------------------------------------

  /** Le service valide sa propre entrée : le contrôleur n'est pas le seul
   * chemin d'écriture (`HRP-036`). */
  private valider<T>(schema: { safeParse(valeur: unknown): SafeParse<T> }, saisie: unknown): T {
    const resultat = schema.safeParse(saisie);
    if (!resultat.success) throw ApiException.validation(toDetails(resultat.error));
    return resultat.data;
  }

  /**
   * Transforme un refus de contrôle en réponse HTTP.
   *
   * **409 et non 422** : la saisie est bien formée, c'est la **situation**
   * qui s'y oppose — un solde, une autre demande, une date passée. Un 422
   * dirait « cette valeur est mal écrite », et l'employé relirait son
   * formulaire au lieu de regarder son calendrier.
   *
   * Journalisé en `warn` et **non audité** : un contrôle qui joue est le
   * fonctionnement normal du produit, pas un acte métier à conserver.
   */
  private refuser(refus: RefusControle): never {
    logger.warn('Demande de congé refusée par un contrôle', {
      regle: refus.code,
      champ: refus.champ,
    });
    throw ApiException.conflict(`leave request rejected: ${refus.code}`, [
      { field: refus.champ, rule: refus.code, ...(refus.params ? { params: refus.params } : {}) },
    ]);
  }

  private async exigerType(typeCongeId: string): Promise<{
    code: string;
    nature: NatureConge;
    annualCapHalfDays: number | null;
    dailyCapMinutes: number | null;
    slotMinutes: number | null;
    deductsBalance: boolean;
    requiresProof: boolean;
    status: string;
    noticeDays: number;
    allowsWaiver: boolean;
    allowsBackdated: boolean;
  }> {
    const type = await this.prisma.db.leaveType.findUnique({
      where: { id: typeCongeId },
      select: {
        // `HRP-067` : le code entre dans les faits d'une condition d'étape.
        code: true,
        nature: true,
        annualCapHalfDays: true,
        dailyCapMinutes: true,
        slotMinutes: true,
        deductsBalance: true,
        requiresProof: true,
        status: true,
        noticeDays: true,
        allowsWaiver: true,
        allowsBackdated: true,
      },
    });
    if (!type) throw ApiException.notFound('type_conge');
    return type;
  }

  /** Partagé avec `DecisionCongesService` (`HRP-062`) : un seul auteur. */
  async disponible(employeId: string, typeCongeId: string): Promise<number> {
    const soldes = await this.soldes.soldes(employeId);
    return soldes.find((solde) => solde.typeCongeId === typeCongeId)?.disponibleDemiJournees ?? 0;
  }

  /**
   * Le justificatif désigné existe-t-il, et est-ce bien un justificatif ?
   *
   * Le domaine est vérifié et pas seulement l'existence : sans cela, un
   * identifiant de document employé passerait, et une pièce confidentielle se
   * retrouverait attachée à une demande que le manager peut ouvrir.
   */
  private async resoudreLeJustificatif(
    id: string | null,
    acteurId: string | null,
  ): Promise<string | null> {
    if (id === null) return null;

    const fichier = await this.prisma.db.file.findUnique({
      where: { id },
      select: { domain: true, uploadedByUserId: true, leaveRequest: { select: { id: true } } },
    });
    // La pièce de son auteur, et libre : celle d'un collègue, ou déjà jointe à
    // une autre demande, n'existe pas pour celle-ci.
    if (
      fichier?.domain !== 'conge_justificatif' ||
      fichier.uploadedByUserId !== acteurId ||
      fichier.leaveRequest !== null
    ) {
      throw ApiException.validation([
        { field: 'justificatifId', rule: REFUS_DEMANDE.JUSTIFICATIF_INTROUVABLE },
      ]);
    }
    return id;
  }

  /**
   * Les absences de l'équipe sur la période (`CA-6`, `RG-CON-05`).
   *
   * **Le nom, les dates, et rien d'autre.** Ni type, ni motif, ni couleur :
   * la règle n'est pas paramétrable, et le drapeau `visibleToColleagues` du
   * type (`HRP-056`) ne fait qu'ouvrir ou fermer la ligne — il ne lève jamais
   * l'anonymat du motif.
   *
   * « L'équipe » est ici l'ensemble des dossiers qui partagent le même
   * manager, le manager compris. La lecture **sort de la portée** : un
   * salarié en portée `propre` ne verrait que lui-même, et un calendrier
   * d'équipe qui ne montre que soi n'en est pas un. Ce qui rend la levée
   * acceptable est la projection — un nom et deux dates, comme l'annuaire
   * (`HRP-041`). L'isolation par entreprise, elle, n'est jamais levée.
   */
  async absencesEquipe(employeId: string, debut: string, fin: string): Promise<AbsenceCollegue[]> {
    return runWithoutAuthzScope(async () => {
      const moi = await this.prisma.db.employee.findUnique({
        where: { id: employeId },
        select: { managerId: true },
      });
      if (!moi?.managerId) return [];

      const lignes = await this.prisma.db.leaveRequest.findMany({
        where: {
          status: 'APPROVED',
          // Une autorisation d'une heure n'est pas une absence de l'équipe.
          durationMinutes: null,
          employeeId: { not: employeId },
          // Intersection d'intervalles : deux périodes se chevauchent si
          // chacune commence avant que l'autre ne finisse.
          startDate: { lte: versDate(fin) },
          endDate: { gte: versDate(debut) },
          leaveType: { visibleToColleagues: true },
          employee: {
            OR: [{ managerId: moi.managerId }, { id: moi.managerId }],
          },
        },
        select: {
          startDate: true,
          endDate: true,
          employeeId: true,
          employee: { select: { firstName: true, lastName: true } },
        },
        orderBy: [{ startDate: 'asc' }],
      });

      return lignes.map((ligne) => ({
        employeId: ligne.employeeId,
        nom: `${ligne.employee.firstName} ${ligne.employee.lastName}`,
        debut: jour(ligne.startDate),
        fin: jour(ligne.endDate),
      }));
    });
  }

  /**
   * Prévient qui doit traiter la demande.
   *
   * **Une liste et non un identifiant** : quand la cascade aboutit aux RH,
   * c'est une population qu'on prévient, et aucune de ces personnes n'en est
   * nommément chargée (`HRP-063`). Une liste vide ne prévient personne — une
   * entreprise sans responsable RH existe, c'est son premier jour.
   */
  private async notifierLeValideur(
    demande: DemandeFiche,
    destinataires: readonly string[],
  ): Promise<void> {
    if (destinataires.length === 0) return;

    const demandeur = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findUnique({
          where: { id: demande.employeId },
          select: { firstName: true, lastName: true },
        }),
    );

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER,
      destinataires: [...destinataires],
      resourceId: demande.id,
      variables: {
        demandeur: demandeur ? `${demandeur.firstName} ${demandeur.lastName}` : '',
        debut: demande.debut,
        fin: demande.fin,
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

export const SELECTION = {
  id: true,
  employeeId: true,
  leaveTypeId: true,
  startDate: true,
  endDate: true,
  startHalf: true,
  endHalf: true,
  halfDays: true,
  title: true,
  startMinute: true,
  durationMinutes: true,
  status: true,
  reason: true,
  proofFileId: true,
  approverUserId: true,
  approverSource: true,
  submittedAt: true,
  decidedAt: true,
  decisionReason: true,
  decidedByUserId: true,
  waiverReason: true,
  workflowId: true,
  workflowStep: true,
  leaveType: { select: { code: true, name: true, color: true, nature: true } },
} as const;

export interface LigneDemande {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  startDate: Date;
  endDate: Date;
  startHalf: string;
  endHalf: string;
  halfDays: number;
  title: string | null;
  startMinute: number | null;
  durationMinutes: number | null;
  status: string;
  reason: string | null;
  proofFileId: string | null;
  approverUserId: string | null;
  approverSource: string;
  submittedAt: Date;
  decidedAt: Date | null;
  decisionReason: string | null;
  decidedByUserId: string | null;
  waiverReason: string | null;
  workflowId: string | null;
  workflowStep: number | null;
  leaveType: { code: string; name: string; color: string; nature: NatureConge };
}

export function ficheDe(ligne: LigneDemande): DemandeFiche {
  return {
    id: ligne.id,
    employeId: ligne.employeeId,
    typeCongeId: ligne.leaveTypeId,
    typeCode: ligne.leaveType.code,
    typeLibelle: ligne.leaveType.name,
    typeCouleur: ligne.leaveType.color,
    typeNature: ligne.leaveType.nature,
    titre: ligne.title,
    heureDebutMinutes: ligne.startMinute,
    dureeMinutes: ligne.durationMinutes,
    debut: jour(ligne.startDate),
    fin: jour(ligne.endDate),
    debutDemiJournee: ligne.startHalf === 'MORNING' ? 'MATIN' : 'APRES_MIDI',
    finDemiJournee: ligne.endHalf === 'MORNING' ? 'MATIN' : 'APRES_MIDI',
    demiJournees: ligne.halfDays,
    statut: STATUT_DEPUIS_BASE[ligne.status] ?? 'EN_ATTENTE',
    motif: ligne.reason,
    justificatifId: ligne.proofFileId,
    valideurId: ligne.approverUserId,
    valideurSource: SOURCE_DEPUIS_BASE[ligne.approverSource] ?? 'RH',
    soumiseLe: ligne.submittedAt.toISOString(),
    decideLe: ligne.decidedAt?.toISOString() ?? null,
    motifDerogation: ligne.waiverReason,
    workflowId: ligne.workflowId,
    etapeCircuit: ligne.workflowStep,
  };
}

/**
 * L'énumération PostgreSQL est en anglais, le contrat d'API en français.
 *
 * Une table explicite plutôt qu'une convention de nommage : le jour où un
 * statut s'ajoute, l'absence de sa ligne se voit, là où une transformation
 * mécanique aurait produit une chaîne plausible et fausse.
 */
/** L'inverse de `SOURCE_VERS_BASE`. Une table, pas une convention de nom. */
const SOURCE_DEPUIS_BASE: Readonly<Record<string, SourceValideur>> = {
  MANAGER: 'MANAGER',
  DELEGATE: 'DELEGUE',
  HR: 'RH',
};

export const STATUT_DEPUIS_BASE: Readonly<Record<string, StatutDemande>> = {
  DRAFT: 'BROUILLON',
  PENDING: 'EN_ATTENTE',
  APPROVED: 'VALIDEE',
  REJECTED: 'REFUSEE',
  CANCELLED: 'ANNULEE',
};

export function versDate(jourCivil: string): Date {
  return new Date(`${jourCivil}T00:00:00.000Z`);
}

export function jour(date: Date): string {
  return date.toISOString().slice(0, 10);
}
