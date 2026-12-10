import {
  COLONNES_RECOMMANDATION_PRIME,
  REFUS_BUDGET_PRIME,
  STATUTS_ENGAGEANTS,
  STATUTS_RECOMMANDES,
  TABLE_RECOMMANDATION_PRIME,
  composerSuivi,
  justificationSuffisante,
  verdictApprobationBudget,
  type AllouerBudgetPrimeInput,
  type BudgetPrime,
  type DemanderExceptionBudgetInput,
  type ExceptionBudgetPrime,
  type ReviserBudgetPrimeInput,
  type SuiviBudgetPrime,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { descendants, tableDesParents } from '../common/hierarchie';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Budget de primes par département (HRP-119, `EXI-PRI-02`, `RG-PRI-02`).
 *
 * Six décisions portent ce service.
 *
 * **Le contrôle porte sur l'approuvé, jamais sur le recommandé** : bloquer
 * la recommandation empêcherait de remonter le besoin réel, et l'écart entre
 * ce besoin et l'enveloppe est précisément ce que les RH et la Finance
 * viennent arbitrer (`CA-2`, `CA-3`). Une recommandation hors enveloppe est
 * donc **acceptée et signalée**, jamais refusée.
 *
 * **Aucun compteur** : l'alloué est une donnée, le recommandé et l'approuvé
 * sont des **sommes** relues à chaque lecture (`HRP-058`, même refus). C'est
 * ce qui donne `CA-8` sans une ligne de code — une approbation retirée quitte
 * les statuts engageants et rend son montant d'elle-même.
 *
 * **Le contrôle est transactionnel** (`CA-5`) : `pg_advisory_xact_lock` sur
 * `(entreprise, département, exercice)` pris **avant** la lecture de
 * l'approuvé, parce que deux approbations simultanées liraient sinon le même
 * chiffre et passeraient toutes les deux (`HRP-058`, `HRP-061`, même
 * technique et même raison).
 *
 * **L'exception relève le plafond, elle ne réécrit pas le budget** : le
 * montant voté reste lisible, et l'écart entre les deux est ce qu'un
 * contrôle vient relire — « de combien a-t-on dépassé, et qui l'a
 * autorisé ? ».
 *
 * **La table des recommandations est décrite avant d'exister** (`HRP-033`,
 * `HRP-075`, `HRP-108`, `HRP-117`), et son nom vient du **contrat partagé** :
 * trois modules la décrivent désormais, et deux l'avaient déjà nommée
 * différemment.
 *
 * **La portée est levée pour agréger** (`HRP-041`, `HRP-057`, `HRP-110`) :
 * une enveloppe est une décision d'entreprise, et sous l'attribution d'un
 * responsable de site le disponible aurait été calculé sur un échantillon —
 * c'est-à-dire une approbation acceptée sur un budget qui ne reste pas. Il
 * n'en sort **aucune ligne nominative** : des montants par département.
 *
 * **`BonusBudget` n'entre pas dans `SCOPED_MODELS`**, et ce n'est pas un
 * oubli : toute la machinerie de portée est indexée sur l'**employé**
 * (`employeField` est obligatoire), or un budget n'en porte aucun — sous une
 * portée `propre` ou `equipe`, le filtre serait posé sur une colonne qui
 * n'existe pas. Une enveloppe est une décision de l'**organisation** et non
 * une ligne portée par un dossier (`HRP-081`, `HRP-089`, même partage), et
 * la consolidation traverse volontiers le périmètre de celui qui lit : c'est
 * la **permission** qui tient l'accès, pas la portée.
 */
@Injectable()
export class BudgetsPrimeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Les budgets d'un exercice, avec leur département. */
  async lister(exercice: number): Promise<BudgetPrime[]> {
    const [lignes, devise] = await Promise.all([
      this.prisma.db.bonusBudget.findMany({
        where: { fiscalYear: exercice },
        include: { department: { select: { name: true } } },
      }),
      this.devise(),
    ]);

    return lignes
      .map((ligne) => projeter(ligne, devise))
      .sort((a, b) => a.departement.localeCompare(b.departement, 'fr'));
  }

  /**
   * `CA-3` — le suivi d'un exercice : alloué, recommandé, approuvé, écart.
   *
   * Un département **sans budget n'apparaît pas** : « 0 alloué » décrirait
   * une enveloppe votée à zéro, quand la situation est qu'aucune n'a été
   * votée (`HRP-099`, « zéro n'est pas jamais »). L'allocation est l'écran
   * qui montre ce qui reste à faire.
   */
  async suivi(exercice: number): Promise<SuiviBudgetPrime[]> {
    const budgets = await this.lister(exercice);
    if (budgets.length === 0) return [];

    const perimetres = await this.perimetres(budgets);
    const [montants, exceptions] = await Promise.all([
      this.montantsParDepartement(),
      this.exceptionsAccordees(budgets.map((budget) => budget.id)),
    ]);

    return budgets.map((budget) => {
      const perimetre = perimetres.get(budget.departementId) ?? [budget.departementId];
      return composerSuivi({
        budget,
        perimetre,
        exceptionsCentimes: exceptions.get(budget.id) ?? 0,
        recommandeCentimes: cumuler(montants.recommande, perimetre),
        approuveCentimes: cumuler(montants.approuve, perimetre),
      });
    });
  }

  /**
   * `HRP-121`, `CA-3` — le suivi **d'un** département, pour l'écran du
   * manager.
   *
   * **Hors portée, et sans permission de budget** : le manager ne détient pas
   * `primes.budget.consulter`, qui désigne une autre population (Finance, RH,
   * auditeur) — la lui accorder lui aurait ouvert toutes les enveloppes. Ce
   * qu'il lit ici est un chiffre, celui du département qu'il arbitre, et
   * c'est l'endpoint de la planification qui le lui sert. Même calcul que
   * `suivi`, par `composerSuivi` : deux calculs auraient fini par ne pas
   * annoncer le même disponible au manager et à la Finance.
   *
   * `null` quand aucune enveloppe n'est votée — **rien d'alloué n'est pas
   * zéro** (`HRP-083`, `HRP-099`).
   */
  async suiviDe(departementId: string, exercice: number): Promise<SuiviBudgetPrime | null> {
    return runWithoutAuthzScope(async () => {
      const ligne = await this.prisma.db.bonusBudget.findFirst({
        where: { departmentId: departementId, fiscalYear: exercice },
        include: { department: { select: { name: true } } },
      });
      if (!ligne) return null;

      const budget = projeter(ligne, await this.devise());
      const perimetres = await this.perimetres([budget]);
      const perimetre = perimetres.get(departementId) ?? [departementId];
      const [montants, exceptions] = await Promise.all([
        this.montantsParDepartement(),
        this.exceptionsAccordees([budget.id]),
      ]);

      return composerSuivi({
        budget,
        perimetre,
        exceptionsCentimes: exceptions.get(budget.id) ?? 0,
        recommandeCentimes: cumuler(montants.recommande, perimetre),
        approuveCentimes: cumuler(montants.approuve, perimetre),
      });
    });
  }

  /** `CA-7` — allouer une enveloppe. Le motif est exigé dès l'écriture. */
  async allouer(entree: AllouerBudgetPrimeInput, acteurId: string): Promise<BudgetPrime> {
    await this.assurerDepartement(entree.departementId);

    const existant = await this.prisma.db.bonusBudget.findFirst({
      where: { departmentId: entree.departementId, fiscalYear: entree.exercice },
      select: { id: true },
    });
    if (existant) {
      throw ApiException.conflict(REFUS_BUDGET_PRIME.BUDGET_EXISTANT, [
        { field: 'departementId', rule: REFUS_BUDGET_PRIME.BUDGET_EXISTANT },
      ]);
    }

    const devise = await this.devise();

    return this.prisma.db.$transaction(async (tx) => {
      const cree = await tx.bonusBudget.create({
        data: {
          tenantId: requireTenantId(),
          departmentId: entree.departementId,
          fiscalYear: entree.exercice,
          allocatedCents: entree.montantCentimes,
          consolidation: entree.consolidation,
          createdByUserId: acteurId,
        },
        include: { department: { select: { name: true } } },
      });

      const budget = projeter(cree, devise);
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.BUDGET_PRIME,
          resourceId: budget.id,
          actorUserId: acteurId,
          reason: entree.motif,
          before: null,
          after: pourAudit(budget),
        },
        tx,
      );
      return budget;
    });
  }

  /**
   * `CA-7` — réviser une enveloppe en cours de campagne.
   *
   * L'entrée d'audit porte **l'avant, l'après et le motif**, et le motif est
   * exigé par le schéma plutôt que recueilli après coup : « qui l'a changé,
   * quand, et pourquoi » ne se reconstitue pas (`HRP-021`, `HRP-025`, même
   * règle). Le rang de révision se compte, mais **l'historique reste dérivé
   * du journal** — une seconde table de révisions aurait été un registre à
   * tenir à côté de celui qu'un contrôle vient lire (`HRP-087`).
   */
  async reviser(
    id: string,
    entree: ReviserBudgetPrimeInput,
    acteurId: string,
  ): Promise<BudgetPrime> {
    const avant = await this.lire(id);

    return this.prisma.db.$transaction(async (tx) => {
      const modifie = await tx.bonusBudget.update({
        where: { id },
        data: {
          allocatedCents: entree.montantCentimes,
          consolidation: entree.consolidation,
          version: { increment: 1 },
        },
        include: { department: { select: { name: true } } },
      });

      const apres = projeter(modifie, avant.devise);

      // L'audit ne consigne que **ce qui a changé** (`HRP-039`, `HRP-082`),
      // mais la révision est consignée même à l'identique quand un motif a
      // été fourni : c'est la décision qu'on vient relire, pas la différence.
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.MODIFIER,
          resourceType: AUDIT_RESOURCES.BUDGET_PRIME,
          resourceId: id,
          actorUserId: acteurId,
          reason: entree.motif,
          before: pourAudit(avant),
          after: pourAudit(apres),
        },
        tx,
      );
      return apres;
    });
  }

  /**
   * `CA-1`, `CA-5`, `RG-PRI-02` — cette approbation tient-elle dans
   * l'enveloppe ?
   *
   * **Appelée dans la transaction de l'approbation**, jamais avant elle :
   * c'est `reserverDans` de `HRP-058` et `avancerDans` de `HRP-114`, même
   * forme et même raison — un contrôle fait à côté laisserait une fenêtre
   * entre la vérification et l'écriture, et `CA-5` est exactement ce cas.
   * `HRP-122` l'appellera au moment où il passe une prime en `APPROUVEE`.
   *
   * **Aucun endpoint ne l'expose** (`HRP-058`, `HRP-083`, même arbitrage) :
   * contrôler sans approuver ne veut rien dire, et l'ouvrir offrirait un
   * chemin pour consommer une enveloppe sans décision.
   */
  async controlerDans(
    tx: ClientTransaction,
    departementId: string,
    exercice: number,
    montantCentimes: number,
  ): Promise<void> {
    await this.verrouiller(tx, departementId, exercice);

    const budget = await tx.bonusBudget.findFirst({
      where: { departmentId: departementId, fiscalYear: exercice },
      include: { department: { select: { name: true } } },
    });
    if (!budget) {
      throw ApiException.conflict(REFUS_BUDGET_PRIME.BUDGET_ABSENT, [
        {
          field: 'departementId',
          rule: REFUS_BUDGET_PRIME.BUDGET_ABSENT,
          params: { exercice },
        },
      ]);
    }

    const devise = await this.devise();
    const projete = projeter(budget, devise);
    const perimetres = await this.perimetres([projete]);
    const perimetre = perimetres.get(departementId) ?? [departementId];

    const [montants, exceptions] = await Promise.all([
      this.montantsParDepartement(tx),
      this.exceptionsAccordees([budget.id], tx),
    ]);

    const suivi = composerSuivi({
      budget: projete,
      perimetre,
      exceptionsCentimes: exceptions.get(budget.id) ?? 0,
      recommandeCentimes: cumuler(montants.recommande, perimetre),
      approuveCentimes: cumuler(montants.approuve, perimetre),
    });

    const verdict = verdictApprobationBudget(
      suivi.plafondCentimes,
      suivi.approuveCentimes,
      montantCentimes,
    );
    if (verdict.autorise) return;

    // Le refus **porte le dépassement** plutôt qu'un booléen : « il manque
    // 1 200 € » se corrige — en révisant l'enveloppe ou en demandant une
    // exception —, « budget dépassé » se subit (`HRP-061`, `HRP-076`).
    throw ApiException.conflict(REFUS_BUDGET_PRIME.BUDGET_DEPASSE, [
      {
        field: 'montantCentimes',
        rule: REFUS_BUDGET_PRIME.BUDGET_DEPASSE,
        params: {
          depassementCentimes: verdict.depassementCentimes,
          disponibleCentimes: suivi.disponibleCentimes,
          plafondCentimes: suivi.plafondCentimes,
        },
      },
    ]);
  }

  // -------------------------------------------------------------------------
  // Exceptions
  // -------------------------------------------------------------------------

  async exceptions(budgetId: string): Promise<ExceptionBudgetPrime[]> {
    await this.lire(budgetId);
    const lignes = await this.prisma.db.bonusBudgetException.findMany({
      where: { budgetId },
      orderBy: { createdAt: 'desc' },
    });
    return lignes.map(projeterException);
  }

  /** `CA-4` — demander une exception : la justification est le geste. */
  async demanderException(
    budgetId: string,
    entree: DemanderExceptionBudgetInput,
    acteurId: string,
  ): Promise<ExceptionBudgetPrime> {
    await this.lire(budgetId);

    // Posée au schéma, ici et en base (`HRP-035`, `HRP-062`, `HRP-106`) :
    // l'écran n'est pas le seul chemin d'écriture.
    if (!justificationSuffisante(entree.justification)) {
      throw ApiException.validation([
        { field: 'justification', rule: REFUS_BUDGET_PRIME.JUSTIFICATION_INSUFFISANTE },
      ]);
    }

    return this.prisma.db.$transaction(async (tx) => {
      const creee = await tx.bonusBudgetException.create({
        data: {
          tenantId: requireTenantId(),
          budgetId,
          recommendationId: entree.recommandationId ?? null,
          amountCents: entree.montantCentimes,
          justification: entree.justification,
          requestedByUserId: acteurId,
        },
      });

      const exception = projeterException(creee);
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.EXCEPTION_BUDGET,
          resourceId: exception.id,
          actorUserId: acteurId,
          reason: entree.justification,
          before: null,
          after: { budgetId, montantCentimes: exception.montantCentimes },
        },
        tx,
      );
      return exception;
    });
  }

  /**
   * `CA-4` — trancher une exception, à un **niveau supérieur**.
   *
   * La permission `primes.budget.deroger` n'est détenue par aucun rôle qui
   * approuve des primes : l'exception est au-dessus de l'approbateur
   * Finance, sans quoi il se l'accorderait lui-même et `RG-PRI-02` ne
   * coûterait rien. **Nul n'accorde celle qu'il a demandée**, posé ici et par
   * un `CHECK` en base (`HRP-063`, `HRP-106`, même engagement).
   */
  async trancherException(
    exceptionId: string,
    statut: 'ACCORDEE' | 'REFUSEE',
    acteurId: string,
  ): Promise<ExceptionBudgetPrime> {
    const avant = await this.prisma.db.bonusBudgetException.findUnique({
      where: { id: exceptionId },
    });
    if (!avant) throw ApiException.notFound('exception_budget');

    if (avant.status !== 'DEMANDEE') {
      throw ApiException.conflict(REFUS_BUDGET_PRIME.EXCEPTION_TRANCHEE, [
        {
          field: 'statut',
          rule: REFUS_BUDGET_PRIME.EXCEPTION_TRANCHEE,
          params: { statut: avant.status },
        },
      ]);
    }
    if (avant.requestedByUserId === acteurId) {
      throw ApiException.forbidden(REFUS_BUDGET_PRIME.EXCEPTION_AUTO_ACCORDEE);
    }

    return this.prisma.db.$transaction(async (tx) => {
      const tranchee = await tx.bonusBudgetException.update({
        where: { id: exceptionId },
        data: { status: statut, decidedByUserId: acteurId, decidedAt: new Date() },
      });

      const exception = projeterException(tranchee);
      await this.audit.consigner(
        {
          /*
           * **Un verbe propre pour l'accord seulement** (`HRP-113`, même
           * asymétrie sur `publication_anticipee`) : accorder une
           * dérogation est ce qu'une contestation vient chercher, et la
           * trouver parmi les décisions ordinaires reviendrait à ne pas
           * l'avoir consignée ; la refuser laisse la règle intacte.
           */
          action: statut === 'ACCORDEE' ? AUDIT_ACTIONS.DEROGER : AUDIT_ACTIONS.DECIDER,
          resourceType: AUDIT_RESOURCES.EXCEPTION_BUDGET,
          resourceId: exception.id,
          actorUserId: acteurId,
          reason: exception.justification,
          before: { statut: 'DEMANDEE' },
          after: { statut: exception.statut, montantCentimes: exception.montantCentimes },
        },
        tx,
      );
      return exception;
    });
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  async lire(id: string): Promise<BudgetPrime> {
    const ligne = await this.prisma.db.bonusBudget.findUnique({
      where: { id },
      include: { department: { select: { name: true } } },
    });
    if (!ligne) throw ApiException.notFound('budget_prime');
    return projeter(ligne, await this.devise());
  }

  /**
   * `CA-5` — le verrou, pris **avant** toute lecture de l'approuvé.
   *
   * Sur `(entreprise, département, exercice)` et non sur la ligne de budget :
   * c'est l'**enveloppe** qu'on protège, et deux approbations sur deux
   * départements disjoints n'ont aucune raison de s'attendre (`HRP-058`,
   * même découpage).
   */
  private async verrouiller(
    tx: ClientTransaction,
    departementId: string,
    exercice: number,
  ): Promise<void> {
    await tx.$executeRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtextextended('hrp:budget:' || $1::text || ':' || $2::text || ':' || $3::text, 0))`,
      requireTenantId(),
      departementId,
      String(exercice),
    );
  }

  /** `CA-6` — le périmètre compté par chaque budget, selon son mode. */
  private async perimetres(
    budgets: readonly BudgetPrime[],
  ): Promise<Map<string, readonly string[]>> {
    const consolides = budgets.filter((budget) => budget.consolidation === 'CONSOLIDE');
    if (consolides.length === 0) {
      return new Map(budgets.map((budget) => [budget.departementId, [budget.departementId]]));
    }

    // La portée est levée : un budget consolidé compte sa branche entière,
    // et une branche traverse volontiers le périmètre de celui qui lit.
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.department.findMany({ select: { id: true, parentId: true } }),
    );
    const parents = tableDesParents(lignes);

    return new Map(
      budgets.map((budget) => [
        budget.departementId,
        budget.consolidation === 'CONSOLIDE'
          ? descendants(parents, budget.departementId)
          : [budget.departementId],
      ]),
    );
  }

  /** Les exceptions **accordées**, par budget. Une demande n'ouvre rien. */
  private async exceptionsAccordees(
    budgetIds: readonly string[],
    tx?: ClientTransaction,
  ): Promise<Map<string, number>> {
    if (budgetIds.length === 0) return new Map();
    const client = tx ?? this.prisma.db;

    const lignes = await client.bonusBudgetException.groupBy({
      by: ['budgetId'],
      where: { budgetId: { in: [...budgetIds] }, status: 'ACCORDEE' },
      _sum: { amountCents: true },
    });

    return new Map(lignes.map((ligne) => [ligne.budgetId, ligne._sum.amountCents ?? 0]));
  }

  /**
   * Le recommandé et l'approuvé, par département, **lus sur une table qui
   * n'existe pas encore** (`HRP-117`, même technique).
   *
   * PostgreSQL résout le nom d'une table à la **planification** : le
   * `to_regclass` et la requête qui en dépend sont donc en **deux temps**
   * (`HRP-108`, leçon déjà payée). Tant que `HRP-120` n'a pas créé la table,
   * zéro est la **bonne** réponse et non un trou : aucune recommandation ne
   * peut exister.
   *
   * SQL brut : il traverse l'isolation, `tenant_id` est reposé à la main
   * (`HRP-050`, `HRP-099`, `HRP-108`).
   */
  private async montantsParDepartement(
    tx?: ClientTransaction,
  ): Promise<{ recommande: Map<string, number>; approuve: Map<string, number> }> {
    const client = tx ?? this.prisma.db;
    const vide = { recommande: new Map<string, number>(), approuve: new Map<string, number>() };

    const [existence] = await client.$queryRaw<{ presente: boolean }[]>`
      SELECT to_regclass(${`public.${TABLE_RECOMMANDATION_PRIME}`}) IS NOT NULL AS presente
    `;
    if (existence?.presente !== true) return vide;

    const colonnes = COLONNES_RECOMMANDATION_PRIME;
    const lignes = await client.$queryRawUnsafe<
      { departement: string; statut: string; total: bigint }[]
    >(
      `SELECT "${colonnes.departement}" AS departement, "${colonnes.statut}" AS statut,
              coalesce(sum("${colonnes.montant}"), 0) AS total
         FROM public.${TABLE_RECOMMANDATION_PRIME}
        WHERE "${colonnes.entreprise}" = $1::uuid
        GROUP BY "${colonnes.departement}", "${colonnes.statut}"`,
      requireTenantId(),
    );

    const recommande = new Map<string, number>();
    const approuve = new Map<string, number>();
    for (const ligne of lignes) {
      const montant = Number(ligne.total);
      // Les deux listes sont **déclarées** (`HRP-080`, `HRP-088`) : un statut
      // ajouté demain n'engage pas l'enveloppe d'office.
      if (STATUTS_RECOMMANDES.includes(ligne.statut as never)) {
        recommande.set(ligne.departement, (recommande.get(ligne.departement) ?? 0) + montant);
      }
      if (STATUTS_ENGAGEANTS.includes(ligne.statut as never)) {
        approuve.set(ligne.departement, (approuve.get(ligne.departement) ?? 0) + montant);
      }
    }
    return { recommande, approuve };
  }

  /** Le département existe-t-il ? Hors portée répond **404** (`HRP-011`). */
  private async assurerDepartement(departementId: string): Promise<void> {
    const departement = await this.prisma.db.department.findUnique({
      where: { id: departementId },
      select: { id: true },
    });
    if (!departement) throw ApiException.notFound('departement');
  }

  private async devise(): Promise<string> {
    const entreprise = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: requireTenantId() },
      select: { currency: true },
    });
    return entreprise.currency;
  }
}

function cumuler(montants: ReadonlyMap<string, number>, perimetre: readonly string[]): number {
  return perimetre.reduce((somme, departementId) => somme + (montants.get(departementId) ?? 0), 0);
}

function projeter(
  ligne: {
    id: string;
    departmentId: string;
    department: { name: string };
    fiscalYear: number;
    allocatedCents: number;
    consolidation: 'PROPRE' | 'CONSOLIDE';
    version: number;
  },
  devise: string,
): BudgetPrime {
  return {
    id: ligne.id,
    departementId: ligne.departmentId,
    departement: ligne.department.name,
    exercice: ligne.fiscalYear,
    alloueCentimes: ligne.allocatedCents,
    consolidation: ligne.consolidation,
    version: ligne.version,
    devise,
  };
}

function projeterException(ligne: {
  id: string;
  budgetId: string;
  recommendationId: string | null;
  amountCents: number;
  justification: string;
  status: 'DEMANDEE' | 'ACCORDEE' | 'REFUSEE';
  createdAt: Date;
  decidedAt: Date | null;
}): ExceptionBudgetPrime {
  return {
    id: ligne.id,
    budgetId: ligne.budgetId,
    recommandationId: ligne.recommendationId,
    montantCentimes: ligne.amountCents,
    justification: ligne.justification,
    statut: ligne.status,
    demandeeLe: ligne.createdAt.toISOString(),
    trancheeLe: ligne.decidedAt?.toISOString() ?? null,
  };
}

function pourAudit(budget: BudgetPrime) {
  return {
    departementId: budget.departementId,
    exercice: budget.exercice,
    alloueCentimes: budget.alloueCentimes,
    consolidation: budget.consolidation,
    version: budget.version,
  };
}

type ClientTransaction = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];
