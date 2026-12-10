import {
  REFUS_RECOMMANDATION_PRIME,
  SEUIL_JUSTIFICATION_PAR_DEFAUT,
  RECOMMANDATION_MODIFIABLE_PAR_STATUT,
  calculerPrime,
  detailDepuisCalcul,
  justificationRequise,
  moisRevolus,
  populationCouvre,
  scorePourCentDuBareme,
  type CreerRecommandationInput,
  type DetailCalculPrime,
  type MotifSansSuggestion,
  type RecommandationPrime,
  type StatutRecommandationPrime,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { monDossierEventuel } from '../moi/mon-dossier';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CircuitPrimeService } from './circuit.service';

/**
 * Recommandation de prime (HRP-120, `RG-PRI-01`, `EXI-PRI-03`).
 *
 * **Le calcul n'est pas écrit ici** : `calculerPrime` vit dans le domaine
 * partagé depuis `HRP-118`, et ce service ne fait que lui apporter ce qu'il
 * demande — une base, un taux, un score. La promesse de `HRP-118` était que
 * « combien cette politique coûte-t-elle » et « combien cette personne
 * reçoit-elle » soient le **même calcul** ; elle est tenue ici, et un second
 * moteur aurait été la seconde définition que `RG-REP-01` existe pour
 * empêcher (`HRP-095`).
 *
 * **La politique applicable se déduit, elle ne se choisit pas** : la
 * population que le dossier occupe la désigne (`populationCouvre`,
 * `HRP-117`, qui l'a écrite pour ce ticket), et offrir un sélecteur aurait
 * permis de chercher celle qui arrange — le refus que `HRP-118` avait déjà
 * opposé au choix de la campagne.
 *
 * **`CA-7` ne tient pas parce que la fonction est pure** — elle l'est —
 * **mais parce que ses entrées sont figées.** Un salaire change, une
 * politique se versionne, une grille se remplace : relire ces trois valeurs
 * six semaines plus tard rendrait un autre montant sous le même nom. La
 * suggestion, son détail et la version de politique sont donc **écrits une
 * fois**, à la création, et un second appel ne recalcule rien — l'unicité
 * `(entreprise, campagne, dossier)` le dit en base (`HRP-046`, `HRP-078`,
 * `HRP-112`, même technique).
 *
 * **Aucun contrôleur ne filtre, et « qui voit quoi » n'a pas une ligne de
 * code à lui** (`HRP-092`, `HRP-094`, `HRP-095`, même conséquence) :
 * `BonusRecommendation` entre dans `SCOPED_MODELS` par `employeeId`, si bien
 * qu'un manager obtient son équipe parce qu'il a emprunté une permission
 * portée sur son équipe. Écart revendiqué avec `HRP-081`, qui avait gardé
 * `Evaluation` **hors** de la portée : là-bas, une portée `propre` aurait
 * rendu les évaluations _me concernant_ sur l'écran de l'évaluateur — ici
 * **aucun rôle ne détient de permission `primes.*` en portée `propre`**, et
 * la portée `equipe` **exclut celui qui la porte** (`equipeDirecte`,
 * `HRP-106`), si bien que « je ne vois pas ma propre prime » est une
 * conséquence de la portée et non une règle qu'il a fallu écrire. Un test
 * fige cette absence, parce que c'est elle qui tient la ligne.
 *
 * **La permission tient l'écriture, la portée tient la population** :
 * `primes.recommandation.creer` n'est détenue que par le manager, si bien
 * que les RH, la Finance et l'auditeur lisent tout et n'écrivent rien
 * (`HRP-034`, `HRP-077`, même partage).
 */
@Injectable()
export class RecommandationsPrimeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly circuit: CircuitPrimeService,
  ) {}

  /**
   * `CA-1` — le manager recommande : le serveur calcule, fige et range.
   *
   * **Aucun montant n'est reçu** : la suggestion est ce dont on part
   * (`RG-PRI-01`), et laisser poser un chiffre d'entrée aurait fait du calcul
   * un ornement qu'on regarde après coup.
   */
  async creer(
    entree: CreerRecommandationInput,
    requete: Request,
    acteurId: string,
  ): Promise<RecommandationPrime> {
    // Le dossier est lu **sous la portée** : hors périmètre, il n'est pas lu
    // — 404, et aucun contrôleur n'a filtré (`HRP-017`).
    const dossier = await this.prisma.db.employee.findFirst({
      where: { id: entree.employeId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        departmentId: true,
        gradeId: true,
        siteId: true,
        hireDate: true,
        status: true,
        userId: true,
        salary: { select: { amount: true } },
      },
    });
    if (!dossier) throw ApiException.notFound('employe');

    await this.refuserPropreDossier(requete, dossier.id);

    const campagne = await this.prisma.db.evaluationCampaign.findFirst({
      where: { id: entree.campagneId },
      select: { id: true, name: true },
    });
    if (!campagne) throw ApiException.notFound('campagne_evaluation');

    // **Hors portée**, et délibérément : l'unicité est posée en base sur
    // toute l'entreprise, et la vérifier sous le périmètre du lecteur aurait
    // annoncé « aucune » devant une ligne que la base refusera ensuite — un
    // refus technique à la place d'un refus qui s'explique (`HRP-105`, même
    // arbitrage sur l'unicité du libellé).
    const existante = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.bonusRecommendation.findFirst({
          where: { campaignId: campagne.id, employeeId: dossier.id },
          select: { id: true },
        }),
    );
    if (existante) {
      throw ApiException.conflict(REFUS_RECOMMANDATION_PRIME.DEJA_RECOMMANDEE, [
        { field: 'employeId', rule: REFUS_RECOMMANDATION_PRIME.DEJA_RECOMMANDEE },
      ]);
    }

    const suggestion = await this.suggerer(entree.campagneId, dossier);

    const creee = await this.prisma.db.$transaction(async (tx) => {
      const ligne = await tx.bonusRecommendation.create({
        data: {
          tenantId: requireTenantId(),
          campaignId: campagne.id,
          employeeId: dossier.id,
          departmentId: dossier.departmentId,
          recommenderUserId: acteurId,
          evaluationId: suggestion.evaluationId,
          policyId: suggestion.politiqueId,
          suggestedAmountCents: suggestion.montantCentimes,
          ...(suggestion.detail === null ? {} : { calculationDetail: enJson(suggestion.detail) }),
        },
        include: {
          campaign: { select: { name: true } },
          employee: { select: { firstName: true, lastName: true } },
          department: { select: { name: true } },
        },
      });

      // **Le calcul initial est consigné avec la création, et non à côté.**
      // Deux entrées pour un seul geste auraient fait chercher laquelle des
      // deux dit la vérité ; le détail complet voyage dans l'`after`, comme
      // `HRP-083` le fait pour un score.
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
          resourceId: ligne.id,
          action: AUDIT_ACTIONS.CREER,
          after: {
            employeId: dossier.id,
            campagneId: campagne.id,
            montantSuggereCentimes: suggestion.montantCentimes,
            motifSansSuggestion: suggestion.motif,
            detail: suggestion.detail === null ? null : enJson(suggestion.detail),
          },
        },
        tx,
      );

      return ligne;
    });

    return this.projeter(creee, suggestion.motif, await this.devise());
  }

  /** La liste d'une campagne. La portée décide du périmètre, pas ce code. */
  async lister(campagneId: string): Promise<RecommandationPrime[]> {
    const [lignes, devise] = await Promise.all([
      this.prisma.db.bonusRecommendation.findMany({
        where: { campaignId: campagneId },
        orderBy: [{ createdAt: 'desc' }],
        include: {
          campaign: { select: { name: true } },
          employee: { select: { firstName: true, lastName: true } },
          department: { select: { name: true } },
        },
      }),
      this.devise(),
    ]);

    return lignes.map((ligne) => this.projeter(ligne, null, devise));
  }

  /** `CA-3`, `CA-4` — le détail d'une recommandation. */
  async lire(id: string): Promise<RecommandationPrime> {
    const [ligne, devise] = await Promise.all([
      this.prisma.db.bonusRecommendation.findFirst({
        where: { id },
        include: {
          campaign: { select: { name: true } },
          employee: { select: { firstName: true, lastName: true } },
          department: { select: { name: true } },
        },
      }),
      this.devise(),
    ]);

    if (!ligne) throw ApiException.notFound(AUDIT_RESOURCES.RECOMMANDATION_PRIME);
    return this.projeter(ligne, null, devise);
  }

  /**
   * `CA-5` — arrêter le montant retenu.
   *
   * C'est **le même endroit** pour accepter la suggestion, s'en écarter et
   * saisir à la main un dossier sans évaluation : les trois disent « voici ce
   * que je retiens », et trois gestes auraient fini par ne pas exiger la même
   * justification ni auditer pareil (`HRP-062`, `HRP-064`, même engagement).
   */
  async modifier(
    id: string,
    entree: SaisieMontant,
    acteurId: string,
  ): Promise<RecommandationPrime> {
    const avant = await this.exigerModifiable(id);
    const justification = entree.justification ?? null;

    // **Rien quand rien n'a changé** (`HRP-039`, `HRP-082`) : l'écran de
    // `HRP-121` enregistre toutes les trente secondes, et une ligne
    // « modifié » sans différence ferait croire à un geste qui n'a pas eu
    // lieu — quatre-vingts par heure de rédaction.
    if (avant.amountCents === entree.montantCentimes && avant.justification === justification) {
      return this.lire(id);
    }

    // **Le seuil est lu sur la politique qui a produit la suggestion**, pas
    // sur celle en vigueur aujourd'hui (`HRP-121`, `CA-2`) : la version est
    // figée sur la pièce (`HRP-120`), et relire la tolérance d'une politique
    // votée depuis rendrait obligatoire — ou facultatif — un mot qu'on a
    // demandé ou non il y a six semaines.
    if (
      justificationRequise(
        entree.montantCentimes,
        avant.suggestedAmountCents,
        await this.seuilDe(avant.policyId),
      ) &&
      (entree.justification ?? '').trim().length === 0
    ) {
      throw ApiException.validation([
        { field: 'justification', rule: REFUS_RECOMMANDATION_PRIME.JUSTIFICATION_REQUISE },
      ]);
    }

    return this.ecrire(
      id,
      { amountCents: entree.montantCentimes, justification },
      {
        action: AUDIT_ACTIONS.MODIFIER,
        before: {
          montantCentimes: avant.amountCents,
          justification: avant.justification,
        },
        after: { montantCentimes: entree.montantCentimes, justification },
      },
      acteurId,
    );
  }

  /**
   * Le geste du manager : la recommandation quitte sa main.
   *
   * **Un verbe propre au journal** (`HRP-080`, `HRP-091`, `HRP-114`) : « il a
   * recommandé 2 400 € le 3 mars » est ce qu'une contestation vient lire, et
   * le chercher parmi les `modifier` que la saisie remplit déjà reviendrait à
   * ne pas l'avoir consigné.
   *
   * **La suite du circuit n'est pas ici** : valider, approuver, autoriser
   * sont les gestes de `HRP-122`, avec leurs permissions et leur séparation
   * des tâches. Ce service s'arrête où le manager s'arrête.
   */
  async recommander(id: string, acteurId: string): Promise<RecommandationPrime> {
    const avant = await this.exigerModifiable(id);

    if (avant.amountCents === null) {
      throw ApiException.conflict(REFUS_RECOMMANDATION_PRIME.MONTANT_ABSENT, [
        { field: 'montantCentimes', rule: REFUS_RECOMMANDATION_PRIME.MONTANT_ABSENT },
      ]);
    }

    /*
     * `HRP-122`, `CA-1` — recommander, c'est **entrer en circuit** : la
     * version est figée et la première étape prévenue, par le même chemin
     * que la soumission d'équipe (`HRP-121`). Un second chemin aurait fini
     * par laisser une prime « recommandée » qu'aucune étape n'attend.
     */
    const montantCentimes = avant.amountCents;
    const circuit = await this.circuit.circuitEnVigueur();
    await this.prisma.db.$transaction(async (tx) => {
      const passees = await this.circuit.entrerDans(
        tx,
        [{ id, montantCentimes }],
        circuit,
        acteurId,
      );
      if (passees !== 1) {
        throw ApiException.conflict(REFUS_RECOMMANDATION_PRIME.RECOMMANDATION_FIGEE, [
          { field: 'statut', rule: REFUS_RECOMMANDATION_PRIME.RECOMMANDATION_FIGEE },
        ]);
      }

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
          resourceId: id,
          action: AUDIT_ACTIONS.RECOMMANDER,
          actorUserId: acteurId,
          before: { statut: avant.status },
          after: { statut: 'RECOMMANDEE', montantCentimes },
        },
        tx,
      );
    });

    // Hors transaction : une panne de notification ne défait pas la
    // recommandation (`HRP-060`).
    await this.circuit.annoncerEntree([id]);
    return this.lire(id);
  }

  // -------------------------------------------------------------------------
  // Le calcul
  // -------------------------------------------------------------------------

  /**
   * La suggestion, ou le **motif** qui dit pourquoi il n'y en a pas.
   *
   * **Rien de calculé n'est pas zéro** (`HRP-083`, `HRP-092`, `HRP-118`) : un
   * dossier sans score ne reçoit pas une prime nulle, il reçoit une
   * recommandation **sans suggestion**, que le manager devra arrêter lui-même
   * et justifier (`CA-5`).
   */
  private async suggerer(campagneId: string, dossier: DossierSuggestion): Promise<Suggestion> {
    const suggestions = await this.suggestionsPour(campagneId, [dossier]);
    return suggestions.get(dossier.id) as Suggestion;
  }

  /**
   * Les suggestions d'une **équipe**, en trois requêtes quelle que soit sa
   * taille (`HRP-053`, `HRP-110` : un N+1 se compte, il ne se raisonne pas).
   *
   * C'est le même calcul que la création, et non une projection écrite pour
   * l'écran de `HRP-121` : afficher une suggestion qui ne serait pas celle
   * que la création figera aurait fait mentir le tableau au moment où l'on
   * saisit (`HRP-082`, `HRP-107`, `HRP-118`, même engagement).
   */
  async suggestionsPour(
    campagneId: string,
    dossiers: readonly DossierSuggestion[],
  ): Promise<Map<string, Suggestion>> {
    if (dossiers.length === 0) return new Map();

    return runWithoutAuthzScope(async () => {
      // **Seule une évaluation finalisée porte un score** (`HRP-086`) : une
      // évaluation soumise peut encore être renvoyée, et son score changer
      // (`HRP-087`) — une prime calculée dessus aurait reposé sur un chiffre
      // provisoire (`HRP-113`, `HRP-089`, même refus).
      const [evaluations, politiques] = await Promise.all([
        this.prisma.db.evaluation.findMany({
          where: {
            campaignId: campagneId,
            employeeId: { in: dossiers.map((dossier) => dossier.id) },
            status: 'FINALIZED',
            scoreHundredths: { not: null },
          },
          select: {
            id: true,
            employeeId: true,
            scoreHundredths: true,
            template: { select: { scaleMax: true } },
          },
        }),
        this.politiquesActives(),
      ]);
      const parDossier = new Map(evaluations.map((ligne) => [ligne.employeeId, ligne]));

      return new Map(
        dossiers.map((dossier) => [
          dossier.id,
          this.suggererDepuis(
            parDossier.get(dossier.id) ?? null,
            this.politiqueApplicable(politiques, dossier),
            dossier,
          ),
        ]),
      );
    });
  }

  private suggererDepuis(
    evaluation: {
      id: string;
      scoreHundredths: number | null;
      template: { scaleMax: number };
    } | null,
    politique: PolitiqueActive | null,
    dossier: DossierSuggestion,
  ): Suggestion {
    if (!politique) {
      return {
        evaluationId: evaluation?.id ?? null,
        politiqueId: null,
        montantCentimes: null,
        detail: null,
        motif: 'SANS_POLITIQUE' as const,
        seuilJustification: SEUIL_JUSTIFICATION_PAR_DEFAUT,
        scoreCentiemes: evaluation?.scoreHundredths ?? null,
        echelleMaximum: evaluation?.template.scaleMax ?? null,
        scorePourCent: null,
        baseCentimes: null,
      };
    }

    const scorePourCent =
      evaluation === null || evaluation.scoreHundredths === null
        ? null
        : scorePourCentDuBareme(evaluation.scoreHundredths, evaluation.template.scaleMax);

    const calcul = calculerPrime(
      {
        base: politique.base,
        montantFixe: politique.fixedAmountCents,
        tauxCible: politique.targetRateHundredths,
        typePlafond: politique.capKind,
        plafond: politique.capValue,
        tranches: politique.tiers.map((tranche) => ({
          scoreMin: tranche.scoreMinHundredths,
          scoreMax: tranche.scoreMaxHundredths,
          multiplicateur: tranche.multiplierThousandths,
        })),
      },
      {
        salaireCentimes: centimes(dossier.salary?.amount ?? null),
        scorePourCent,
      },
    );

    const commun = {
      evaluationId: evaluation?.id ?? null,
      seuilJustification: politique.justificationThresholdHundredths,
      scoreCentiemes: evaluation?.scoreHundredths ?? null,
      echelleMaximum: evaluation?.template.scaleMax ?? null,
      scorePourCent,
    };

    if (!calcul.calculable) {
      return {
        ...commun,
        politiqueId: null,
        montantCentimes: null,
        detail: null,
        motif: calcul.motif,
        baseCentimes: null,
      };
    }

    return {
      ...commun,
      baseCentimes: calcul.baseCentimes,
      politiqueId: politique.id,
      montantCentimes: calcul.montantCentimes,
      detail: detailDepuisCalcul(
        calcul,
        {
          id: politique.id,
          nom: politique.name,
          version: politique.version,
          base: politique.base,
          tauxCible: politique.targetRateHundredths,
          typePlafond: politique.capKind,
        },
        {
          scoreCentiemes: evaluation?.scoreHundredths ?? 0,
          echelleMaximum: evaluation?.template.scaleMax ?? 0,
          scorePourCent: scorePourCent ?? 0,
        },
        new Date().toISOString(),
      ),
      motif: null,
    };
  }

  /**
   * La politique **active** qui couvre ce dossier.
   *
   * `populationCouvre` décide, et elle seule (`HRP-117`, `HRP-118`, même
   * engagement) : traduire la population en `where` SQL aurait été une
   * seconde définition de l'éligibilité, et c'est celle écrite ici qu'on
   * aurait crue. Quand plusieurs politiques couvrent le même dossier, c'est
   * **la plus récente** qui s'applique — une entreprise qui en vote une
   * nouvelle remplace l'ancienne, elle ne les cumule pas.
   */
  private async politiquesActives() {
    return this.prisma.db.bonusPolicy.findMany({
      where: { status: 'ACTIVE' },
      orderBy: [{ createdAt: 'desc' }],
      include: { tiers: { orderBy: { scoreMinHundredths: 'asc' } } },
    });
  }

  private politiqueApplicable(
    politiques: readonly PolitiqueActive[],
    dossier: DossierSuggestion,
  ): PolitiqueActive | null {
    const aujourdhui = jourIso(new Date());
    const ancienneteMois = Math.max(0, moisRevolus(jourIso(dossier.hireDate), aujourdhui));

    return (
      politiques.find((politique) =>
        populationCouvre(
          {
            departementIds: politique.eligibleDepartmentIds,
            gradeIds: politique.eligibleGradeIds,
            siteIds: politique.eligibleSiteIds,
            ancienneteMinMois: politique.minTenureMonths,
            statuts: politique.eligibleStatuses,
          },
          {
            departementId: dossier.departmentId,
            gradeId: dossier.gradeId,
            siteId: dossier.siteId,
            ancienneteMois,
            statut: dossier.status as never,
          },
        ),
      ) ?? null
    );
  }

  // -------------------------------------------------------------------------
  // Lecture, écriture, relation
  // -------------------------------------------------------------------------

  /**
   * La recommandation, si elle est dans mon périmètre et si elle n'est pas
   * figée.
   *
   * **Pas de filtre sur l'auteur** : un manager qui vient d'arriver reprend
   * la recommandation en cours de son prédécesseur — c'est une décision
   * **présente**, pas un acte passé qu'on relit (`HRP-091`, même partage
   * entre l'évaluation et l'entretien). La portée dit le périmètre, le
   * journal dit qui a écrit quoi.
   */
  private async exigerModifiable(id: string) {
    const ligne = await this.prisma.db.bonusRecommendation.findFirst({
      where: { id },
      select: {
        id: true,
        status: true,
        amountCents: true,
        suggestedAmountCents: true,
        justification: true,
        policyId: true,
      },
    });

    if (!ligne) throw ApiException.notFound(AUDIT_RESOURCES.RECOMMANDATION_PRIME);

    if (!RECOMMANDATION_MODIFIABLE_PAR_STATUT[ligne.status]) {
      throw ApiException.conflict(REFUS_RECOMMANDATION_PRIME.RECOMMANDATION_FIGEE, [
        { field: 'statut', rule: REFUS_RECOMMANDATION_PRIME.RECOMMANDATION_FIGEE },
      ]);
    }

    return ligne;
  }

  /** Une écriture et sa trace, dans la même transaction (`HRP-026`). */
  private async ecrire(
    id: string,
    donnees: Prisma.BonusRecommendationUpdateInput,
    trace: {
      action: (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];
      before: Valeurs;
      after: Valeurs;
    },
    acteurId: string,
  ): Promise<RecommandationPrime> {
    const [ligne, devise] = await Promise.all([
      this.prisma.db.$transaction(async (tx) => {
        const mise = await tx.bonusRecommendation.update({
          where: { id },
          data: donnees,
          include: {
            campaign: { select: { name: true } },
            employee: { select: { firstName: true, lastName: true } },
            department: { select: { name: true } },
          },
        });

        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
            resourceId: id,
            action: trace.action,
            actorUserId: acteurId,
            before: trace.before,
            after: trace.after,
          },
          tx,
        );

        return mise;
      }),
      this.devise(),
    ]);

    return this.projeter(ligne, null, devise);
  }

  /**
   * `RG-PRI-03`, moitié amont : **nul ne recommande sa propre prime**.
   *
   * Un **403 et non un 404** : la personne sait que son dossier existe, elle
   * le lit tous les jours (`HRP-085`, `HRP-113`, même partage). Et la règle
   * est posée **deux fois** — ici et par un déclencheur en base —, parce que
   * l'écran n'est pas le seul chemin d'écriture et qu'une séparation des
   * tâches qui ne tient que dans une couche applicative n'en est pas une
   * (`HRP-063`, `HRP-106`).
   *
   * Sous une portée d'équipe le cas **n'arrive pas** — `equipeDirecte` exclut
   * celui qui la porte, et le dossier aurait répondu 404 plus tôt. Mais un
   * rôle personnalisé peut tenir `primes.recommandation.creer` en portée
   * entreprise (`HRP-098`), et « pas censé arriver » n'est pas une
   * décision.
   */
  private async refuserPropreDossier(requete: Request, employeId: string): Promise<void> {
    const monDossier = await monDossierEventuel(this.prisma, requete);
    if (monDossier !== null && monDossier === employeId) {
      throw ApiException.forbidden(REFUS_RECOMMANDATION_PRIME.PROPRE_DOSSIER, [
        { field: 'employeId', rule: REFUS_RECOMMANDATION_PRIME.PROPRE_DOSSIER },
      ]);
    }
  }

  private projeter(
    ligne: {
      id: string;
      campaignId: string;
      campaign: { name: string };
      employeeId: string;
      employee: { firstName: string; lastName: string };
      departmentId: string;
      department: { name: string };
      evaluationId: string | null;
      policyId: string | null;
      status: StatutRecommandationPrime;
      suggestedAmountCents: number | null;
      amountCents: number | null;
      justification: string | null;
      calculationDetail: unknown;
      recommendedAt: Date | null;
      createdAt: Date;
    },
    motif: MotifSansSuggestion | null,
    devise: string,
  ): RecommandationPrime {
    return {
      id: ligne.id,
      campagneId: ligne.campaignId,
      campagneNom: ligne.campaign.name,
      employeId: ligne.employeeId,
      employeNom: `${ligne.employee.firstName} ${ligne.employee.lastName}`,
      departementId: ligne.departmentId,
      departementNom: ligne.department.name,
      evaluationId: ligne.evaluationId,
      politiqueId: ligne.policyId,
      statut: ligne.status,
      devise,
      montantSuggereCentimes: ligne.suggestedAmountCents,
      montantCentimes: ligne.amountCents,
      justification: ligne.justification,
      detail: (ligne.calculationDetail as DetailCalculPrime | null) ?? null,
      motifSansSuggestion: motif,
      modifiable: RECOMMANDATION_MODIFIABLE_PAR_STATUT[ligne.status],
      recommandeeLe: ligne.recommendedAt?.toISOString() ?? null,
      creeeLe: ligne.createdAt.toISOString(),
    };
  }

  /**
   * `CA-2` de `HRP-121` — la tolérance d'écart de **cette** politique.
   *
   * Sans politique figée sur la pièce — un dossier qu'aucune politique ne
   * couvre —, le défaut du produit s'applique ; mais la question ne se pose
   * alors pas, puisque sans suggestion toute saisie se justifie.
   */
  async seuilDe(politiqueId: string | null): Promise<number> {
    if (politiqueId === null) return SEUIL_JUSTIFICATION_PAR_DEFAUT;

    const politique = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.bonusPolicy.findFirst({
          where: { id: politiqueId },
          select: { justificationThresholdHundredths: true },
        }),
    );
    return politique?.justificationThresholdHundredths ?? SEUIL_JUSTIFICATION_PAR_DEFAUT;
  }

  private async devise(): Promise<string> {
    const entreprise = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: requireTenantId() },
      select: { currency: true },
    });
    return entreprise.currency;
  }
}

/**
 * Un montant décimal ramené à des **centimes entiers** (ADR 0001).
 *
 * Même lecture que `HRP-118` : `Decimal` rend un objet, et `toFixed(2)` est
 * la seule conversion qui ne passe pas par un flottant sur un montant de
 * plusieurs millions.
 */
function centimes(montant: { toFixed(chiffres: number): string } | null): number | null {
  if (montant === null) return null;
  return Math.round(Number(montant.toFixed(2)) * 100);
}

/**
 * Le détail, vu comme du JSON.
 *
 * Une **conversion de point de vue et non une recopie** : le détail est déjà
 * une structure plate de nombres et de chaînes (`DetailCalculPrime`), et le
 * retaper champ par champ ici aurait créé l'endroit où l'un des deux oublie
 * une ligne.
 */
function enJson(detail: DetailCalculPrime): Valeurs {
  return detail as unknown as Valeurs;
}

/** Ce que le calcul demande d'un dossier. */
export interface DossierSuggestion {
  id: string;
  departmentId: string;
  gradeId: string | null;
  siteId: string;
  hireDate: Date;
  status: string;
  salary: { amount: { toFixed(chiffres: number): string } } | null;
}

/** La suggestion, ou le motif qui dit pourquoi il n'y en a pas. */
export interface Suggestion {
  evaluationId: string | null;
  politiqueId: string | null;
  montantCentimes: number | null;
  detail: DetailCalculPrime | null;
  motif: MotifSansSuggestion | null;
  /** `HRP-121`, `CA-2` — la tolérance de la politique qui couvre le dossier. */
  seuilJustification: number;
  scoreCentiemes: number | null;
  echelleMaximum: number | null;
  scorePourCent: number | null;
  baseCentimes: number | null;
}

/** Un montant arrêté — ou effacé (`HRP-121`) — et son éventuelle justification. */
export interface SaisieMontant {
  montantCentimes: number | null;
  justification?: string | null | undefined;
}

type PolitiqueActive = Prisma.BonusPolicyGetPayload<{ include: { tiers: true } }>;

function jourIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}
