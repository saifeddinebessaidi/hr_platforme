import {
  NOTIFICATION_TYPES,
  PERMISSION_PAR_PORTE,
  REFUS_CIRCUIT_PRIME,
  STATUTS_EN_CIRCUIT,
  ISSUE_RENVOI_LIGNE,
  MOTIFS_ECARTEMENT_PRIME,
  PERMISSIONS,
  REFUS_PAR_MOTIF_ECARTEMENT,
  acteursEcartesDeLEtape,
  anomaliesDeLigne,
  comparerManagers,
  ecartPourCent,
  motifEcartement,
  cheminDePrime,
  entreeEnCircuit,
  issueAccordee,
  issueRenvoiLot,
  porteDeLEtape,
  type ActionCircuitPrime,
  type DeciderLotPrimeInput,
  type DecisionLotPrime,
  type DetailCalculPrime,
  type FilePrimes,
  type LignePrimeEnCircuit,
  type EtapeHistoriquePrime,
  type EtapeWorkflow,
  type GesteCircuitPrime,
  type IssuePrime,
  type MotifEcartementPrime,
  type LotPrime,
  type NotificationType,
  type PortePrime,
  type StatutRecommandationPrime,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type EntreeAudit } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { PopulationService } from '../workflow/population.service';
import { WorkflowService } from '../workflow/workflow.service';
import { BudgetsPrimeService } from './budgets.service';
import { exerciceDe } from './exercice';

type ClientTransaction = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];

/** Le circuit en vigueur au moment d'une soumission, `null` : l'implicite. */
export type CircuitPrime = { id: string; etapes: EtapeWorkflow[] } | null;

/** Une prime qui entre en circuit : ce que la soumission sait d'elle. */
export interface PrimeASoumettre {
  id: string;
  montantCentimes: number;
}

/** Ce qu'il faudra annoncer une fois la soumission validée. */
export interface EntreeEnCircuit {
  ids: readonly string[];
}

/** Une prime d'un lot, telle que la décision la lit. */
interface LigneLot {
  id: string;
  employeeId: string;
  campaignId: string;
  departmentId: string;
  recommenderUserId: string;
  amountCents: number | null;
  suggestedAmountCents: number | null;
  justification: string | null;
  status: StatutRecommandationPrime;
  currentStepPosition: number | null;
  workflowId: string | null;
  evaluationId: string | null;
  policyId: string | null;
  calculationDetail: unknown;
  employee: { userId: string | null; firstName: string; lastName: string };
  campaign: { name: string; periodEnd: Date };
  department: { name: string };
}

/** Un mouvement décidé, avant d'être écrit. */
interface Mouvement {
  ligne: LigneLot;
  action: ActionCircuitPrime;
  issue: IssuePrime;
  motif: string | null;
}

/** Une prime que la séparation laisse sans personne pour la trancher. */
interface PrimeSansActeur {
  ligne: LigneLot;
  position: number;
  porte: PortePrime;
  ecartes: readonly string[];
}

/** Aucun écartement : le compteur de départ d'un lot (`HRP-123`, `CA-7`). */
function aucunEcartement(): Record<MotifEcartementPrime, number> {
  return Object.fromEntries(MOTIFS_ECARTEMENT_PRIME.map((motif) => [motif, 0])) as Record<
    MotifEcartementPrime,
    number
  >;
}

const SELECTION_LIGNE = {
  id: true,
  employeeId: true,
  campaignId: true,
  departmentId: true,
  recommenderUserId: true,
  amountCents: true,
  suggestedAmountCents: true,
  justification: true,
  status: true,
  currentStepPosition: true,
  workflowId: true,
  evaluationId: true,
  policyId: true,
  calculationDetail: true,
  employee: { select: { userId: true, firstName: true, lastName: true } },
  campaign: { select: { name: true, periodEnd: true } },
  department: { select: { name: true } },
} as const;

/**
 * Circuit RH → Finance → autorisation des primes (HRP-122, `EXI-PRI-04`).
 *
 * **Le moteur de `HRP-067` est réutilisé, pas réimplémenté.** Ce service ne
 * calcule aucun parcours : `cheminDePrime` passe par `cheminDeLaDemande`, et
 * qui tient une étape est la réponse de `WorkflowService.resoudreEtape`,
 * avec son tamis et son report au niveau supérieur. Ce qui est à lui est ce
 * qu'une prime a de propre — deux portes, un lot, un budget.
 *
 * Cinq décisions portent ce service.
 *
 * **Un lot se dérive, il ne se stocke pas** : « les primes de cette campagne,
 * de ce département, à cette étape ». Une table de lots se serait périmée au
 * premier renvoi de ligne (`CA-6`), qui fait repartir une prime seule pendant
 * que ses voisines avancent.
 *
 * **La porte est choisie par la route, et la route déclare sa permission**
 * (`HRP-017`) : `…/valider` exige `primes.prime.valider`, `…/approuver`
 * exige `primes.prime.approuver`. Un endpoint unique aurait dû choisir l'une
 * des deux, et la plus ouverte aurait laissé les RH approuver. Une porte
 * appelée sur un lot qui attend l'autre est un **409** qui nomme la bonne.
 *
 * **Le circuit dit qui doit, la permission et la portée disent qui peut**
 * (`HRP-067`). Une étape qui nomme une personne ou un rôle les désigne, et
 * eux seuls ; une étape de **population** — les RH, la Finance — laisse la
 * permission décider, parce que la population est exactement « qui détient
 * ce droit ». Le lot est lu **sous la portée de la route** : un approbateur
 * attribué sur un département ne voit, et ne tranche, que le sien.
 *
 * **`CA-3` engage le budget dans la transaction de la décision**
 * (`HRP-119`) : `controlerDans` pose le verrou, relit l'approuvé et refuse un
 * dépassement **avant** que la première prime change de statut — l'ordre
 * inverse laisserait deux approbations simultanées lire le même disponible.
 * Le montant contrôlé est celui des primes **effectivement autorisées**, les
 * lignes rejetées n'y entrant pas (`CA-5`).
 *
 * **Tout geste laisse deux traces** : une ligne d'historique (`CA-7`), que le
 * manager relit, et une entrée d'audit par prime, que le contrôle relit
 * (`HRP-106`, même partage). Les notifications partent **après** le commit
 * (`HRP-060`).
 */
@Injectable()
export class CircuitPrimeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly workflows: WorkflowService,
    private readonly notifications: NotificationService,
    private readonly budgets: BudgetsPrimeService,
    private readonly populations: PopulationService,
  ) {}

  // -------------------------------------------------------------------------
  // CA-1 — l'entrée en circuit
  // -------------------------------------------------------------------------

  /** La version qui s'appliquera aux primes soumises maintenant. */
  async circuitEnVigueur(): Promise<CircuitPrime> {
    return this.workflows.enVigueur('PRIMES');
  }

  /**
   * Fait entrer des primes en circuit, **dans la transaction de la
   * soumission** (`reserverDans`, `avancerDans`, même forme).
   *
   * La version est **figée** sur chaque prime (`HRP-067`, `CA-5`), et chaque
   * prime part de la première étape de **son** chemin — un circuit dont une
   * étape vise « plus de 5 000 € » n'a pas le même pour toutes les lignes.
   *
   * Rend le nombre de primes réellement passées : une seule ligne qui ne
   * serait plus en brouillon et c'est la soumission entière qui doit tomber,
   * l'appelant le décide.
   */
  async entrerDans(
    tx: ClientTransaction,
    primes: readonly PrimeASoumettre[],
    circuit: CircuitPrime,
    acteurId: string,
  ): Promise<number> {
    const maintenant = new Date();
    const parEtape = new Map<number, string[]>();
    for (const prime of primes) {
      const chemin = cheminDePrime(circuit?.etapes ?? null, prime.montantCentimes);
      const { position } = entreeEnCircuit(chemin);
      const groupe = parEtape.get(position as number) ?? [];
      groupe.push(prime.id);
      parEtape.set(position as number, groupe);
    }

    let passees = 0;
    for (const [position, ids] of parEtape) {
      const mises = await tx.bonusRecommendation.updateMany({
        where: { id: { in: ids }, status: 'BROUILLON' },
        data: {
          status: 'RECOMMANDEE',
          recommendedAt: maintenant,
          workflowId: circuit?.id ?? null,
          currentStepPosition: position,
        },
      });
      passees += mises.count;
    }

    await tx.bonusRecommendationStep.createMany({
      data: primes.map((prime) => ({
        tenantId: requireTenantId(),
        recommendationId: prime.id,
        action: 'SOUMISE' as const,
        position: null,
        fromStatus: 'BROUILLON' as const,
        toStatus: 'RECOMMANDEE' as const,
        amountCents: prime.montantCentimes,
        reason: null,
        actorUserId: acteurId,
      })),
    });

    return passees;
  }

  /** `CA-1` — après le commit : la première étape est prévenue. */
  async annoncerEntree(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.bonusRecommendation.findMany({
          where: { id: { in: [...ids] } },
          select: SELECTION_LIGNE,
        }),
    );
    await this.prevenirLesEtapes(lignes as LigneLot[]);
  }

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  /**
   * Les lots en circuit, **sous la portée de la route** (`HRP-017`) : qui
   * voit quoi n'a pas une ligne de code ici. `BonusRecommendation` est dans
   * `SCOPED_MODELS` (`HRP-120`), et aucune permission `primes.*` n'est
   * détenue en portée `propre` — nul ne voit donc sa propre prime passer.
   */
  async lots(acteurId: string): Promise<LotPrime[]> {
    const lignes = (await this.prisma.db.bonusRecommendation.findMany({
      where: { status: { in: [...STATUTS_EN_CIRCUIT] } },
      select: SELECTION_LIGNE,
      orderBy: [{ campaignId: 'asc' }, { departmentId: 'asc' }, { id: 'asc' }],
    })) as LigneLot[];

    const [chemins, gestes, devise, seuils, recommandeurs] = await Promise.all([
      this.cheminsDe(lignes),
      this.gestesDe(lignes.map((ligne) => ligne.id)),
      this.devise(),
      this.seuilsDes(lignes.map((ligne) => ligne.policyId)),
      this.nomsDesComptes([...new Set(lignes.map((ligne) => ligne.recommenderUserId))]),
    ]);
    const lots = new Map<
      string,
      LotPrime & { lignes: LignePrimeEnCircuit[]; finDePeriode: Date }
    >();

    for (const ligne of lignes) {
      const position = ligne.currentStepPosition as number;
      const porte = porteDeLEtape(chemins.get(ligne.id) ?? [], position);
      if (porte === null) continue;

      const cle = `${ligne.campaignId}|${ligne.departmentId}|${String(position)}|${porte}`;
      const lot = lots.get(cle) ?? {
        campagneId: ligne.campaignId,
        campagneNom: ligne.campaign.name,
        departementId: ligne.departmentId,
        departementNom: ligne.department.name,
        etape: position,
        porte,
        devise,
        totalCentimes: 0,
        lignes: [],
        budget: null,
        lignesEnAnomalie: 0,
        ecartees: aucunEcartement(),
        finDePeriode: ligne.campaign.periodEnd,
      };
      lots.set(cle, lot);

      /*
       * `HRP-123`, `CA-7` — ce que l'appelant ne peut pas traiter **n'y
       * figure pas**, et le lot dit combien et pourquoi. Le lot reste, même
       * vide pour lui : le faire disparaître laisserait croire que rien
       * n'attend, alors que quelqu'un d'autre doit trancher.
       */
      const motif = this.motifPour(ligne, gestes, position, acteurId);
      if (motif !== null) {
        (lot.ecartees as Record<MotifEcartementPrime, number>)[motif] += 1;
        continue;
      }

      const montant = ligne.amountCents ?? 0;
      const detail = (ligne.calculationDetail as DetailCalculPrime | null) ?? null;
      const anomalies = anomaliesDeLigne({
        montantCentimes: montant,
        montantSuggereCentimes: ligne.suggestedAmountCents,
        seuilJustification: ligne.policyId ? (seuils.get(ligne.policyId) ?? null) : null,
        evaluationFinalisee: ligne.evaluationId !== null,
      });
      lot.totalCentimes += montant;
      if (anomalies.length > 0) lot.lignesEnAnomalie += 1;
      lot.lignes.push({
        recommandationId: ligne.id,
        employeId: ligne.employeeId,
        employeNom: `${ligne.employee.firstName} ${ligne.employee.lastName}`,
        montantCentimes: montant,
        montantSuggereCentimes: ligne.suggestedAmountCents,
        ecartPourCent: ecartPourCent(montant, ligne.suggestedAmountCents),
        justification: ligne.justification,
        statut: ligne.status,
        scorePourCent: detail?.scorePourCent ?? null,
        evaluationFinalisee: ligne.evaluationId !== null,
        anomalies,
        recommandeurId: ligne.recommenderUserId,
        recommandeurNom: recommandeurs.get(ligne.recommenderUserId) ?? '',
      });
    }

    /*
     * `HRP-124`, `CA-1` — l'enveloppe se lit par **la fonction du suivi**
     * (`HRP-119`), une par couple département × exercice : le disponible est
     * celui que `controlerDans` confrontera à l'approbation, jamais un
     * second calcul qui aurait annoncé « dans l'enveloppe » devant un refus.
     */
    const suivis = new Map<string, Awaited<ReturnType<BudgetsPrimeService['suiviDe']>>>();
    for (const lot of lots.values()) {
      const exercice = exerciceDe(lot.finDePeriode);
      const cle = `${lot.departementId}|${String(exercice)}`;
      if (!suivis.has(cle))
        suivis.set(cle, await this.budgets.suiviDe(lot.departementId, exercice));
      const suivi = suivis.get(cle) ?? null;
      lot.budget =
        suivi === null
          ? null
          : {
              plafondCentimes: suivi.plafondCentimes,
              approuveCentimes: suivi.approuveCentimes,
              disponibleCentimes: suivi.disponibleCentimes,
              ecartCentimes: suivi.disponibleCentimes - lot.totalCentimes,
              depassement: lot.totalCentimes > suivi.disponibleCentimes,
            };
    }

    return [...lots.values()].map(({ finDePeriode: _finDePeriode, ...lot }) => lot);
  }

  /**
   * `HRP-124` — la file d'**une porte** : ses lots, filtrés par la
   * séparation des tâches (`HRP-123`), et la comparaison des managers sur
   * les lignes que l'appelant peut traiter (`CA-6`).
   *
   * Deux routes et non une, chacune déclarant la permission de sa porte
   * (`HRP-017`) : `CA-8` n'a pas une ligne de code ici — sans
   * `primes.prime.approuver`, la file de la Finance répond 403 avant d'être
   * lue.
   */
  async file(porte: PortePrime, acteurId: string): Promise<FilePrimes> {
    const lots = (await this.lots(acteurId)).filter((lot) => lot.porte === porte);
    return {
      porte,
      lots,
      comparaison: comparerManagers(lots.flatMap((lot) => lot.lignes)),
    };
  }

  /**
   * `CA-7` — le circuit complet d'une prime : acteurs, dates, motifs.
   *
   * La prime est lue **sous la portée** de la route : un dossier hors
   * périmètre répond 404, jamais une liste vide (`HRP-045`). L'historique,
   * lui, se lit hors portée — il appartient à la prime, et ce sont les
   * **noms des acteurs** qu'on vient y chercher, qui peuvent être rattachés
   * ailleurs.
   */
  async historique(recommandationId: string): Promise<EtapeHistoriquePrime[]> {
    const prime = await this.prisma.db.bonusRecommendation.findFirst({
      where: { id: recommandationId },
      select: { id: true },
    });
    if (!prime) throw ApiException.notFound('recommandation_prime');

    return runWithoutAuthzScope(async () => {
      const gestes = await this.prisma.db.bonusRecommendationStep.findMany({
        where: { recommendationId: recommandationId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });

      const acteurs = [
        ...new Set(gestes.flatMap((geste) => (geste.actorUserId ? [geste.actorUserId] : []))),
      ];
      const noms = await this.nomsDesComptes(acteurs);

      return gestes.map((geste) => ({
        action: geste.action,
        position: geste.position,
        depuis: geste.fromStatus,
        vers: geste.toStatus,
        montantCentimes: geste.amountCents,
        motif: geste.reason,
        acteurId: geste.actorUserId,
        acteurNom: geste.actorUserId ? (noms.get(geste.actorUserId) ?? null) : null,
        le: geste.createdAt.toISOString(),
      }));
    });
  }

  // -------------------------------------------------------------------------
  // CA-2 à CA-6 — la décision sur un lot
  // -------------------------------------------------------------------------

  /**
   * Accorde un lot en en rejetant des lignes, ou le renvoie d'un cran.
   *
   * **Un seul chemin pour les deux portes** (`HRP-062`, `HRP-106`, même
   * engagement) : ce qui les distingue — la permission, le budget, la
   * notification — est une donnée, pas une méthode. Deux méthodes auraient
   * fini par ne plus verrouiller dans le même ordre ni auditer pareil.
   */
  async decider(
    porte: PortePrime,
    campagneId: string,
    departementId: string,
    entree: DeciderLotPrimeInput,
    acteurId: string,
  ): Promise<DecisionLotPrime> {
    const lues = (await this.prisma.db.bonusRecommendation.findMany({
      where: {
        campaignId: campagneId,
        departmentId: departementId,
        currentStepPosition: entree.etape,
        status: { in: [...STATUTS_EN_CIRCUIT] },
      },
      select: SELECTION_LIGNE,
    })) as LigneLot[];
    if (lues.length === 0) throw ApiException.notFound('lot_prime');

    const chemins = await this.cheminsDe(lues);
    const lot = lues.filter(
      (ligne) => porteDeLEtape(chemins.get(ligne.id) ?? [], entree.etape) === porte,
    );
    if (lot.length === 0) {
      // Le lot existe, il attend l'autre porte : le dire plutôt que 404, sans
      // quoi la Finance chercherait un lot que les RH n'ont pas encore vu.
      throw ApiException.conflict(REFUS_CIRCUIT_PRIME.MAUVAISE_PORTE, [
        { field: 'etape', rule: REFUS_CIRCUIT_PRIME.MAUVAISE_PORTE, params: { porte } },
      ]);
    }

    const gestes = await this.gestesDe(lot.map((ligne) => ligne.id));
    const { traitables, ecartees } = await this.separer(lot, gestes, entree, acteurId);
    await this.refuserSiPasSonEtape(traitables, chemins, gestes, entree.etape, porte, acteurId);

    const mouvements = this.mouvementsDe(traitables, chemins, entree);
    const autorisees = mouvements.filter((m) => m.issue.statut === 'AUTORISEE');
    const premiere = traitables[0] as LigneLot;
    const exercice = exerciceDe(premiere.campaign.periodEnd);

    await this.prisma.db.$transaction(async (tx) => {
      // `CA-3`, `HRP-119` — le verrou et le contrôle **avant** toute écriture.
      if (autorisees.length > 0) {
        const montant = autorisees.reduce((somme, m) => somme + (m.ligne.amountCents ?? 0), 0);
        await this.budgets.controlerDans(tx, departementId, exercice, montant);
      }

      await this.ecrireDans(tx, mouvements, entree.etape, acteurId);
    });

    await this.annoncerDecision(mouvements);

    return {
      accordees: mouvements.filter((m) => m.action === 'ACCORDEE').length,
      autorisees: autorisees.length,
      renvoyees: mouvements.filter((m) => m.action !== 'ACCORDEE').length,
      ecartees,
    };
  }

  /** Ce que la décision fait de chaque prime — pur, avant toute écriture. */
  private mouvementsDe(
    lot: readonly LigneLot[],
    chemins: ReadonlyMap<string, EtapeWorkflow[]>,
    entree: DeciderLotPrimeInput,
  ): Mouvement[] {
    if (entree.decision === 'RENVOYEE') {
      return lot.map((ligne) => ({
        ligne,
        action: 'RENVOYEE_LOT',
        issue: issueRenvoiLot(chemins.get(ligne.id) ?? [], entree.etape),
        motif: entree.motif ?? null,
      }));
    }

    // `CA-5` — une ligne rejetée doit appartenir **à ce lot** : un
    // identifiant d'ailleurs ne doit ni passer en silence ni renvoyer une
    // prime qu'on n'avait pas sous les yeux.
    const rejets = new Map(entree.rejets.map((rejet) => [rejet.recommandationId, rejet.motif]));
    const connues = new Set(lot.map((ligne) => ligne.id));
    const etrangeres = [...rejets.keys()].filter((id) => !connues.has(id));
    if (etrangeres.length > 0) {
      throw ApiException.validation(
        etrangeres.map((id) => ({
          field: `rejets.${id}`,
          rule: REFUS_CIRCUIT_PRIME.LIGNE_HORS_LOT,
        })),
      );
    }

    return lot.map((ligne) => {
      const motif = rejets.get(ligne.id);
      if (motif !== undefined) {
        // `CA-6` — au manager, sans bloquer les autres.
        return { ligne, action: 'RENVOYEE_LIGNE', issue: ISSUE_RENVOI_LIGNE, motif };
      }
      return {
        ligne,
        action: 'ACCORDEE',
        issue: issueAccordee(chemins.get(ligne.id) ?? [], entree.etape),
        motif: null,
      };
    });
  }

  /**
   * Écrit les mouvements : statuts, historique, audit — **une transaction**.
   *
   * La concurrence se tranche **par l'étape de départ** (`HRP-062`, `HRP-082`,
   * même technique) : chaque `updateMany` est conditionné à la position lue,
   * si bien que de deux décisions simultanées sur le même lot, la seconde ne
   * trouve plus ses lignes et tombe en entier.
   */
  private async ecrireDans(
    tx: ClientTransaction,
    mouvements: readonly Mouvement[],
    etape: number,
    acteurId: string,
  ): Promise<void> {
    const maintenant = new Date();
    const groupes = new Map<string, { issue: IssuePrime; ids: string[] }>();
    for (const mouvement of mouvements) {
      const cle = `${mouvement.issue.statut}|${String(mouvement.issue.position)}`;
      const groupe = groupes.get(cle) ?? { issue: mouvement.issue, ids: [] };
      groupe.ids.push(mouvement.ligne.id);
      groupes.set(cle, groupe);
    }

    for (const { issue, ids } of groupes.values()) {
      const mises = await tx.bonusRecommendation.updateMany({
        where: {
          id: { in: ids },
          currentStepPosition: etape,
          status: { in: [...STATUTS_EN_CIRCUIT] },
        },
        data: {
          status: issue.statut,
          currentStepPosition: issue.position,
          ...(issue.statut === 'BROUILLON' ? { workflowId: null } : {}),
          ...(issue.statut === 'AUTORISEE' ? { authorizedAt: maintenant } : {}),
        },
      });
      if (mises.count !== ids.length) {
        throw ApiException.conflict(REFUS_CIRCUIT_PRIME.LOT_MODIFIE, [
          { field: 'etape', rule: REFUS_CIRCUIT_PRIME.LOT_MODIFIE, params: { etape } },
        ]);
      }
    }

    await tx.bonusRecommendationStep.createMany({
      data: mouvements.map((m) => ({
        tenantId: requireTenantId(),
        recommendationId: m.ligne.id,
        action: m.action,
        position: etape,
        fromStatus: m.ligne.status,
        toStatus: m.issue.statut,
        amountCents: m.ligne.amountCents ?? 0,
        reason: m.motif,
        actorUserId: acteurId,
      })),
    });

    /*
     * Un verbe par nature de geste (`HRP-080`, `HRP-106`) : franchir une
     * étape n'est pas autoriser, et renvoyer n'est ni l'un ni l'autre —
     * chercher les autorisations parmi les étapes franchies reviendrait à ne
     * pas les avoir consignées. Le **montant** est dans l'entrée : c'est ce
     * que la spécification demande de chaque transition.
     */
    const entrees: EntreeAudit[] = mouvements.map((m) => ({
      resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
      resourceId: m.ligne.id,
      action:
        m.action !== 'ACCORDEE'
          ? AUDIT_ACTIONS.RENVOYER
          : m.issue.statut === 'AUTORISEE'
            ? AUDIT_ACTIONS.DECIDER
            : AUDIT_ACTIONS.ETAPE_FRANCHIE,
      actorUserId: acteurId,
      before: { statut: m.ligne.status, etape, montantCentimes: m.ligne.amountCents },
      after: { statut: m.issue.statut, etape: m.issue.position, geste: m.action },
      reason: m.motif,
    }));
    await this.audit.consignerPlusieurs(entrees, tx);
  }

  // -------------------------------------------------------------------------
  // Les refus
  // -------------------------------------------------------------------------

  /**
   * `HRP-123` — la séparation des tâches, **prime par prime** (`RG-PRI-03`).
   *
   * Deux règles et non une : nul ne traite **sa propre** prime, nul ne traite
   * **deux étapes** du même dossier. Elles portent sur les **acteurs
   * effectifs**, relus dans l'historique, et jamais sur les rôles — dans une
   * PME le même compte est Manager, RH et Finance (`CA-1`, `CA-3`).
   *
   * **Ce qu'on ne peut pas traiter reste à l'étape, sans bloquer le reste**
   * (`HRP-122`, `CA-6`, même principe) : la liste de l'appelant ne le lui
   * montre pas (`CA-7`), et l'approbation d'un lot ne l'emporte pas. Trois cas
   * sont en revanche **refusés**, parce qu'ils visent nommément ce que la
   * règle interdit (`CA-5`, le contournement par appel direct) : un lot dont
   * aucune prime n'est traitable, un rejet de ligne portant sur une prime
   * écartée, et un renvoi du lot entier qui en contient une — renvoyer est
   * traiter. **403 et non 404** : ces primes sont dans un lot qu'il voit
   * (`HRP-085`, même partage).
   *
   * **Chaque écartement est consigné** (`CA-6`) — utilisateur, étape,
   * dossier —, refusé ou non : « a-t-il tenté ? » est la question d'un
   * auditeur, et une approbation de lot qui contournait sa propre prime est
   * précisément une tentative. Écrit **avant** la décision et hors de sa
   * transaction : une décision qui échoue ensuite ne doit pas effacer la
   * trace de ce qu'on a tenté (`HRP-106`).
   */
  private async separer(
    lot: readonly LigneLot[],
    gestes: ReadonlyMap<string, GesteCircuitPrime[]>,
    entree: DeciderLotPrimeInput,
    acteurId: string,
  ): Promise<{
    traitables: LigneLot[];
    ecartees: { recommandationId: string; motif: MotifEcartementPrime }[];
  }> {
    const traitables: LigneLot[] = [];
    const ecartees: { recommandationId: string; motif: MotifEcartementPrime }[] = [];
    for (const ligne of lot) {
      const motif = this.motifPour(ligne, gestes, entree.etape, acteurId);
      if (motif === null) traitables.push(ligne);
      else ecartees.push({ recommandationId: ligne.id, motif });
    }
    if (ecartees.length === 0) return { traitables, ecartees };

    await this.audit.consignerPlusieurs(
      ecartees.map(({ recommandationId, motif }) => ({
        action: AUDIT_ACTIONS.SEPARATION_REFUSEE,
        resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
        resourceId: recommandationId,
        actorUserId: acteurId,
        before: null,
        after: { regle: REFUS_PAR_MOTIF_ECARTEMENT[motif], motif, etape: entree.etape },
      })),
    );

    const rejetees = new Set(entree.rejets.map((rejet) => rejet.recommandationId));
    const visee = ecartees.find(({ recommandationId }) => rejetees.has(recommandationId));
    const refus =
      traitables.length === 0
        ? (ecartees[0] as (typeof ecartees)[number])
        : entree.decision === 'RENVOYEE'
          ? (ecartees[0] as (typeof ecartees)[number])
          : visee;
    if (refus) {
      const regle = REFUS_PAR_MOTIF_ECARTEMENT[refus.motif];
      throw ApiException.forbidden(
        regle,
        ecartees.map(({ recommandationId, motif }) => ({
          field: `lignes.${recommandationId}`,
          rule: REFUS_PAR_MOTIF_ECARTEMENT[motif],
          params: { etape: entree.etape },
        })),
      );
    }

    return { traitables, ecartees };
  }

  /** Le motif qui écarte ce compte de cette prime à cette étape, ou `null`. */
  private motifPour(
    ligne: LigneLot,
    gestes: ReadonlyMap<string, GesteCircuitPrime[]>,
    position: number,
    acteurId: string,
  ): MotifEcartementPrime | null {
    return motifEcartement({
      acteurUserId: acteurId,
      titulaireUserId: ligne.employee.userId,
      recommandeurUserId: ligne.recommenderUserId,
      gestes: gestes.get(ligne.id) ?? [],
      position,
    });
  }

  /**
   * L'étape désigne-t-elle ce compte, **pour chaque prime du lot** ?
   *
   * Une étape de population laisse la permission décider (voir l'en-tête) ;
   * une étape nominative — une personne, un rôle, un manager — n'est tenue
   * que par ceux qu'elle désigne. Les acteurs des autres étapes du cycle sont
   * écartés de la désignation (`HRP-123`) : le circuit monte alors d'un
   * niveau plutôt que de désigner quelqu'un que la séparation refuserait.
   */
  private async refuserSiPasSonEtape(
    lot: readonly LigneLot[],
    chemins: ReadonlyMap<string, EtapeWorkflow[]>,
    gestes: ReadonlyMap<string, GesteCircuitPrime[]>,
    position: number,
    porte: PortePrime,
    acteurId: string,
  ): Promise<void> {
    for (const ligne of lot) {
      const etape = (chemins.get(ligne.id) ?? []).find((e) => e.position === position);
      if (!etape) continue;

      const resolution = await this.workflows.resoudreEtape(
        etape,
        ligne.employeeId,
        'PRIMES',
        acteursEcartesDeLEtape(gestes.get(ligne.id) ?? [], position, ligne.recommenderUserId),
        PERMISSION_PAR_PORTE[porte],
      );
      const designe =
        resolution.source === 'RH' ||
        resolution.userId === acteurId ||
        resolution.aPrevenir.includes(acteurId);
      if (designe) continue;

      throw ApiException.forbidden(REFUS_CIRCUIT_PRIME.PAS_SON_ETAPE, [
        { field: 'acteur', rule: REFUS_CIRCUIT_PRIME.PAS_SON_ETAPE, params: { etape: position } },
      ]);
    }
  }

  // -------------------------------------------------------------------------
  // Les annonces, après le commit
  // -------------------------------------------------------------------------

  private async annoncerDecision(mouvements: readonly Mouvement[]): Promise<void> {
    const enCircuit = mouvements.filter((m) => m.issue.position !== null);
    const auManager = mouvements.filter((m) => m.issue.statut === 'BROUILLON');
    const autorisees = mouvements.filter((m) => m.issue.statut === 'AUTORISEE');

    // `CA-2` — l'étape suivante est prévenue ; `CA-4` — un lot revenu d'un
    // cran l'est par un type à lui, vers celui qui l'avait validé.
    const avancees = enCircuit.filter((m) => m.action === 'ACCORDEE');
    await this.prevenirLesEtapes(
      avancees.map((m) => ({ ...m.ligne, currentStepPosition: m.issue.position })),
    );

    const revenues = enCircuit.filter((m) => m.action === 'RENVOYEE_LOT');
    if (revenues.length > 0) await this.prevenirLeValideurPrecedent(revenues);

    // `CA-4`, `CA-6` — le manager, qui seul corrige un montant.
    await this.prevenirLesAuteurs(auManager, NOTIFICATION_TYPES.PRIMES_RECOMMANDATION_RENVOYEE);
    // `CA-3` — l'autorisation, à qui a recommandé.
    await this.prevenirLesAuteurs(autorisees, NOTIFICATION_TYPES.PRIMES_PRIMES_AUTORISEES);
  }

  /** Les primes qui attendent une étape : ceux qu'elle désigne sont prévenus. */
  private async prevenirLesEtapes(lignes: readonly LigneLot[]): Promise<void> {
    if (lignes.length === 0) return;
    const [chemins, gestes] = await Promise.all([
      this.cheminsDe(lignes),
      this.gestesDe(lignes.map((ligne) => ligne.id)),
    ]);

    const lots = new Map<
      string,
      { porte: PortePrime; lignes: LigneLot[]; destinataires: Set<string> }
    >();
    const sansActeur: PrimeSansActeur[] = [];
    for (const ligne of lignes) {
      const position = ligne.currentStepPosition;
      if (position === null) continue;
      const chemin = chemins.get(ligne.id) ?? [];
      const porte = porteDeLEtape(chemin, position);
      const etape = chemin.find((e) => e.position === position);
      if (porte === null || !etape) continue;

      // `HRP-123` — les acteurs des autres étapes sont écartés **de la
      // désignation** : le moteur monte alors au N+2, puis à la population,
      // plutôt que de prévenir quelqu'un que la séparation refusera.
      const ecartes = acteursEcartesDeLEtape(
        gestes.get(ligne.id) ?? [],
        position,
        ligne.recommenderUserId,
      );
      const resolution = await this.workflows.resoudreEtape(
        etape,
        ligne.employeeId,
        'PRIMES',
        ecartes,
        PERMISSION_PAR_PORTE[porte],
      );

      const cle = `${ligne.campaignId}|${ligne.departmentId}|${String(position)}|${porte}`;
      const lot = lots.get(cle) ?? { porte, lignes: [], destinataires: new Set<string>() };
      lot.lignes.push(ligne);
      for (const userId of resolution.aPrevenir) lot.destinataires.add(userId);
      lots.set(cle, lot);

      if (resolution.aPrevenir.length === 0) {
        sansActeur.push({ ligne, position, porte, ecartes });
      }
    }

    await this.escalader(sansActeur);

    for (const lot of lots.values()) {
      const type =
        lot.porte === 'APPROBATION_FINANCE'
          ? NOTIFICATION_TYPES.PRIMES_PRIME_A_APPROUVER
          : NOTIFICATION_TYPES.PRIMES_RECOMMANDATION_A_VALIDER;
      await this.envoyerAuLot(type, lot.lignes, [...lot.destinataires]);
    }
  }

  /**
   * `CA-4` — « l'acteur concerné » est **celui qui avait accordé l'étape
   * précédente**, relu dans l'historique ; à défaut, ceux qu'elle désigne.
   */
  private async prevenirLeValideurPrecedent(revenues: readonly Mouvement[]): Promise<void> {
    const ids = revenues.map((m) => m.ligne.id);
    const positions = [...new Set(revenues.map((m) => m.issue.position as number))];

    const gestes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.bonusRecommendationStep.findMany({
          where: {
            recommendationId: { in: ids },
            action: 'ACCORDEE',
            position: { in: positions },
          },
          select: { actorUserId: true },
        }),
    );
    const destinataires = [
      ...new Set(gestes.flatMap((geste) => (geste.actorUserId ? [geste.actorUserId] : []))),
    ];

    if (destinataires.length === 0) {
      await this.prevenirLesEtapes(
        revenues.map((m) => ({ ...m.ligne, currentStepPosition: m.issue.position })),
      );
      return;
    }

    await this.envoyerAuLot(
      NOTIFICATION_TYPES.PRIMES_LOT_RENVOYE,
      revenues.map((m) => m.ligne),
      destinataires,
    );
  }

  private async prevenirLesAuteurs(
    mouvements: readonly Mouvement[],
    type: NotificationType,
  ): Promise<void> {
    const parCampagne = new Map<string, { campagne: string; auteurs: Map<string, number> }>();
    for (const { ligne } of mouvements) {
      const entree = parCampagne.get(ligne.campaignId) ?? {
        campagne: ligne.campaign.name,
        auteurs: new Map<string, number>(),
      };
      entree.auteurs.set(
        ligne.recommenderUserId,
        (entree.auteurs.get(ligne.recommenderUserId) ?? 0) + 1,
      );
      parCampagne.set(ligne.campaignId, entree);
    }

    for (const [campagneId, { campagne, auteurs }] of parCampagne) {
      for (const [auteur, nombre] of auteurs) {
        await this.notifications.envoyer({
          type,
          destinataires: [auteur],
          resourceId: campagneId,
          variables: { campagne, nombre },
        });
      }
    }
  }

  private async envoyerAuLot(
    type: NotificationType,
    lignes: readonly LigneLot[],
    destinataires: readonly string[],
  ): Promise<void> {
    const premiere = lignes[0];
    if (!premiere || destinataires.length === 0) return;
    await this.notifications.envoyer({
      type,
      destinataires,
      // L'identifiant d'une prime du lot : c'est lui qui déduplique
      // (`HRP-028`), sans quoi deux départements de la même campagne
      // n'auraient produit qu'une notification.
      resourceId: premiere.id,
      variables: {
        campagne: premiere.campaign.name,
        departement: premiere.department.name,
        nombre: lignes.length,
      },
    });
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * `HRP-123`, `CA-4` — plus personne d'éligible : **la direction est
   * signalée**.
   *
   * Le moteur a déjà fait sa part : un manager écarté cède au N+2, une
   * personne ou un rôle à la population de la porte (`HRP-067`). Quand même
   * la population est vide une fois la séparation appliquée — une PME où le
   * seul approbateur Finance est aussi celui qui a validé —, le dossier
   * resterait indéfiniment en attente sans que personne le sache.
   *
   * **Signaler, pas désigner** : la direction est la population de
   * `primes.budget.deroger` (`HRP-119`, le niveau au-dessus de la Finance), et
   * elle ne détient pas les portes du circuit — confier d'office une
   * approbation à qui n'en a pas le droit aurait été un second chemin
   * d'autorisation (`HRP-017`, `HRP-063`). Elle reçoit le signal et décide
   * qui d'autre reçoit le droit (`HRP-098`). Les acteurs écartés sont retirés
   * de ses destinataires : la direction peut être elle-même partie prenante.
   *
   * Une entrée **sans acteur** par prime (`HRP-038`, `HRP-063`) : personne ne
   * décide d'une escalade, elle a lieu.
   */
  private async escalader(primes: readonly PrimeSansActeur[]): Promise<void> {
    if (primes.length === 0) return;

    const direction = await this.populations.detenteursEntreprise(
      PERMISSIONS.PRIMES_BUDGET_DEROGER,
    );

    await this.audit.consignerPlusieurs(
      primes.map(({ ligne, position, porte }) => ({
        action: AUDIT_ACTIONS.ESCALADER,
        resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
        resourceId: ligne.id,
        actorUserId: null,
        before: null,
        after: { etape: position, porte, motif: 'AUCUN_ACTEUR_ELIGIBLE' },
      })),
    );

    const parLot = new Map<string, { lignes: LigneLot[]; exclus: Set<string> }>();
    for (const { ligne, position, porte, ecartes } of primes) {
      const cle = `${ligne.campaignId}|${ligne.departmentId}|${String(position)}|${porte}`;
      const lot = parLot.get(cle) ?? { lignes: [], exclus: new Set<string>() };
      lot.lignes.push(ligne);
      for (const id of ecartes) lot.exclus.add(id);
      if (ligne.employee.userId) lot.exclus.add(ligne.employee.userId);
      parLot.set(cle, lot);
    }

    for (const lot of parLot.values()) {
      await this.envoyerAuLot(
        NOTIFICATION_TYPES.PRIMES_LOT_ESCALADE,
        lot.lignes,
        direction.filter((userId) => !lot.exclus.has(userId)),
      );
    }
  }

  /**
   * L'historique de chaque prime, **dans l'ordre**, en une requête.
   *
   * Hors portée : l'historique appartient à la prime, et la séparation doit
   * voir **tous** les acteurs — un valideur rattaché ailleurs reste un
   * valideur.
   */
  private async gestesDe(ids: readonly string[]): Promise<Map<string, GesteCircuitPrime[]>> {
    const parPrime = new Map<string, GesteCircuitPrime[]>();
    if (ids.length === 0) return parPrime;

    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.bonusRecommendationStep.findMany({
          where: { recommendationId: { in: [...ids] } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { recommendationId: true, action: true, position: true, actorUserId: true },
        }),
    );
    for (const ligne of lignes) {
      const gestes = parPrime.get(ligne.recommendationId) ?? [];
      gestes.push({ action: ligne.action, position: ligne.position, acteurId: ligne.actorUserId });
      parPrime.set(ligne.recommendationId, gestes);
    }
    return parPrime;
  }

  /**
   * Le chemin de chaque prime, lu sur **sa** version de circuit.
   *
   * Une requête par version distincte et non par prime : un lot de quarante
   * lignes soumises le même jour en porte une seule.
   */
  private async cheminsDe(lignes: readonly LigneLot[]): Promise<Map<string, EtapeWorkflow[]>> {
    const versions = new Map<string, EtapeWorkflow[]>();
    for (const id of new Set(lignes.flatMap((l) => (l.workflowId ? [l.workflowId] : [])))) {
      versions.set(id, await this.workflows.etapesDe(id));
    }

    const chemins = new Map<string, EtapeWorkflow[]>();
    for (const ligne of lignes) {
      const etapes = ligne.workflowId ? (versions.get(ligne.workflowId) ?? null) : null;
      chemins.set(ligne.id, cheminDePrime(etapes, ligne.amountCents));
    }
    return chemins;
  }

  /** Les tolérances des politiques figées sur les primes, en une requête (`HRP-121`). */
  private async seuilsDes(politiqueIds: readonly (string | null)[]): Promise<Map<string, number>> {
    const ids = [...new Set(politiqueIds.filter((id): id is string => id !== null))];
    if (ids.length === 0) return new Map();

    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.bonusPolicy.findMany({
          where: { id: { in: ids } },
          select: { id: true, justificationThresholdHundredths: true },
        }),
    );
    return new Map(lignes.map((ligne) => [ligne.id, ligne.justificationThresholdHundredths]));
  }

  private async nomsDesComptes(userIds: readonly string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const dossiers = await this.prisma.db.employee.findMany({
      where: { userId: { in: [...userIds] } },
      select: { userId: true, firstName: true, lastName: true },
    });
    const noms = new Map<string, string>();
    for (const dossier of dossiers) {
      if (dossier.userId) noms.set(dossier.userId, `${dossier.firstName} ${dossier.lastName}`);
    }
    const sansDossier = userIds.filter((id) => !noms.has(id));
    if (sansDossier.length > 0) {
      const comptes = await this.prisma.db.user.findMany({
        where: { id: { in: sansDossier } },
        select: { id: true, email: true },
      });
      for (const compte of comptes) noms.set(compte.id, compte.email);
    }
    return noms;
  }

  private async devise(): Promise<string> {
    const entreprise = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.tenant.findUnique({
          where: { id: requireTenantId() },
          select: { currency: true },
        }),
    );
    return entreprise?.currency ?? 'EUR';
  }
}
