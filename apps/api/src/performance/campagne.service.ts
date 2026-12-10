import { Injectable } from '@nestjs/common';
import {
  CHAMPS_MODIFIABLES_APRES_LANCEMENT,
  REFUS_CAMPAGNE,
  anomaliesBloquantes,
  apercuDepuis,
  creerCampagneSchema,
  criteresEligibiliteSchema,
  dossiersRetenus,
  modifierCampagneSchema,
  type ApercuCampagne,
  type CampagneFiche,
  type CreerCampagneInput,
  type CriteresEligibilite,
  type DossierEligible,
  type EmployeStatut,
  type ModifierCampagneInput,
  type RapportLancement,
  type StatutCampagne,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { EntretienService } from './entretien.service';
import { FinalisationService, type EvaluationChargee } from './finalisation.service';

/**
 * Campagnes d'évaluation (HRP-078, `EXI-PER-02`, `RG-EVA-01`, `TST-017`).
 *
 * Cinq décisions portent ce service.
 *
 * **Le lancement est un instantané.** `manager_id` est lu au moment du
 * lancement et figé sur chaque évaluation. Le relire à chaque consultation
 * aurait confié l'évaluation d'avril au manager de septembre, qui n'a rien
 * vu du travail évalué ; et la réaffectation d'une évaluation non soumise
 * (`RG-EVA-07`, `HRP-088`) ne serait plus une décision mais un effet de
 * bord.
 *
 * **L'idempotence vient de la base** (`CA-3`), pas d'un drapeau : l'index
 * unique `(entreprise, campagne, évalué)` et un `createMany` qui saute les
 * doublons. Relancer n'écrit rien de plus, et une exécution interrompue se
 * rattrape en relançant — même mécanique que les rappels de `HRP-046`.
 *
 * **La prévisualisation et le lancement partagent leur filtre.** Deux
 * filtres écrits séparément auraient divergé sur l'ancienneté, et l'écran
 * aurait annoncé un chiffre que le lancement n'aurait pas tenu. `apercu`
 * n'écrit rien ; `lancer` recalcule et écrit, dans sa transaction.
 *
 * **La lecture sort de la portée d'autorisation.** Une campagne vise
 * l'entreprise entière ; sous la portée d'un responsable porté sur un site,
 * le compte annoncé aurait été celui d'un échantillon, et la campagne
 * lancée sur ce seul site sans que personne l'ait demandé. Ce qui rend la
 * levée acceptable est qu'il n'en sort **aucune ligne nominative** hors des
 * anomalies, que les RH doivent précisément voir (même arbitrage que
 * l'aperçu de `HRP-057`).
 *
 * **Un employé sans manager est écarté explicitement ou pas du tout**
 * (`CA-4`) : le drapeau `ecarterSansManager` est la trace qu'on a vu la
 * liste. L'exclure en silence ferait découvrir après coup qu'une partie de
 * l'entreprise n'a pas été évaluée.
 */
@Injectable()
export class CampagneService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly finalisation: FinalisationService,
    private readonly entretiens: EntretienService,
  ) {}

  // -------------------------------------------------------------------------
  // Lecture
  // -------------------------------------------------------------------------

  async lister(): Promise<CampagneFiche[]> {
    const lignes = await this.prisma.db.evaluationCampaign.findMany({
      include: { template: { select: { name: true } }, _count: { select: { evaluations: true } } },
      orderBy: [{ createdAt: 'desc' }],
    });
    // `HRP-091`, `CA-6` — **une** requête pour toute la liste : un compte
    // par campagne aurait été un N+1 sur un écran qui en affiche vingt.
    const entretiens = await this.entretiensParCampagne(lignes.map((ligne) => ligne.id));
    return lignes.map((ligne) => fiche(ligne, entretiens.get(ligne.id) ?? 0));
  }

  async lire(id: string): Promise<CampagneFiche> {
    const ligne = await this.exiger(id);
    return fiche(ligne, await this.entretiens.compterPourCampagne(id));
  }

  // -------------------------------------------------------------------------
  // Écriture
  // -------------------------------------------------------------------------

  /** Une campagne naît **en brouillon** : la lancer est un geste tracé. */
  async creer(saisie: CreerCampagneInput): Promise<CampagneFiche> {
    const input = this.valider(creerCampagneSchema, saisie);
    await this.exigerModelePublie(input.modeleId);

    return this.prisma.db.$transaction(async (tx) => {
      const campagne = await tx.evaluationCampaign.create({
        data: {
          tenantId: requireTenantId(),
          name: input.nom,
          description: input.description ?? null,
          templateId: input.modeleId,
          periodStart: versDate(input.periodeDebut),
          periodEnd: versDate(input.periodeFin),
          opensOn: versDate(input.ouvertureLe),
          closesOn: versDate(input.clotureLe),
          eligibility: input.criteres as object,
          autoFinalizeOnClose: input.finalisationAutomatique,
          resultsVisibleToEmployee: input.visibleParEmploye,
          reminderThresholds: input.seuilsRappel,
        },
        include: {
          template: { select: { name: true } },
          _count: { select: { evaluations: true } },
        },
      });

      const resultat = fiche(campagne);
      await this.consigner(tx, AUDIT_ACTIONS.CREER, resultat.id, null, resultat);
      return resultat;
    });
  }

  /**
   * Modifie une campagne (`CA-8`).
   *
   * En brouillon, tout ; lancée, **seules les échéances**. Les évaluations
   * existent, et déplacer la grille ou le périmètre sous elles rendrait
   * illisible ce que chacun a rempli. Un déclencheur le répète en base.
   */
  async modifier(id: string, saisie: ModifierCampagneInput): Promise<CampagneFiche> {
    const input = this.valider(modifierCampagneSchema, saisie);
    const avant = await this.exiger(id);

    if (avant.status === 'CLOSED') {
      throw ApiException.conflict(`campaign ${id} is closed`, [
        { field: 'statut', rule: REFUS_CAMPAGNE.CAMPAGNE_CLOTUREE },
      ]);
    }

    if (avant.status !== 'DRAFT') {
      const horsEcheances = Object.keys(input).filter(
        (champ) => !CHAMPS_MODIFIABLES_APRES_LANCEMENT.includes(champ),
      );
      if (horsEcheances.length > 0) {
        // **409 et non 422** : la saisie est bien formée, c'est l'état de la
        // campagne qui s'y oppose (`HRP-061`, même arbitrage).
        throw ApiException.conflict(`campaign ${id} is launched`, [
          {
            field: horsEcheances[0] ?? 'criteres',
            rule: REFUS_CAMPAGNE.CAMPAGNE_LANCEE,
            params: { champs: horsEcheances.join(', ') },
          },
        ]);
      }
    }

    if (input.modeleId !== undefined) await this.exigerModelePublie(input.modeleId);

    return this.prisma.db.$transaction(async (tx) => {
      const apres = await tx.evaluationCampaign.update({
        where: { id },
        data: {
          ...(input.nom !== undefined ? { name: input.nom } : {}),
          ...(input.description !== undefined ? { description: input.description ?? null } : {}),
          ...(input.modeleId !== undefined ? { templateId: input.modeleId } : {}),
          ...(input.periodeDebut !== undefined
            ? { periodStart: versDate(input.periodeDebut) }
            : {}),
          ...(input.periodeFin !== undefined ? { periodEnd: versDate(input.periodeFin) } : {}),
          ...(input.ouvertureLe !== undefined ? { opensOn: versDate(input.ouvertureLe) } : {}),
          ...(input.clotureLe !== undefined ? { closesOn: versDate(input.clotureLe) } : {}),
          ...(input.criteres !== undefined ? { eligibility: input.criteres as object } : {}),
          ...(input.finalisationAutomatique !== undefined
            ? { autoFinalizeOnClose: input.finalisationAutomatique }
            : {}),
          ...(input.visibleParEmploye !== undefined
            ? { resultsVisibleToEmployee: input.visibleParEmploye }
            : {}),
          ...(input.seuilsRappel !== undefined ? { reminderThresholds: input.seuilsRappel } : {}),
        },
        include: {
          template: { select: { name: true } },
          _count: { select: { evaluations: true } },
        },
      });

      const resultat = fiche(apres);
      await this.consigner(tx, AUDIT_ACTIONS.MODIFIER, id, fiche(avant), resultat);
      return resultat;
    });
  }

  // -------------------------------------------------------------------------
  // Prévisualisation — CA-4, CA-5
  // -------------------------------------------------------------------------

  /**
   * Ce que le lancement ferait, **sans rien écrire** (`CA-5`).
   *
   * Les critères peuvent venir de la campagne ou être proposés : l'écran
   * doit pouvoir montrer l'effet d'un filtre avant de l'enregistrer, faute
   * de quoi les RH enregistreraient pour voir.
   */
  async apercu(id: string, criteres?: CriteresEligibilite): Promise<ApercuCampagne> {
    const campagne = await this.exiger(id);
    const retenus = criteres ?? lireLesCriteres(campagne.eligibility);

    return (await this.calculerApercu(retenus)).apercu;
  }

  // -------------------------------------------------------------------------
  // Lancement — CA-1, CA-2, CA-3, CA-7
  // -------------------------------------------------------------------------

  /**
   * Lance la campagne : une évaluation par couple (évalué, manager direct).
   *
   * **Transactionnel et idempotent** (`CA-3`, `CA-7`) : un seul `createMany`
   * qui saute les doublons, dans la transaction qui marque la campagne
   * lancée. Mille évaluations tiennent en une requête ; les créer une par
   * une aurait fait mille allers-retours, et `CA-7` n'aurait pas tenu.
   *
   * Relancer une campagne déjà lancée **ne refuse pas** : elle rattrape ce
   * qui manquerait. C'est l'index unique qui garantit l'absence de doublon,
   * jamais un contrôle d'état — un lancement interrompu à mi-chemin doit
   * pouvoir se reprendre.
   */
  async lancer(id: string, ecarterSansManager: boolean): Promise<RapportLancement> {
    const campagne = await this.exiger(id);
    if (campagne.status === 'CLOSED') {
      throw ApiException.conflict(`campaign ${id} is closed`, [
        { field: 'statut', rule: REFUS_CAMPAGNE.CAMPAGNE_CLOTUREE },
      ]);
    }

    const criteres = lireLesCriteres(campagne.eligibility);
    const { retenus, apercu } = await this.calculerApercu(criteres);

    if (apercu.evaluations === 0) {
      throw ApiException.conflict(`campaign ${id} has no eligible employee`, [
        { field: 'criteres', rule: REFUS_CAMPAGNE.AUCUN_ELIGIBLE },
      ]);
    }

    // `CA-4` — « exclus ou traités explicitement » : une exclusion
    // silencieuse n'est ni l'un ni l'autre.
    //
    // **Seules les anomalies bloquantes** arrêtent le lancement (`HRP-079`) :
    // une charge élevée et un préavis se signalent, ils ne s'opposent pas.
    // Les faire toutes bloquer aurait fait cocher la confirmation sans la
    // lire, puisqu'elle se serait présentée à chaque campagne.
    const bloquantes = anomaliesBloquantes(apercu.anomalies);
    if (bloquantes.length > 0 && !ecarterSansManager) {
      throw ApiException.conflict(`campaign ${id} has eligible employees without a manager`, [
        {
          field: 'ecarterSansManager',
          rule: REFUS_CAMPAGNE.SANS_MANAGER,
          params: {
            nombre: bloquantes.length,
            employes: bloquantes.map((anomalie) => anomalie.nom).join(', '),
          },
        },
      ]);
    }

    const aCreer = retenus.filter(
      (dossier) => dossier.managerId !== null && dossier.managerId !== dossier.id,
    );

    await this.prisma.db.$transaction(async (tx) => {
      await tx.evaluation.createMany({
        data: aCreer.map((dossier) => ({
          tenantId: requireTenantId(),
          campaignId: id,
          employeeId: dossier.id,
          // `RG-EVA-01` — le manager direct **au lancement**, figé ici.
          evaluatorId: dossier.managerId as string,
          templateId: campagne.templateId,
        })),
        skipDuplicates: true,
      });

      if (campagne.status === 'DRAFT') {
        // `HRP-135`, `CA-8` — l'étape N+2 est **un instantané** pris au
        // lancement (`HRP-078`) : la changer en cours de campagne ne fait pas
        // attendre une validation à des copies rendues sans elle.
        const entreprise = await tx.tenant.findUniqueOrThrow({
          where: { id: requireTenantId() },
          select: { evaluationSecondLevelReview: true },
        });
        await tx.evaluationCampaign.update({
          where: { id },
          data: {
            status: 'LAUNCHED',
            launchedAt: new Date(),
            secondLevelReview: entreprise.evaluationSecondLevelReview,
          },
        });
      }

      await this.consigner(
        tx,
        AUDIT_ACTIONS.LANCER,
        id,
        { statut: campagne.status } as unknown as CampagneFiche,
        {
          statut: 'LANCEE',
          evaluations: apercu.evaluations,
          evaluateurs: apercu.evaluateurs,
          ecartes: bloquantes.length,
        } as unknown as CampagneFiche,
      );
    });

    return {
      evaluations: apercu.evaluations,
      evaluateurs: apercu.evaluateurs,
      // Ce qui a été **laissé de côté**, et non tout ce qui a été signalé :
      // un manager surchargé a bien reçu ses évaluations.
      ecartes: bloquantes,
    };
  }

  /**
   * Clôture : les saisies s'arrêtent, rien n'est supprimé.
   *
   * **La clôture range aussi les évaluations** (`HRP-086`, `CA-5`, `CA-6`) :
   * les soumises se finalisent si la campagne le prévoit, celles que
   * personne n'a rendues sont marquées non réalisées — dans **la même
   * transaction**, parce qu'une campagne close laissant ses évaluations en
   * l'état décrirait un fait qui n'a pas eu lieu (`HRP-026`).
   *
   * Les notifications partent **après** : une panne du service de
   * messagerie ne doit pas faire perdre la clôture (`HRP-060`, même
   * arbitrage).
   */
  async cloturer(id: string): Promise<CampagneFiche> {
    const avant = await this.exiger(id);
    if (avant.status !== 'LAUNCHED') {
      throw ApiException.conflict(`campaign ${id} is not launched`, [
        {
          field: 'statut',
          rule:
            avant.status === 'CLOSED'
              ? REFUS_CAMPAGNE.CAMPAGNE_CLOTUREE
              : REFUS_CAMPAGNE.CAMPAGNE_LANCEE,
        },
      ]);
    }

    const { resultat, aNotifier } = await this.prisma.db.$transaction(async (tx) => {
      const { rapport, aNotifier: evaluations } = await this.finalisation.cloturerDans(tx, id, {
        finalisationAutomatique: avant.autoFinalizeOnClose,
      });

      const apres = await tx.evaluationCampaign.update({
        where: { id },
        data: { status: 'CLOSED', closedAt: new Date() },
        include: {
          template: { select: { name: true } },
          _count: { select: { evaluations: true } },
        },
      });

      await this.consigner(
        tx,
        AUDIT_ACTIONS.CLOTURER,
        id,
        { statut: 'LANCEE' } as unknown as CampagneFiche,
        // Le compte des évaluations arrêtées est **dans la trace de la
        // clôture** : « combien restaient à faire ce jour-là ? » se demande
        // des mois plus tard, et le recompter alors donnerait le chiffre
        // d'aujourd'hui.
        { statut: 'CLOTUREE', ...rapport } as unknown as CampagneFiche,
      );
      return { resultat: fiche(apres), aNotifier: evaluations };
    });

    // `CA-4` — hors transaction, et seulement si la politique l'autorise.
    await this.finalisation.notifierCloture(aNotifier as readonly EvaluationChargee[]);
    return resultat;
  }

  /**
   * Supprime une campagne **en brouillon** (`CA-7`).
   *
   * Seul le brouillon s'efface, et c'est tout l'intérêt de l'état : il
   * n'engage rien, personne n'a été notifié, aucune évaluation n'existe. Une
   * campagne lancée ne se supprime pas — des managers ont vu leur file,
   * certains ont peut-être déjà saisi, et effacer rendrait ce travail
   * introuvable ; elle se **clôture**, ce que le refus dit explicitement
   * plutôt que de laisser chercher.
   *
   * Même doctrine que les entités de référence (`HRP-033`), mais pour une
   * raison inverse : là une ligne citée reste citable, ici une ligne qui
   * n'est citée par rien n'a pas besoin d'être archivée.
   */
  async supprimer(id: string): Promise<void> {
    const avant = await this.exiger(id);

    if (avant.status !== 'DRAFT') {
      throw ApiException.conflict(`campaign ${id} is not a draft`, [
        {
          field: 'statut',
          rule: REFUS_CAMPAGNE.NON_SUPPRIMABLE,
          params: { statut: STATUT_DEPUIS_BASE[avant.status] ?? avant.status },
        },
      ]);
    }

    await this.prisma.db.$transaction(async (tx) => {
      await tx.evaluationCampaign.delete({ where: { id } });
      await this.consigner(tx, AUDIT_ACTIONS.SUPPRIMER, id, fiche(avant), null);
    });
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Les dossiers du périmètre, en **une requête**.
   *
   * Le filtre par département et par site se pose en base — ce sont des
   * colonnes, et un `IN` de mille identifiants côté application aurait porté
   * sur la mauvaise moitié du problème. Le statut et l'ancienneté sont
   * repassés par la fonction pure : ce sont des **règles**, et une règle
   * vérifiée au seul `where` n'est vérifiée que tant que personne n'écrit un
   * second `where`.
   *
   * **Hors portée d'autorisation** : une campagne vise l'entreprise entière,
   * et la portée d'un responsable l'aurait silencieusement réduite à son
   * site.
   */
  /**
   * Combien d'entretiens par campagne (`HRP-091`, `CA-6`).
   *
   * Compte les **évaluations qui en portent un**, et non les lignes
   * d'entretien : c'est le même nombre — un entretien par évaluation — mais
   * c'est la question qu'on pose, et le dénominateur est de la même nature.
   */
  private async entretiensParCampagne(ids: readonly string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();

    const lignes = await this.prisma.db.evaluation.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: [...ids] }, meeting: { isNot: null } },
      _count: { _all: true },
    });

    return new Map(lignes.map((ligne) => [ligne.campaignId, ligne._count._all]));
  }

  private async dossiers(criteres: CriteresEligibilite): Promise<DossierEligible[]> {
    return runWithoutAuthzScope(async () => {
      const lignes = await this.prisma.db.employee.findMany({
        where: {
          // `CA-6` — posé en base **aussi** : aucune configuration ne ramène
          // un parti ni un pré-intégration dans une campagne.
          status: { in: ['ACTIVE', 'NOTICE'] },
          ...(criteres.departementIds.length > 0
            ? { departmentId: { in: [...criteres.departementIds] } }
            : {}),
          ...(criteres.siteIds.length > 0 ? { siteId: { in: [...criteres.siteIds] } } : {}),
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          status: true,
          managerId: true,
          hireDate: true,
          departmentId: true,
          department: { select: { name: true } },
        },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      });

      return lignes.map((ligne) => ({
        id: ligne.id,
        nom: `${ligne.firstName} ${ligne.lastName}`,
        statut: ligne.status as EmployeStatut,
        managerId: ligne.managerId,
        dateEmbauche: ligne.hireDate.toISOString().slice(0, 10),
        departementId: ligne.departmentId,
        departement: ligne.department?.name ?? null,
      }));
    });
  }

  /**
   * Prévisualisation et lancement partagent **ce calcul-ci** (`CA-1`, `CA-6`).
   *
   * Le chiffre annoncé par l'écran avant de cliquer et celui que le
   * lancement écrit viennent de la même ligne de code : deux chemins auraient
   * fini par diverger sur un détail de filtre, et c'est précisément le
   * contraire de ce qu'un écran de prévisualisation est là pour obtenir.
   */
  private async calculerApercu(
    criteres: CriteresEligibilite,
  ): Promise<{ retenus: DossierEligible[]; apercu: ApercuCampagne }> {
    const retenus = dossiersRetenus(await this.dossiers(criteres), criteres, jourCourant());
    return { retenus, apercu: apercuDepuis(retenus, await this.nomsDesEvaluateurs(retenus)) };
  }

  /**
   * Les noms des évaluateurs sollicités.
   *
   * Une requête de plus, et il la faut : un manager peut être **hors du
   * périmètre évalué** — une campagne sur un seul département est confiée à
   * des managers d'ailleurs —, si bien que son nom n'est pas dans le lot.
   * Sans lui, l'anomalie de charge dirait « 18 évaluations » sans dire pour
   * qui, ce qui n'est pas un signalement.
   */
  private async nomsDesEvaluateurs(
    retenus: readonly DossierEligible[],
  ): Promise<ReadonlyMap<string, string>> {
    const ids = [
      ...new Set(
        retenus
          .map((dossier) => dossier.managerId)
          .filter((id): id is string => id !== null && id !== ''),
      ),
    ];
    if (ids.length === 0) return new Map();

    // L'`await` est **à l'intérieur** : une promesse Prisma ne s'exécute
    // qu'à sa résolution, et la rendre sans l'attendre repasserait par la
    // portée qu'on croyait avoir quittée — l'anomalie `CHARGE_ELEVEE` aurait
    // alors porté un nom vide pour tout évaluateur hors du périmètre, qui
    // est précisément le cas qu'on vient chercher (`HRP-092`).
    const lignes = await runWithoutAuthzScope(async () => {
      const trouves = await this.prisma.db.employee.findMany({
        where: { id: { in: ids } },
        select: { id: true, firstName: true, lastName: true },
      });
      return trouves;
    });
    return new Map(lignes.map((ligne) => [ligne.id, `${ligne.firstName} ${ligne.lastName}`]));
  }

  private async exigerModelePublie(modeleId: string): Promise<void> {
    const modele = await this.prisma.db.evaluationTemplate.findFirst({
      where: { id: modeleId },
      select: { status: true },
    });
    if (!modele) throw ApiException.notFound('evaluation template');

    // Une campagne sur un brouillon figerait une grille que personne n'a
    // relue — et la publication est précisément le moment où `RG-EVA-03` est
    // vérifiée (`HRP-076`).
    if (modele.status !== 'PUBLISHED') {
      throw ApiException.conflict(`evaluation template ${modeleId} is not published`, [
        { field: 'modeleId', rule: REFUS_CAMPAGNE.MODELE_NON_PUBLIE },
      ]);
    }
  }

  private async exiger(id: string): Promise<LigneCampagne> {
    const ligne = await this.prisma.db.evaluationCampaign.findFirst({
      where: { id },
      include: { template: { select: { name: true } }, _count: { select: { evaluations: true } } },
    });
    if (!ligne) throw ApiException.notFound('evaluation campaign');
    return ligne;
  }

  private valider<T>(
    schema: { safeParse(valeur: unknown): { success: boolean; data?: T; error?: unknown } },
    saisie: unknown,
  ): T {
    const resultat = schema.safeParse(saisie);
    if (!resultat.success || resultat.data === undefined) {
      throw ApiException.validation(detailsDe(resultat.error));
    }
    return resultat.data;
  }

  private async consigner(
    tx: Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0],
    action: string,
    resourceId: string,
    before: CampagneFiche | null,
    after: CampagneFiche | null,
  ): Promise<void> {
    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.CAMPAGNE_EVALUATION,
        resourceId,
        action,
        before: (before as unknown as Valeurs | null) ?? null,
        after: (after as unknown as Valeurs | null) ?? null,
      },
      tx as never,
    );
  }
}

// ---------------------------------------------------------------------------
// Contrat de sortie
// ---------------------------------------------------------------------------

interface LigneCampagne {
  id: string;
  name: string;
  description: string | null;
  status: string;
  templateId: string;
  template: { name: string };
  periodStart: Date;
  periodEnd: Date;
  opensOn: Date;
  closesOn: Date;
  eligibility: unknown;
  autoFinalizeOnClose: boolean;
  resultsVisibleToEmployee: boolean;
  reminderThresholds: number[];
  launchedAt: Date | null;
  createdAt: Date;
  _count: { evaluations: number };
}

/** Statuts : français au contrat, anglais en base (`HRP-075`, même règle). */
const STATUT_DEPUIS_BASE: Readonly<Record<string, StatutCampagne>> = {
  DRAFT: 'BROUILLON',
  LAUNCHED: 'LANCEE',
  CLOSED: 'CLOTUREE',
};

function fiche(ligne: LigneCampagne, entretiens = 0): CampagneFiche {
  return {
    id: ligne.id,
    nom: ligne.name,
    description: ligne.description,
    statut: STATUT_DEPUIS_BASE[ligne.status] ?? 'BROUILLON',
    modeleId: ligne.templateId,
    modeleNom: ligne.template.name,
    periodeDebut: jour(ligne.periodStart),
    periodeFin: jour(ligne.periodEnd),
    ouvertureLe: jour(ligne.opensOn),
    clotureLe: jour(ligne.closesOn),
    criteres: lireLesCriteres(ligne.eligibility),
    finalisationAutomatique: ligne.autoFinalizeOnClose,
    visibleParEmploye: ligne.resultsVisibleToEmployee,
    seuilsRappel: [...ligne.reminderThresholds],
    lanceeLe: ligne.launchedAt ? ligne.launchedAt.toISOString() : null,
    evaluations: ligne._count.evaluations,
    entretiens,
    creeLe: ligne.createdAt.toISOString(),
  };
}

/**
 * Relit les critères stockés, **en repassant par le schéma**.
 *
 * Une colonne JSON n'a pas de forme garantie : une campagne créée avant
 * l'ajout d'un critère en porterait un de moins, et le lancement aurait lu
 * `undefined` là où il attend une liste. Le schéma repose les défauts.
 */
function lireLesCriteres(valeur: unknown): CriteresEligibilite {
  const resultat = criteresEligibiliteSchema.safeParse(valeur ?? {});
  return resultat.success ? resultat.data : criteresEligibiliteSchema.parse({});
}

function versDate(valeur: string): Date {
  return new Date(`${valeur}T00:00:00.000Z`);
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

function jourCourant(): string {
  return new Date().toISOString().slice(0, 10);
}

function detailsDe(erreur: unknown): { field: string; rule: string }[] {
  const issues = (erreur as { issues?: { path?: unknown[]; message?: string }[] } | undefined)
    ?.issues;
  return (issues ?? []).map((issue) => ({
    field: (issue.path ?? []).join('.') || 'corps',
    rule: issue.message ?? 'invalide',
  }));
}
