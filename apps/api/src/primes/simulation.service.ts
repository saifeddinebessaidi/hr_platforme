import {
  calculerPrime,
  composerSimulation,
  moisRevolus,
  populationCouvre,
  scorePourCentDuBareme,
  REFUS_SIMULATION_PRIME,
  type DossierSimule,
  type PopulationPrime,
  type SimulationPrime,
  type SimulerPrimeInput,
} from '@hrp/shared';
import { Injectable } from '@nestjs/common';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { ApiException } from '../common/errors/api-exception';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Simulation d'une politique de primes (HRP-118, `CA-1`, `CA-4`, `CA-6`).
 *
 * **Elle n'écrit rien** (`CA-4`), et ce n'est pas une discipline de
 * relecture : ce service n'a aucune méthode d'écriture, aucune transaction
 * et aucun accès au module de recommandation — qui n'existe pas encore
 * (`HRP-120`). Il n'y a donc pas de chemin par lequel une simulation
 * laisserait une ligne derrière elle (`HRP-072`, `HRP-111`, même technique).
 *
 * **La portée est levée** (`HRP-041`, `HRP-057`, `HRP-107`, `HRP-110`) :
 * une politique de primes est une décision d'entreprise, et sous
 * l'attribution d'un responsable de site elle aurait été confirmée sur un
 * échantillon — c'est exactement le piège que `HRP-057` a écarté pour la
 * simulation des règles de congés. Ce qui rend la levée acceptable est
 * qu'il n'en sort **aucune ligne nominative** : des compteurs, des totaux
 * et des moyennes, masqués sous le seuil de ré-identification
 * (`composerSimulation`).
 *
 * **Aucune entrée d'audit** : le ticket borne l'audit à « publication et
 * versionnement », que `HRP-117` consigne déjà, et une trace par essai
 * noierait les vrais gestes sous les tâtonnements d'une saisie
 * (`HRP-082`, `HRP-093`, même arbitrage).
 */
@Injectable()
export class SimulationPrimeService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * `CA-6` — combien de dossiers la population couvre, en direct.
   *
   * **Un compteur, et rien d'autre** : la réponse n'a aucun champ où un
   * dossier entrerait (`HRP-107`, même forme), ce qui est ce qui distingue
   * un compteur d'une sonde. La population en est bien le sélecteur, mais
   * elle ne fait sortir qu'un nombre de personnes — jamais une rémunération,
   * que le seuil de la simulation protège de son côté.
   *
   * **`populationCouvre` décide, et elle seule** (`HRP-117`) : traduire la
   * population en `where` SQL aurait été une seconde définition de
   * l'éligibilité, et c'est celle de l'écran qu'on aurait crue.
   */
  async compterEligibles(population: PopulationPrime): Promise<{ eligibles: number }> {
    const dossiers = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findMany({
          select: {
            departmentId: true,
            gradeId: true,
            siteId: true,
            hireDate: true,
            status: true,
          },
        }),
    );

    const aujourdhui = jourIso(new Date());
    const eligibles = dossiers.filter((dossier) =>
      populationCouvre(population, {
        departementId: dossier.departmentId,
        gradeId: dossier.gradeId,
        siteId: dossier.siteId,
        ancienneteMois: Math.max(0, moisRevolus(jourIso(dossier.hireDate), aujourdhui)),
        statut: dossier.status,
      }),
    ).length;

    return { eligibles };
  }

  /**
   * `CA-1` — le coût de cette politique sur la dernière campagne finalisée.
   *
   * **La campagne est déduite, jamais choisie** : offrir un sélecteur aurait
   * fait du simulateur un instrument de comparaison de campagnes, et surtout
   * permis de chercher celle dont le coût arrange. C'est la campagne dont la
   * période évaluée s'achève le plus récemment **et** qui a produit au moins
   * un score finalisé — une campagne close dont toutes les évaluations sont
   * non réalisées (`HRP-086`) n'a rien à simuler.
   *
   * `CA-7` — sans campagne finalisée, un **refus qui porte son code** et non
   * une phrase française (`HRP-007`, `HRP-097`) : l'écran dit alors que la
   * simulation demande des scores finalisés, là où un coût de zéro aurait
   * laissé croire à une politique gratuite (`HRP-083`, « rien n'est pas
   * zéro »).
   */
  async simuler(entree: SimulerPrimeInput): Promise<SimulationPrime> {
    return runWithoutAuthzScope(async () => {
      const campagne = await this.prisma.db.evaluationCampaign.findFirst({
        where: { evaluations: { some: { status: 'FINALIZED', scoreHundredths: { not: null } } } },
        orderBy: [{ periodEnd: 'desc' }, { createdAt: 'desc' }],
        select: { id: true, name: true, periodStart: true, periodEnd: true },
      });

      if (!campagne) {
        throw ApiException.conflict(REFUS_SIMULATION_PRIME.AUCUNE_CAMPAGNE_FINALISEE, [
          { field: 'campagne', rule: REFUS_SIMULATION_PRIME.AUCUNE_CAMPAGNE_FINALISEE },
        ]);
      }

      const [evaluations, departements, entreprise] = await Promise.all([
        this.prisma.db.evaluation.findMany({
          where: {
            campaignId: campagne.id,
            status: 'FINALIZED',
            scoreHundredths: { not: null },
          },
          select: {
            scoreHundredths: true,
            template: { select: { scaleMax: true } },
            employee: {
              select: {
                departmentId: true,
                gradeId: true,
                siteId: true,
                hireDate: true,
                status: true,
                // Le salaire ne sort **jamais** d'ici : il entre dans le
                // calcul et seuls des agrégats en ressortent (`HRP-039`).
                salary: { select: { amount: true } },
              },
            },
          },
        }),
        this.prisma.db.department.findMany({ select: { id: true, name: true } }),
        this.prisma.db.tenant.findUniqueOrThrow({
          where: { id: requireTenantId() },
          select: { currency: true },
        }),
      ]);

      const aujourdhui = jourIso(new Date());
      const dossiers: DossierSimule[] = [];

      for (const evaluation of evaluations) {
        const dossier = evaluation.employee;
        const couvert = populationCouvre(entree.population, {
          departementId: dossier.departmentId,
          gradeId: dossier.gradeId,
          siteId: dossier.siteId,
          ancienneteMois: Math.max(0, moisRevolus(jourIso(dossier.hireDate), aujourdhui)),
          statut: dossier.status,
        });
        if (!couvert) continue;

        dossiers.push({
          departementId: dossier.departmentId,
          resultat: calculerPrime(
            {
              base: entree.base,
              montantFixe: entree.montantFixe ?? null,
              tauxCible: entree.tauxCible,
              typePlafond: entree.typePlafond,
              plafond: entree.plafond,
              tranches: entree.tranches,
            },
            {
              salaireCentimes: centimes(dossier.salary?.amount ?? null),
              // Le score est repris en **pourcentage** (`HRP-117`) : deux
              // grilles n'ont pas la même échelle, et c'est la seule unité
              // sous laquelle un barème d'entreprise s'applique droit
              // (`HRP-094`, `HRP-113`, même raison).
              scorePourCent:
                evaluation.scoreHundredths === null
                  ? null
                  : scorePourCentDuBareme(evaluation.scoreHundredths, evaluation.template.scaleMax),
            },
          ),
        });
      }

      return composerSimulation(
        {
          id: campagne.id,
          nom: campagne.name,
          periodeDebut: jourIso(campagne.periodStart),
          periodeFin: jourIso(campagne.periodEnd),
          evaluationsFinalisees: evaluations.length,
        },
        entreprise.currency,
        dossiers,
        new Map(departements.map((departement) => [departement.id, departement.name])),
      );
    });
  }
}

/**
 * Un montant décimal ramené à des **centimes entiers** (ADR 0001).
 *
 * Le passage par la chaîne et non par `Number` : `Decimal` rend un objet, et
 * `toFixed(2)` est la seule lecture qui ne dépende pas d'une conversion en
 * flottant sur un montant de plusieurs millions.
 */
function centimes(montant: { toFixed(chiffres: number): string } | null): number | null {
  if (montant === null) return null;
  return Math.round(Number(montant.toFixed(2)) * 100);
}

function jourIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}
