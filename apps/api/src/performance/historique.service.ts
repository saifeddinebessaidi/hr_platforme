import { Injectable } from '@nestjs/common';
import {
  aDesCriteresEcartes,
  criteresDepuisLeDetail,
  motifFermeture,
  pourcentageDepuisScore,
  rupturesDeModele,
  PERIODES_HISTORIQUE_MAX,
  type HistoriquePerformance,
  type PeriodeEvaluee,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Historique de performance (HRP-094, `PERF-HIS-001`, `EXI-PER-09`).
 *
 * Cinq décisions portent ce service.
 *
 * **La portée tient l'accès, et `CA-7` n'a pas une ligne à lui.** La lecture
 * part du **dossier évalué** — `Employee` est dans `SCOPED_MODELS`
 * (`HRP-036`) —, si bien que l'extension Prisma pose la condition et qu'un
 * dossier hors périmètre répond **404** sans qu'aucun contrôleur ne filtre
 * (`HRP-017`, `HRP-092`, même technique). Un manager voit ses
 * collaborateurs directs (`CA-4`), un responsable RH son périmètre
 * (`CA-1`), un salarié lui-même. `Evaluation` reste délibérément hors de
 * `SCOPED_MODELS` (`HRP-081`) : les évaluations suivent en relation.
 *
 * **`RG-EVA-08` porte sur l'évalué, pas sur l'écran.** L'employé rencontre
 * la politique de publication **par quelque porte qu'il entre** : sur
 * `/moi/performance/historique` comme sur la route générique appelée avec
 * son propre dossier. Deux projections choisies d'après l'appelant auraient
 * été un second endroit où se tromper (`HRP-070`) ; ici c'est la **relation
 * de la personne à l'évaluation** qui décide, et elle ne dépend pas du
 * chemin.
 *
 * **Le `where` est la traduction en SQL de `motifFermeture`** (`HRP-090`) et
 * non une seconde règle : finalisée, et campagne qui publie. Un test tient
 * les deux face à face, parce qu'une règle vérifiée sur la fonction pure et
 * appliquée par un `where` écrit à côté n'est pas vérifiée (`HRP-073`).
 *
 * **Aucun commentaire ne voyage** (`CA-5`) : `PeriodeEvaluee` n'a aucun
 * champ où en mettre, et la projection ne peut donc pas en rendre même en
 * les recevant (`HRP-072`, `HRP-090`, même technique). Le `select` ne les
 * demande pas non plus — la question est fermée une seconde fois, pour qui
 * lirait les journaux de requêtes.
 *
 * **La consultation de l'historique d'un tiers est consignée**, et
 * seulement quand elle a **réellement livré** quelque chose (`HRP-040`,
 * même règle) : une liste vide n'apprend rien à personne, et la tracer
 * remplirait le journal de lectures sans objet.
 */
@Injectable()
export class HistoriquePerformanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * L'historique d'un dossier.
   *
   * `estLEvalue` n'est pas un drapeau d'affichage : c'est la relation de
   * l'appelant au dossier, et elle est calculée au serveur depuis la
   * session, jamais reçue du client (`HRP-060`, `HRP-068`).
   */
  async pourEmploye(
    employeId: string,
    options: { estLEvalue: boolean },
  ): Promise<HistoriquePerformance> {
    // Sous la portée : un dossier hors périmètre n'est pas lu (`CA-7`).
    const dossier = await this.prisma.db.employee.findFirst({
      where: { id: employeId },
      select: { id: true },
    });
    if (!dossier) throw ApiException.notFound('employee');

    const lignes = await this.prisma.db.evaluation.findMany({
      where: {
        employeeId: employeId,
        // `RG-EVA-08` et `HRP-089` : seul un score arrêté est un historique.
        status: 'FINALIZED',
        scoreHundredths: { not: null },
        // La traduction en SQL de `motifFermeture('FINALISEE', …)`.
        ...(options.estLEvalue ? { campaign: { resultsVisibleToEmployee: true } } : {}),
      },
      select: {
        id: true,
        scoreHundredths: true,
        scoreDetail: true,
        finalizedAt: true,
        campaign: { select: { id: true, name: true, periodStart: true, periodEnd: true } },
        template: { select: { id: true, name: true, version: true, scaleMax: true } },
        // `RG-EVA-09` — l'identité de l'évaluateur est toujours visible.
        evaluator: { select: { firstName: true, lastName: true } },
      },
      // Un parcours se lit dans l'ordre du temps, et c'est la **période
      // évaluée** qui ordonne : une campagne 2026 close en retard viendrait
      // sinon après la campagne 2027 (`HRP-089`, même tri).
      orderBy: { campaign: { periodEnd: 'asc' } },
      take: PERIODES_HISTORIQUE_MAX,
    });

    const periodes: PeriodeEvaluee[] = lignes.map((ligne) => {
      const score = ligne.scoreHundredths as number;
      return {
        evaluationId: ligne.id,
        campagneId: ligne.campaign.id,
        campagne: ligne.campaign.name,
        periodeDebut: jour(ligne.campaign.periodStart),
        periodeFin: jour(ligne.campaign.periodEnd),
        modeleId: ligne.template.id,
        modele: ligne.template.name,
        modeleVersion: ligne.template.version,
        echelleMaximum: ligne.template.scaleMax,
        scoreCentiemes: score,
        // Déduit du score **publié** et non de la somme exacte (`HRP-083`) :
        // c'est ce qui le rend vérifiable à la main.
        pourcentageDixiemes: pourcentageDepuisScore(score, ligne.template.scaleMax),
        evaluateur: ligne.evaluator
          ? `${ligne.evaluator.firstName} ${ligne.evaluator.lastName}`
          : null,
        finaliseeLe: ligne.finalizedAt ? jour(ligne.finalizedAt) : jour(ligne.campaign.periodEnd),
        redistribue: aDesCriteresEcartes(ligne.scoreDetail),
        // Le détail **figé** (`HRP-083`), jamais la grille d'aujourd'hui :
        // il se relit sans jointure des années plus tard, et un critère
        // renommé depuis ne réécrit pas le passé (`HRP-043`).
        criteres: criteresDepuisLeDetail(ligne.scoreDetail),
      };
    });

    if (!options.estLEvalue && periodes.length > 0)
      await this.consigner(employeId, periodes.length);

    return {
      employeId,
      periodes,
      ruptures: rupturesDeModele(periodes),
    };
  }

  /**
   * La lecture de l'historique d'un tiers (`EXI-PER-09`).
   *
   * **`before` nul** : rien n'a été remplacé (`HRP-080`, `HRP-083`). Le
   * nombre de périodes suffit — ce qu'on vient chercher des mois plus tard
   * est « qui a consulté le parcours de cette personne », pas ce qu'il y a
   * lu, que le journal ne doit pas recopier.
   */
  private async consigner(employeId: string, periodes: number): Promise<void> {
    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.EMPLOYE,
      resourceId: employeId,
      action: AUDIT_ACTIONS.CONSULTER,
      before: null,
      after: { historiquePerformance: periodes },
      reason: 'consultation de l’historique de performance d’un tiers',
    });
  }
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

/**
 * Le filet promis par l'en-tête : le `where` ci-dessus **est** la règle de
 * `HRP-090`, pas une seconde.
 *
 * Exporté plutôt qu'écrit dans la suite de tests pour que la règle et sa
 * vérification ne puissent pas diverger : si `motifFermeture` changeait
 * d'avis sur une évaluation finalisée, ce booléen changerait avec lui.
 */
export function evaluationLisibleParLEvalue(campagneVisibleParEmploye: boolean): boolean {
  return motifFermeture('FINALISEE', campagneVisibleParEmploye) === null;
}
