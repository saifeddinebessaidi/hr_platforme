import {
  REFUS_PLANIFICATION_PRIME,
  REFUS_RECOMMANDATION_PRIME,
  RECOMMANDATION_MODIFIABLE_PAR_STATUT,
  STATUTS_ENGAGEANTS,
  composerPlanification,
  equipeSansSoi,
  justificationRequise,
  lignesAttendues,
  planificationSoumise,
  type CampagnePlanification,
  type DetailCalculPrime,
  type EnveloppePlanification,
  type LignePlanificationPrime,
  type PlanificationPrime,
  type SaisirLignePlanificationInput,
  type SoumissionPlanificationPrime,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type EntreeAudit } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { monDossierEventuel } from '../moi/mon-dossier';
import { PrismaService } from '../prisma/prisma.service';
import { BudgetsPrimeService } from './budgets.service';
import { CircuitPrimeService } from './circuit.service';
import { exerciceDe } from './exercice';
import { RecommandationsPrimeService } from './recommandations.service';

/**
 * Planification des primes d'une équipe (HRP-121, `REW-PLN-001`,
 * `EXI-PRI-03`).
 *
 * **Ce service n'écrit rien qu'il n'emprunte** : créer une pièce, arrêter un
 * montant et exiger sa justification sont les gestes de `HRP-120`, et la
 * saisie de l'écran passe par eux — un second chemin aurait fini par ne plus
 * figer la suggestion ni auditer pareil (`HRP-062`, `HRP-070`, même
 * engagement). Seule la **soumission** est à lui, parce qu'elle porte sur
 * l'équipe et non sur une pièce.
 *
 * **L'équipe vient de la portée, jamais d'un paramètre** (`CA-5`) : la route
 * déclare `primes.recommandation.creer`, que le manager détient sur son
 * équipe directe, si bien que l'extension `authz-scope` pose le périmètre et
 * qu'**aucun contrôleur ne filtre** (`HRP-017`, `HRP-092`, `HRP-095`). Le
 * dossier d'une autre équipe n'est pas lu : 404.
 *
 * **La ligne existe avant la pièce** : un collaborateur sans recommandation
 * apparaît avec la suggestion que la création figerait — calculée par la
 * même fonction (`suggestionsPour`) —, et la pièce naît à la première
 * saisie. Ouvrir l'écran n'écrit rien (`HRP-083`, un `GET` qui enregistre
 * figerait au premier coup d'œil).
 */
@Injectable()
export class PlanificationPrimeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly recommandations: RecommandationsPrimeService,
    private readonly budgets: BudgetsPrimeService,
    private readonly circuit: CircuitPrimeService,
  ) {}

  /**
   * Les campagnes qui ont produit au moins un score finalisé — celles dont
   * une prime peut partir (`HRP-118`, même critère), la plus récente
   * d'abord.
   */
  async campagnes(): Promise<CampagnePlanification[]> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.evaluationCampaign.findMany({
          where: {
            evaluations: { some: { status: 'FINALIZED', scoreHundredths: { not: null } } },
          },
          orderBy: [{ periodEnd: 'desc' }, { createdAt: 'desc' }],
          select: { id: true, name: true, periodEnd: true },
        }),
    );

    return lignes.map((ligne) => ({
      id: ligne.id,
      nom: ligne.name,
      exercice: exerciceDe(ligne.periodEnd),
      periodeFin: ligne.periodEnd.toISOString().slice(0, 10),
    }));
  }

  /** `CA-1`, `CA-3`, `CA-6`, `CA-8`, `CA-9` — le tableau et son pied. */
  async lire(campagneId: string, requete: Request): Promise<PlanificationPrime> {
    const campagne = await this.prisma.db.evaluationCampaign.findFirst({
      where: { id: campagneId },
      select: { id: true, name: true, periodEnd: true },
    });
    if (!campagne) throw ApiException.notFound('campagne_evaluation');

    const exercice = exerciceDe(campagne.periodEnd);
    const monDossier = await monDossierEventuel(this.prisma, requete);

    // **Sous la portée** : c'est elle qui fait l'équipe (`CA-5`). Les partis
    // et les dossiers pas encore arrivés n'y entrent que s'ils portent déjà
    // une pièce de cette campagne — une recommandation saisie ne disparaît
    // pas du tableau parce que son bénéficiaire est parti depuis.
    const lus = await this.prisma.db.employee.findMany({
      where: {
        OR: [
          { status: { in: ['ACTIVE', 'NOTICE'] } },
          { recommandationsPrime: { some: { campaignId: campagne.id } } },
        ],
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        jobTitle: true,
        departmentId: true,
        department: { select: { name: true } },
        gradeId: true,
        siteId: true,
        hireDate: true,
        status: true,
        salary: { select: { amount: true } },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });
    const dossiers = equipeSansSoi(lus, monDossier);
    const ids = dossiers.map((dossier) => dossier.id);

    const [pieces, suggestions, devise] = await Promise.all([
      this.prisma.db.bonusRecommendation.findMany({
        where: { campaignId: campagne.id, employeeId: { in: ids } },
        select: {
          id: true,
          employeeId: true,
          status: true,
          amountCents: true,
          suggestedAmountCents: true,
          justification: true,
          policyId: true,
          calculationDetail: true,
        },
      }),
      this.recommandations.suggestionsPour(campagne.id, dossiers),
      this.devise(),
    ]);
    const pieceDe = new Map(pieces.map((piece) => [piece.employeeId, piece]));
    const seuils = await this.seuilsDes(pieces.map((piece) => piece.policyId));

    const soumise = planificationSoumise(dossiers.map((d) => pieceDe.get(d.id)?.status ?? null));

    const lignes = dossiers.map((dossier): LignePlanificationPrime => {
      const piece = pieceDe.get(dossier.id) ?? null;
      const vive = suggestions.get(dossier.id);
      if (!vive) throw new Error(`suggestion absente pour ${dossier.id}`);

      // Une pièce **figée** dit ce que la création a calculé ; sans pièce,
      // c'est le calcul du jour, annoncé comme tel (`suggestionFigee`).
      const detail = (piece?.calculationDetail as DetailCalculPrime | null | undefined) ?? null;
      const figee = piece !== null;

      return {
        employeId: dossier.id,
        employeNom: `${dossier.firstName} ${dossier.lastName}`,
        poste: dossier.jobTitle,
        departementId: dossier.departmentId,
        departement: dossier.department.name,
        recommandationId: piece?.id ?? null,
        statut: piece?.status ?? null,
        scoreCentiemes: detail?.scoreCentiemes ?? vive.scoreCentiemes,
        echelleMaximum: detail?.echelleMaximum ?? vive.echelleMaximum,
        scorePourCent: detail?.scorePourCent ?? vive.scorePourCent,
        baseCentimes: detail?.baseCentimes ?? (figee ? null : vive.baseCentimes),
        montantSuggereCentimes: figee ? piece.suggestedAmountCents : vive.montantCentimes,
        suggestionFigee: figee,
        // Le motif n'est pas stocké sur la pièce : il se relit sur le calcul
        // du jour, et ne s'affiche que là où aucune suggestion n'est figée.
        motifSansSuggestion: figee && piece.suggestedAmountCents !== null ? null : vive.motif,
        montantCentimes: piece?.amountCents ?? null,
        justification: piece?.justification ?? null,
        seuilJustification:
          piece?.policyId != null
            ? (seuils.get(piece.policyId) ?? vive.seuilJustification)
            : vive.seuilJustification,
        modifiable:
          !soumise && (piece === null || RECOMMANDATION_MODIFIABLE_PAR_STATUT[piece.status]),
      };
    });

    const enveloppe = await this.enveloppe(
      lignes,
      monDossier === null ? null : await this.departementDe(monDossier),
      exercice,
    );

    return {
      campagneId: campagne.id,
      campagneNom: campagne.name,
      exercice,
      devise,
      modifiable: !soumise,
      soumise,
      enveloppe,
      lignes,
      totaux: composerPlanification(lignes, enveloppe),
    };
  }

  /**
   * `CA-2`, `CA-6`, `CA-7` — saisir le montant d'un collaborateur.
   *
   * La pièce naît à la **première** saisie, par la création de `HRP-120` :
   * c'est elle qui fige la suggestion, la politique et le détail. Une case
   * effacée avant toute pièce n'écrit rien — il n'y a rien à effacer.
   */
  async saisir(
    campagneId: string,
    employeId: string,
    entree: SaisirLignePlanificationInput,
    requete: Request,
    acteurId: string,
  ): Promise<LignePlanificationPrime> {
    // `RG-PRI-03` — son propre dossier n'est pas dans la liste (`CA-9`), et
    // le viser est refusé en **403** : la personne sait qu'il existe
    // (`HRP-085`, `HRP-120`, même partage).
    const monDossier = await monDossierEventuel(this.prisma, requete);
    if (monDossier === employeId) {
      throw ApiException.forbidden(REFUS_RECOMMANDATION_PRIME.PROPRE_DOSSIER, [
        { field: 'employeId', rule: REFUS_RECOMMANDATION_PRIME.PROPRE_DOSSIER },
      ]);
    }

    const plan = await this.lire(campagneId, requete);
    if (plan.soumise) throw refusSoumise();

    const ligne = plan.lignes.find((candidate) => candidate.employeId === employeId);
    if (!ligne) throw ApiException.notFound('employe');

    const justification = entree.justification ?? null;

    // Vérifiée **avant** la création : sans cela une justification manquante
    // laisserait une pièce vide derrière elle. `modifier` la revérifie sur
    // la suggestion figée, qui fait foi.
    if (
      justificationRequise(
        entree.montantCentimes,
        ligne.montantSuggereCentimes,
        ligne.seuilJustification,
      ) &&
      justification === null
    ) {
      throw ApiException.validation([
        { field: 'justification', rule: REFUS_RECOMMANDATION_PRIME.JUSTIFICATION_REQUISE },
      ]);
    }

    let recommandationId = ligne.recommandationId;
    if (recommandationId === null) {
      if (entree.montantCentimes === null) return ligne;
      const creee = await this.recommandations.creer({ campagneId, employeId }, requete, acteurId);
      recommandationId = creee.id;
    }

    await this.recommandations.modifier(
      recommandationId,
      { montantCentimes: entree.montantCentimes, justification },
      acteurId,
    );

    const relu = await this.lire(campagneId, requete);
    const apres = relu.lignes.find((candidate) => candidate.employeId === employeId);
    if (!apres) throw ApiException.notFound('employe');
    return apres;
  }

  /**
   * `CA-4`, `CA-8` — la planification quitte la main du manager.
   *
   * **Hors enveloppe n'est pas un refus** : la soumission est acceptée et
   * **signalée** — dans la réponse et au journal —, le blocage intervenant à
   * l'approbation (`HRP-119`). Bloquer ici empêcherait de remonter le besoin
   * réel, que les RH et la Finance viennent précisément arbitrer.
   *
   * **Toutes les pièces passent ensemble ou aucune** : une soumission à
   * moitié faite laisserait une équipe à la fois soumise et modifiable. La
   * concurrence se tranche **par le statut de départ** (`HRP-062`,
   * `HRP-082`) : si une pièce a quitté le brouillon entre la lecture et
   * l'écriture, rien n'est écrit.
   */
  async soumettre(
    campagneId: string,
    requete: Request,
    acteurId: string,
  ): Promise<SoumissionPlanificationPrime> {
    const plan = await this.lire(campagneId, requete);
    if (plan.soumise) throw refusSoumise();

    const manquantes = lignesAttendues(plan.lignes);
    if (manquantes.length > 0) {
      throw ApiException.conflict(
        REFUS_PLANIFICATION_PRIME.INCOMPLETE,
        manquantes.map((employeId) => ({
          field: `lignes.${employeId}.montantCentimes`,
          rule: REFUS_PLANIFICATION_PRIME.INCOMPLETE,
        })),
      );
    }

    if (plan.totaux.justificationsManquantes.length > 0) {
      throw ApiException.validation(
        plan.totaux.justificationsManquantes.map((employeId) => ({
          field: `lignes.${employeId}.justification`,
          rule: REFUS_PLANIFICATION_PRIME.JUSTIFICATIONS_MANQUANTES,
        })),
      );
    }

    const aSoumettre = plan.lignes.filter(
      (ligne) =>
        ligne.statut === 'BROUILLON' &&
        ligne.recommandationId !== null &&
        ligne.montantCentimes !== null,
    );
    if (aSoumettre.length === 0) {
      throw ApiException.conflict(REFUS_PLANIFICATION_PRIME.VIDE, [
        { field: 'lignes', rule: REFUS_PLANIFICATION_PRIME.VIDE },
      ]);
    }

    const ids = aSoumettre.map((ligne) => ligne.recommandationId as string);
    // `HRP-122`, `CA-1` — la soumission **est** l'entrée en circuit : la
    // version en vigueur se lit avant la transaction et se fige sur chaque
    // pièce dans la transaction, avec la première ligne d'historique.
    const circuit = await this.circuit.circuitEnVigueur();

    await this.prisma.db.$transaction(async (tx) => {
      const passees = await this.circuit.entrerDans(
        tx,
        aSoumettre.map((ligne) => ({
          id: ligne.recommandationId as string,
          montantCentimes: ligne.montantCentimes as number,
        })),
        circuit,
        acteurId,
      );
      if (passees !== ids.length) throw refusSoumise();

      // Une trace **par pièce** — c'est sur la recommandation qu'on viendra
      // chercher « quand a-t-il recommandé ? » (`HRP-086`, même partage) —
      // sous le verbe de `HRP-120`, et une trace pour le geste d'équipe qui
      // porte le **hors-enveloppe** : c'est elle qu'on relit quand la Finance
      // demande si le dépassement avait été vu.
      const parPiece: EntreeAudit[] = aSoumettre.map((ligne) => ({
        resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
        resourceId: ligne.recommandationId as string,
        action: AUDIT_ACTIONS.RECOMMANDER,
        actorUserId: acteurId,
        before: { statut: 'BROUILLON' },
        after: { statut: 'RECOMMANDEE', montantCentimes: ligne.montantCentimes },
      }));
      await this.audit.consignerPlusieurs(parPiece, tx);

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.PLANIFICATION_PRIME,
          resourceId: campagneId,
          action: AUDIT_ACTIONS.SOUMETTRE,
          actorUserId: acteurId,
          before: null,
          after: {
            recommandations: ids.length,
            totalRecommandeCentimes: plan.totaux.totalRecommandeCentimes,
            departementId: plan.enveloppe?.departementId ?? null,
            resteCentimes: plan.totaux.resteCentimes,
            horsEnveloppe: plan.totaux.horsEnveloppe,
          },
        },
        tx,
      );
    });

    // Hors transaction (`HRP-060`) : les RH sont prévenues une fois la
    // soumission acquise, jamais avant.
    await this.circuit.annoncerEntree(ids);

    return {
      planification: await this.lire(campagneId, requete),
      recommandationsSoumises: ids.length,
      horsEnveloppe: plan.totaux.horsEnveloppe,
    };
  }

  // -------------------------------------------------------------------------

  /**
   * L'enveloppe que ce manager arbitre : celle de **son** département, à
   * défaut celle du département le plus représenté dans son équipe.
   *
   * Le **disponible exclut ce que l'équipe a déjà fait approuver** : sinon,
   * une fois une prime de l'équipe approuvée, son montant serait compté deux
   * fois — dans l'approuvé de l'enveloppe et dans le total du tableau.
   */
  private async enveloppe(
    lignes: readonly LignePlanificationPrime[],
    departementDuManager: string | null,
    exercice: number,
  ): Promise<EnveloppePlanification | null> {
    const departementId = departementDuManager ?? departementMajoritaire(lignes);
    if (departementId === null) return null;

    const suivi = await this.budgets.suiviDe(departementId, exercice);
    if (!suivi) return null;

    const perimetre = new Set(suivi.perimetre);
    const dejaApprouveParLEquipe = lignes
      .filter((ligne) => perimetre.has(ligne.departementId))
      .filter((ligne) => ligne.statut !== null && ENGAGEANTS.has(ligne.statut))
      .reduce((somme, ligne) => somme + (ligne.montantCentimes ?? 0), 0);

    return {
      departementId: suivi.departementId,
      departement: suivi.departement,
      exercice: suivi.exercice,
      alloueCentimes: suivi.alloueCentimes,
      plafondCentimes: suivi.plafondCentimes,
      disponibleCentimes: suivi.plafondCentimes - (suivi.approuveCentimes - dejaApprouveParLEquipe),
      perimetre: suivi.perimetre,
    };
  }

  private async departementDe(employeId: string): Promise<string | null> {
    const dossier = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findFirst({
          where: { id: employeId },
          select: { departmentId: true },
        }),
    );
    return dossier?.departmentId ?? null;
  }

  /** Les tolérances des politiques figées sur les pièces, en une requête. */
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

  private async devise(): Promise<string> {
    const entreprise = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: requireTenantId() },
      select: { currency: true },
    });
    return entreprise.currency;
  }
}

const ENGAGEANTS = new Set<string>(STATUTS_ENGAGEANTS);

/**
 * L'exercice budgétaire d'une campagne : l'année où **finit la période
 * évaluée**. Une campagne d'octobre 2026 à septembre 2027 récompense une
 * année dont le dernier mois est en 2027, et c'est l'enveloppe de 2027 qui
 * la paie.
 */

/** Le département le plus représenté, à égalité le premier par identifiant. */
function departementMajoritaire(lignes: readonly LignePlanificationPrime[]): string | null {
  const comptes = new Map<string, number>();
  for (const ligne of lignes) {
    comptes.set(ligne.departementId, (comptes.get(ligne.departementId) ?? 0) + 1);
  }
  let retenu: string | null = null;
  let maximum = 0;
  for (const [departementId, compte] of [...comptes].sort(([a], [b]) => a.localeCompare(b))) {
    if (compte > maximum) {
      retenu = departementId;
      maximum = compte;
    }
  }
  return retenu;
}

function refusSoumise(): ApiException {
  return ApiException.conflict(REFUS_PLANIFICATION_PRIME.SOUMISE, [
    { field: 'statut', rule: REFUS_PLANIFICATION_PRIME.SOUMISE },
  ]);
}
