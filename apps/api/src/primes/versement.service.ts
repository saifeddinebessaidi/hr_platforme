import {
  REFUS_VERSEMENT_PRIME,
  STATUTS_EXPORTABLES,
  STATUTS_VISIBLES_PAR_L_EMPLOYE,
  type AnnulerVersementInput,
  type ConfirmerVersementInput,
  type DetailCalculPrime,
  type ExportPrimesInput,
  type HistoriquePrimes,
  type MaPrime,
  type MesPrimes,
  type PrimeHistorique,
  type StatutExportable,
  type VersementPrime,
  type VisibilitePrimes,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { exerciceDe } from './exercice';

/** Une ligne du fichier de paie (`CA-1`). */
export interface LigneExportPrime {
  matricule: string;
  nom: string;
  prenom: string;
  departement: string;
  campagne: string;
  exercice: number;
  montantCentimes: number;
  statut: StatutExportable;
  /** `AAAA-MM-JJ`, ou `null` tant que le versement n'est pas déclaré. */
  verseeLe: string | null;
}

/** Lignes lues par lot : l'export avance par curseur, jamais par décalage (`HRP-042`). */
const TAILLE_LOT_EXPORT = 500;

function dateCivile(date: Date | null): string | null {
  return date === null ? null : date.toISOString().slice(0, 10);
}

function aujourdhuiUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Historique, export et versement des primes (HRP-125, `EXI-PRI-05`).
 *
 * **Le versement est déclaré, jamais effectué** : aucune méthode ici ne
 * paie, ne calcule ni ne transmet quoi que ce soit à un tiers. `confirmer`
 * enregistre qu'un fait a eu lieu ailleurs, à une date que quelqu'un a
 * constatée ; `annuler` défait une déclaration erronée, motif à l'appui.
 *
 * **`CA-6` n'a pas une ligne de code ici** : chaque route déclare sa
 * permission (`HRP-017`), et `BonusRecommendation` comme `Employee` sont
 * dans `SCOPED_MODELS` (`HRP-036`, `HRP-120`) — qui voit les primes de qui
 * est la portée de la permission déclarée, aucun filtre n'est écrit.
 */
@Injectable()
export class VersementPrimeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // CA-5 — l'historique d'un dossier
  // -------------------------------------------------------------------------

  /**
   * Les primes d'un dossier, **tous exercices**, du plus récent au plus
   * ancien.
   *
   * Le dossier est lu **sous la portée** : hors périmètre, 404 et non une
   * liste vide (`HRP-045`). Les brouillons n'y figurent pas — ils sont le
   * travail en cours d'un manager, pas encore une recommandation.
   */
  async historique(employeId: string, acteurId: string): Promise<HistoriquePrimes> {
    const dossier = await this.prisma.db.employee.findFirst({
      where: { id: employeId },
      select: { id: true, userId: true },
    });
    if (!dossier) throw ApiException.notFound('employee');

    // Son propre historique passe par Mon espace, sous la politique de
    // l'entreprise (`CA-4`) — sinon un responsable RH y lirait sa prime
    // encore en circuit, que `HRP-120` a voulue invisible à son titulaire.
    if (dossier.userId !== null && dossier.userId === acteurId) {
      throw ApiException.forbidden(REFUS_VERSEMENT_PRIME.PROPRE_HISTORIQUE, [
        { field: 'employeId', rule: REFUS_VERSEMENT_PRIME.PROPRE_HISTORIQUE },
      ]);
    }

    const [lignes, devise] = await Promise.all([
      this.prisma.db.bonusRecommendation.findMany({
        where: { employeeId: employeId, status: { not: 'BROUILLON' } },
        orderBy: [{ campaign: { periodEnd: 'desc' } }, { id: 'asc' }],
        select: {
          id: true,
          campaignId: true,
          status: true,
          amountCents: true,
          suggestedAmountCents: true,
          calculationDetail: true,
          authorizedAt: true,
          paidOn: true,
          campaign: { select: { name: true, periodEnd: true } },
          department: { select: { name: true } },
        },
      }),
      this.devise(),
    ]);

    const primes: PrimeHistorique[] = lignes.map((ligne) => ({
      recommandationId: ligne.id,
      campagneId: ligne.campaignId,
      campagneNom: ligne.campaign.name,
      exercice: exerciceDe(ligne.campaign.periodEnd),
      departementNom: ligne.department.name,
      statut: ligne.status,
      montantCentimes: ligne.amountCents,
      montantSuggereCentimes: ligne.suggestedAmountCents,
      scorePourCent: (ligne.calculationDetail as DetailCalculPrime | null)?.scorePourCent ?? null,
      autoriseeLe: ligne.authorizedAt?.toISOString() ?? null,
      verseeLe: dateCivile(ligne.paidOn),
    }));
    return { devise, primes };
  }

  // -------------------------------------------------------------------------
  // CA-4 — mes primes
  // -------------------------------------------------------------------------

  /**
   * Mes primes **décidées**, si l'entreprise les publie.
   *
   * Hors portée, et c'est la condition même de la lecture : aucune
   * permission `primes.*` n'est détenue en portée `propre` (`HRP-120`), et
   * le dossier vient de la session (`HRP-068`) — la seule ligne lisible est
   * la sienne. Ce qui est encore en circuit **n'est pas demandé** à la base.
   */
  async mesPrimes(employeId: string): Promise<MesPrimes> {
    return runWithoutAuthzScope(async () => {
      const entreprise = await this.prisma.db.tenant.findUnique({
        where: { id: requireTenantId() },
        select: { bonusVisibleToEmployee: true, currency: true },
      });
      if (!entreprise?.bonusVisibleToEmployee) return { visible: false };

      const lignes = await this.prisma.db.bonusRecommendation.findMany({
        where: { employeeId: employeId, status: { in: [...STATUTS_VISIBLES_PAR_L_EMPLOYE] } },
        orderBy: [{ campaign: { periodEnd: 'desc' } }, { id: 'asc' }],
        select: {
          id: true,
          status: true,
          amountCents: true,
          authorizedAt: true,
          paidOn: true,
          campaign: { select: { name: true, periodEnd: true } },
        },
      });

      const primes: MaPrime[] = lignes.map((ligne) => ({
        recommandationId: ligne.id,
        campagneNom: ligne.campaign.name,
        exercice: exerciceDe(ligne.campaign.periodEnd),
        statut: ligne.status as StatutExportable,
        // Une prime autorisée porte toujours un montant (`HRP-122`).
        montantCentimes: ligne.amountCents ?? 0,
        autoriseeLe: ligne.authorizedAt?.toISOString() ?? null,
        verseeLe: dateCivile(ligne.paidOn),
      }));
      return { visible: true, devise: entreprise.currency, primes };
    });
  }

  async visibilite(): Promise<VisibilitePrimes> {
    const entreprise = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.tenant.findUnique({
          where: { id: requireTenantId() },
          select: { bonusVisibleToEmployee: true },
        }),
    );
    return { visibleParEmploye: entreprise?.bonusVisibleToEmployee ?? false };
  }

  /** `CA-4` — la politique se règle, et le changement se consigne avec son avant. */
  async modifierVisibilite(entree: VisibilitePrimes, acteurId: string): Promise<VisibilitePrimes> {
    const avant = await this.visibilite();
    if (avant.visibleParEmploye === entree.visibleParEmploye) return avant;

    const tenantId = requireTenantId();
    await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.$transaction(async (tx) => {
          await tx.tenant.update({
            where: { id: tenantId },
            data: { bonusVisibleToEmployee: entree.visibleParEmploye },
          });
          await this.audit.consigner(
            {
              action: AUDIT_ACTIONS.MODIFIER,
              resourceType: AUDIT_RESOURCES.POLITIQUE_PRIME,
              resourceId: tenantId,
              actorUserId: acteurId,
              before: { visibleParEmploye: avant.visibleParEmploye },
              after: { visibleParEmploye: entree.visibleParEmploye },
            },
            tx,
          );
        }),
    );
    return entree;
  }

  // -------------------------------------------------------------------------
  // CA-3, CA-8 — le versement déclaré
  // -------------------------------------------------------------------------

  /**
   * `CA-3` — déclarer qu'une prime autorisée a été versée hors plateforme.
   *
   * La date est **le fait**, et elle est contrôlée deux fois (service et
   * `CHECK`) : un versement constaté n'a pas lieu demain, ni avant
   * l'autorisation qui le permettait. La concurrence se tranche par le
   * statut de départ (`HRP-062`) : deux confirmations simultanées n'en
   * écrivent qu'une.
   */
  async confirmer(
    recommandationId: string,
    entree: ConfirmerVersementInput,
    acteurId: string,
  ): Promise<VersementPrime> {
    const prime = await this.lirePourVersement(recommandationId, acteurId);
    if (prime.status !== 'AUTORISEE') {
      throw ApiException.conflict(REFUS_VERSEMENT_PRIME.NON_AUTORISEE, [
        {
          field: 'statut',
          rule: REFUS_VERSEMENT_PRIME.NON_AUTORISEE,
          params: { statut: prime.status },
        },
      ]);
    }

    const date = entree.dateVersement;
    if (date > aujourdhuiUtc()) {
      throw ApiException.validation([
        { field: 'dateVersement', rule: REFUS_VERSEMENT_PRIME.DATE_FUTURE },
      ]);
    }
    const autoriseeLe = dateCivile(prime.authorizedAt);
    if (autoriseeLe !== null && date < autoriseeLe) {
      throw ApiException.validation([
        {
          field: 'dateVersement',
          rule: REFUS_VERSEMENT_PRIME.DATE_AVANT_AUTORISATION,
          params: { autoriseeLe },
        },
      ]);
    }

    await this.prisma.db.$transaction(async (tx) => {
      const { count } = await tx.bonusRecommendation.updateMany({
        where: { id: recommandationId, status: 'AUTORISEE' },
        data: {
          status: 'VERSEE',
          paidOn: new Date(`${date}T00:00:00.000Z`),
          paymentConfirmedAt: new Date(),
          paymentConfirmedByUserId: acteurId,
        },
      });
      if (count !== 1) {
        throw ApiException.conflict(REFUS_VERSEMENT_PRIME.NON_AUTORISEE, [
          { field: 'statut', rule: REFUS_VERSEMENT_PRIME.NON_AUTORISEE },
        ]);
      }
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CONFIRMER_VERSEMENT,
          resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
          resourceId: recommandationId,
          actorUserId: acteurId,
          before: { statut: 'AUTORISEE' },
          after: { statut: 'VERSEE', verseeLe: date, montantCentimes: prime.amountCents },
        },
        tx,
      );
    });

    return { recommandationId, statut: 'VERSEE', verseeLe: date };
  }

  /**
   * `CA-8` — annuler une confirmation saisie par erreur.
   *
   * Un **pas en arrière déclaré** (`HRP-087`), le seul que la table de
   * `HRP-122` ouvre après l'autorisation : la prime redevient `AUTORISEE` et
   * perd sa date — rouvrir **défait exactement** ce que la confirmation
   * avait écrit. Le motif est le geste : il vit dans le `reason` du journal,
   * écrit dans la même transaction.
   */
  async annuler(
    recommandationId: string,
    entree: AnnulerVersementInput,
    acteurId: string,
  ): Promise<VersementPrime> {
    const prime = await this.lirePourVersement(recommandationId, acteurId);
    if (prime.status !== 'VERSEE') {
      throw ApiException.conflict(REFUS_VERSEMENT_PRIME.NON_VERSEE, [
        {
          field: 'statut',
          rule: REFUS_VERSEMENT_PRIME.NON_VERSEE,
          params: { statut: prime.status },
        },
      ]);
    }

    await this.prisma.db.$transaction(async (tx) => {
      const { count } = await tx.bonusRecommendation.updateMany({
        where: { id: recommandationId, status: 'VERSEE' },
        data: {
          status: 'AUTORISEE',
          paidOn: null,
          paymentConfirmedAt: null,
          paymentConfirmedByUserId: null,
        },
      });
      if (count !== 1) {
        throw ApiException.conflict(REFUS_VERSEMENT_PRIME.NON_VERSEE, [
          { field: 'statut', rule: REFUS_VERSEMENT_PRIME.NON_VERSEE },
        ]);
      }
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.ANNULER_VERSEMENT,
          resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
          resourceId: recommandationId,
          actorUserId: acteurId,
          before: { statut: 'VERSEE', verseeLe: dateCivile(prime.paidOn) },
          after: { statut: 'AUTORISEE' },
          reason: entree.motif,
        },
        tx,
      );
    });

    return { recommandationId, statut: 'AUTORISEE', verseeLe: null };
  }

  /**
   * La prime, **sous la portée** de la route — 404 hors périmètre — et le
   * refus de `RG-PRI-03`, posé en 403 parce que la personne sait que son
   * dossier existe (`HRP-085`, `HRP-120`) ; un déclencheur le répète en base.
   */
  private async lirePourVersement(recommandationId: string, acteurId: string) {
    const prime = await this.prisma.db.bonusRecommendation.findFirst({
      where: { id: recommandationId },
      select: {
        status: true,
        amountCents: true,
        authorizedAt: true,
        paidOn: true,
        employee: { select: { userId: true } },
      },
    });
    if (!prime) throw ApiException.notFound('recommandation_prime');
    if (prime.employee.userId !== null && prime.employee.userId === acteurId) {
      throw ApiException.forbidden(REFUS_VERSEMENT_PRIME.PROPRE_DOSSIER, [
        { field: 'recommandationId', rule: REFUS_VERSEMENT_PRIME.PROPRE_DOSSIER },
      ]);
    }
    return prime;
  }

  // -------------------------------------------------------------------------
  // CA-1, CA-7 — l'export vers la paie
  // -------------------------------------------------------------------------

  /**
   * Les primes **décidées**, lot par lot, sous la portée de la route.
   *
   * `CA-7` tient par le `where` et par le schéma : le statut est **dans la
   * liste** `STATUTS_EXPORTABLES`, et le filtre reçu ne peut que la
   * resserrer. Rend le nombre de lignes écrites, que l'audit consigne.
   */
  async diffuserExport(
    filtre: ExportPrimesInput,
    ecrire: (lot: readonly LigneExportPrime[]) => Promise<void>,
  ): Promise<number> {
    const statuts = filtre.statut ? [filtre.statut] : [...STATUTS_EXPORTABLES];
    const periode =
      filtre.exercice === undefined
        ? undefined
        : {
            gte: new Date(Date.UTC(filtre.exercice, 0, 1)),
            lt: new Date(Date.UTC(filtre.exercice + 1, 0, 1)),
          };

    let curseur: string | undefined;
    let total = 0;
    for (;;) {
      const lot = await this.prisma.db.bonusRecommendation.findMany({
        where: {
          status: { in: statuts },
          ...(periode ? { campaign: { periodEnd: periode } } : {}),
        },
        orderBy: { id: 'asc' },
        take: TAILLE_LOT_EXPORT,
        ...(curseur ? { cursor: { id: curseur }, skip: 1 } : {}),
        select: {
          id: true,
          status: true,
          amountCents: true,
          paidOn: true,
          employee: { select: { employeeNumber: true, firstName: true, lastName: true } },
          department: { select: { name: true } },
          campaign: { select: { name: true, periodEnd: true } },
        },
      });
      if (lot.length === 0) break;

      await ecrire(
        lot.map((ligne) => ({
          matricule: ligne.employee.employeeNumber,
          nom: ligne.employee.lastName,
          prenom: ligne.employee.firstName,
          departement: ligne.department.name,
          campagne: ligne.campaign.name,
          exercice: exerciceDe(ligne.campaign.periodEnd),
          montantCentimes: ligne.amountCents ?? 0,
          statut: ligne.status as StatutExportable,
          verseeLe: dateCivile(ligne.paidOn),
        })),
      );
      total += lot.length;
      curseur = lot[lot.length - 1]?.id;
      if (lot.length < TAILLE_LOT_EXPORT) break;
    }
    return total;
  }

  async devise(): Promise<string> {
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
