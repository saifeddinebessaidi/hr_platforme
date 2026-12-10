import { Injectable } from '@nestjs/common';
import {
  COLONNES_RECOMMANDATION_PRIME,
  NOTIFICATION_TYPES,
  REFUS_EVALUATION,
  TABLE_RECOMMANDATION_PRIME,
  composerCycles,
  defaitsParReouverture,
  evaluationVisibleParEvalue,
  gestePasEnArriere,
  statutApresReouverture,
  verdictReouverture,
  type EvenementCycle,
  type GestePasEnArriere,
  type HistoriqueEvaluation,
  type ImpactReouverture,
  type StatutEvaluation,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import type { EvaluationStatus } from '../generated/prisma/enums';
import { DbNull } from '../generated/prisma/internal/prismaNamespace';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { NotificationService } from '../notifications/notification.service';
import { compterCitations, type TableCitante } from '../organisation/citations';
import { PrismaService } from '../prisma/prisma.service';
import { STATUT_BASE, STATUT_EVALUATION } from './statuts';

/**
 * Réouverture d'une évaluation arrêtée (HRP-087, `RG-EVA-06`, `CA-EVA-04`,
 * `TST-016`).
 *
 * Cinq décisions portent ce service.
 *
 * **C'est le seul geste qui défait une décision notifiée**, et `RG-EVA-06`
 * en fait la seule exception au verrou de `HRP-086`. Tout ici en découle :
 * le motif obligatoire, l'avertissement préalable, la trace par cycle.
 *
 * **La destination ne se choisit pas, elle se lit** (`REOUVERTURES`,
 * fonction pure). Le corps de la requête ne porte aucun statut d'arrivée, et
 * le schéma `.strict()` le refuse plutôt que de l'ignorer : un appelant qui
 * enverrait `statut: 'BROUILLON'` croirait que cela sert, et un jour cela
 * aurait servi.
 *
 * **L'avertissement est exigé au serveur** (`CA-7`). Un impact affiché à
 * l'écran et confirmé à l'écran disparaît au premier appel direct à l'API —
 * exactement le chemin qu'on emprunte quand on est pressé, c'est-à-dire
 * quand on rouvre. La confirmation n'est demandée que **s'il y a un impact** :
 * une case cochée à chaque réouverture serait une case qu'on ne lit plus
 * (`HRP-079`, même arbitrage sur les anomalies bloquantes).
 *
 * **L'état d'avant part en entier au journal** (`CA-4`). Le `before` porte le
 * statut, le score figé et le **détail du calcul** que `HRP-083` a composé
 * avec les libellés et les pondérations recopiés : une contestation relit
 * cette seule ligne, sans jointure et sans la grille sous les yeux. C'est
 * aussi ce qui permet de reconstituer « le score avant », que `CA-4` réclame,
 * même après une seconde correction.
 *
 * **L'historique est dérivé, jamais stocké** (`CA-5`, `HRP-038`, `HRP-043`,
 * même règle). Le journal d'audit est en ajout seul et porte déjà les deux
 * faits ; une table « cycles » aurait été un second registre à tenir, et
 * c'est le journal qu'une contestation vient relire. Le tri est celui du
 * journal, pas un second tri à côté.
 */
@Injectable()
export class ReouvertureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  // -------------------------------------------------------------------------
  // L'aperçu — CA-5, CA-7
  // -------------------------------------------------------------------------

  /**
   * Ce qu'une réouverture va défaire, et ce qui a déjà eu lieu (`CA-5`,
   * `CA-7`).
   *
   * **Un appel, pas deux** (`HRP-069`, `HRP-081`) : l'impact et l'historique
   * se lisent ensemble parce qu'ils se décident ensemble — on relit les
   * corrections passées avant d'en décider une de plus. Deux endpoints
   * auraient permis d'afficher le bouton sans l'avertissement.
   *
   * Déclaré en **lecture** : il n'écrit rien, pas même une trace de
   * consultation (`HRP-078`, même règle sur l'aperçu de campagne).
   */
  async apercu(id: string): Promise<ApercuReouverture> {
    const evaluation = await this.charger(id);
    const statut = statutDe(evaluation.status);
    const recommandations = await this.compterRecommandations(id);

    return {
      ...(await this.historiqueDe(id, statut)),
      impact: {
        statut,
        statutApres: statutApresReouverture(statut),
        scoreCentiemes: evaluation.scoreHundredths,
        // `CA-3` — la visibilité est une **forme** : l'évalué cesse de voir
        // son évaluation parce qu'elle n'est plus finalisée, et non parce
        // qu'un drapeau a été remis à faux.
        visibiliteRetiree: evaluationVisibleParEvalue(statut, {
          visibleParEmploye: evaluation.campaign.resultsVisibleToEmployee,
        }),
        recommandationsPrime: recommandations,
        confirmationRequise: recommandations > 0,
      },
    };
  }

  // -------------------------------------------------------------------------
  // Le geste — CA-1, CA-2, CA-3, CA-7
  // -------------------------------------------------------------------------

  /**
   * Rouvre l'évaluation (`CA-1`, `CA-2`, `CA-3`, `CA-7`).
   *
   * **La concurrence se tranche par le statut de départ** (`HRP-062`,
   * `HRP-086`, même technique) : `updateMany` conditionné, atomique en base.
   * Deux responsables qui rouvrent au même instant ne peuvent pas passer
   * tous les deux, et le second lit « c'est déjà fait » plutôt que de
   * ramener l'évaluation deux crans en arrière.
   *
   * **L'écriture et la trace tiennent dans une seule transaction**
   * (`HRP-026`) : une réouverture sans motif consigné serait exactement ce
   * que `RG-EVA-06` interdit.
   */
  async rouvrir(id: string, motif: string, confirmeImpact: boolean): Promise<EvaluationRouverte> {
    const evaluation = await this.charger(id);
    const statut = statutDe(evaluation.status);
    const arrivee = statutApresReouverture(statut);
    const geste = gestePasEnArriere(statut);

    if (verdictReouverture(statut) !== 'REOUVRABLE' || arrivee === null) {
      // `CA-3` — symétrique du refus de `HRP-086` : là le geste avait déjà eu
      // lieu, ici il n'a jamais eu lieu.
      throw ApiException.conflict(`evaluation ${id} has nothing to reopen`, [
        { field: 'statut', rule: REFUS_EVALUATION.REOUVERTURE_SANS_OBJET, params: { statut } },
      ]);
    }

    const recommandations = await this.compterRecommandations(id);
    if (recommandations > 0 && !confirmeImpact) {
      // `CA-7` — l'avertissement avant la confirmation, posé au serveur.
      throw ApiException.conflict(
        `evaluation ${id} backs ${recommandations} bonus recommendation(s)`,
        [
          {
            field: 'confirmeImpact',
            rule: REFUS_EVALUATION.IMPACT_NON_CONFIRME,
            params: { recommandations },
          },
        ],
      );
    }

    const defaits = defaitsParReouverture(statut);
    const rouverteLe = new Date();

    await this.prisma.db.$transaction(async (tx) => {
      const ecrites = await tx.evaluation.updateMany({
        where: { id, status: evaluation.status as EvaluationStatus },
        data: {
          status: STATUT_BASE[arrivee],
          // Une réouverture défait exactement ce que le geste annulé avait
          // écrit. L'horodatage de finalisation, en particulier, n'est pas
          // une décoration : une contrainte `CHECK` tient en base l'équivalence
          // « finalisée ⇔ datée » (`HRP-086`), et le laisser ferait échouer
          // l'écriture — ce qui est précisément ce qu'on veut d'une règle.
          ...(defaits.finalisation ? { finalizedAt: null } : {}),
          ...(defaits.soumission
            ? {
                submittedAt: null,
                scoreHundredths: null,
                // `DbNull` et non `null` : une colonne JSON ne s'efface pas
                // comme une autre, et `JsonNull` aurait **écrit** un null.
                scoreDetail: DbNull,
                scoreComputedAt: null,
                // `HRP-135` — la validation N+2 portait sur **cette** copie :
                // renvoyée, elle sera redésignée à la prochaine soumission
                // (le `CHECK` exige que source et valideur partent ensemble).
                reviewSource: null,
                reviewerId: null,
                reviewedAt: null,
                reviewedByUserId: null,
              }
            : {}),
          // La version bouge : un onglet resté ouvert sur l'évaluation
          // d'avant ne doit pas écrire par-dessus (`HRP-082`, `CA-8`).
          version: { increment: 1 },
        },
      });

      if (ecrites.count === 0) {
        throw ApiException.conflict(`evaluation ${id} has already been reopened`, [
          { field: 'statut', rule: REFUS_EVALUATION.REOUVERTURE_SANS_OBJET, params: { statut } },
        ]);
      }

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.EVALUATION,
          resourceId: id,
          // `HRP-089`, `CA-3` — **le verbe se lit sur le statut de départ** :
          // rendre sa copie à un manager n'est pas défaire une finalisation
          // déjà notifiée à l'évalué, et les relire sous un même mot des
          // années plus tard confondrait les deux. L'écriture, elle, reste
          // unique — un second chemin aurait fini par ne plus verrouiller
          // dans le même ordre (`HRP-062`, `HRP-086`).
          action: geste === 'RENVOYER' ? AUDIT_ACTIONS.RENVOYER : AUDIT_ACTIONS.ROUVRIR,
          // `CA-4` — l'état d'avant **en entier** : le détail recopie déjà
          // les libellés et les pondérations (`HRP-083`), si bien que la
          // ligne se relit seule des années plus tard.
          before: {
            statut,
            scoreCentiemes: evaluation.scoreHundredths,
            detail: evaluation.scoreDetail,
            finaliseeLe: evaluation.finalizedAt ? evaluation.finalizedAt.toISOString() : null,
          } as unknown as Valeurs,
          after: {
            statut: arrivee,
            campagneId: evaluation.campaignId,
            rouverteLe: rouverteLe.toISOString(),
            recommandationsPrime: recommandations,
          } as unknown as Valeurs,
          // `CA-2` — le motif vit dans le champ prévu pour lui (`HRP-021`,
          // `HRP-062`), et non dans un coin de `after` : c'est lui qu'on
          // filtre et qu'on relit.
          reason: motif.trim(),
        },
        tx as never,
      );
    });

    // `CA-3` — **hors de la transaction** (`HRP-060`, `HRP-086`) : une panne
    // du service de messagerie ne doit pas faire perdre le renvoi. Seul le
    // renvoi notifie : une réouverture s'adresse aux RH entre elles, et le
    // manager n'a rien à reprendre tant qu'elle n'est pas redescendue d'un
    // cran de plus.
    if (geste === 'RENVOYER') await this.notifierRenvoi(evaluation);

    return {
      id,
      statut: arrivee,
      geste: geste as GestePasEnArriere,
      rouverteLe: rouverteLe.toISOString(),
      scoreCentiemesAvant: evaluation.scoreHundredths,
      recommandationsPrime: recommandations,
    };
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Les cycles, composés depuis le journal (`CA-4`, `CA-5`).
   *
   * Le journal trie, la fonction pure compose. Les actions lues sont
   * **nommées** : « tout sauf les enregistrements » aurait fait entrer dans
   * les cycles le premier verbe ajouté demain (`HRP-080`, même règle).
   *
   * `RENVOYER` (`HRP-089`) y figure au même titre que `ROUVRIR` : c'est la
   * même écriture sous un autre nom, et l'omettre aurait fait disparaître du
   * cycle le renvoi au manager — c'est-à-dire la moitié de ce qu'une
   * contestation vient relire. Ce qui les distingue se lit sur `statutApres`,
   * `BROUILLON` d'un côté et `SOUMISE` de l'autre.
   */
  private async historiqueDe(id: string, statut: StatutEvaluation): Promise<HistoriqueEvaluation> {
    const lignes = await this.prisma.db.journalAudit.findMany({
      where: {
        resourceType: AUDIT_RESOURCES.EVALUATION,
        resourceId: id,
        action: {
          in: [AUDIT_ACTIONS.FINALISER, AUDIT_ACTIONS.ROUVRIR, AUDIT_ACTIONS.RENVOYER],
        },
      },
      orderBy: { occurredAt: 'asc' },
      select: {
        occurredAt: true,
        action: true,
        actorUserId: true,
        before: true,
        after: true,
        reason: true,
      },
    });

    return { id, statut, cycles: composerCycles(lignes.map(evenement)) };
  }

  /**
   * `CA-7` — combien de recommandations de prime s'appuient sur ce score.
   *
   * Le comptage **décrit une table qui n'existe pas encore** (`HRP-075`,
   * `HRP-033` : `SourcesCitantes` décrivait `employee` avant `HRP-036`), et
   * rend donc zéro jusqu'à `HRP-120`. L'alternative — livrer `CA-7` plus tard
   * — aurait laissé une réouverture sans avertissement le jour où les primes
   * arrivent, c'est-à-dire précisément le jour où il devient nécessaire.
   */
  private compterRecommandations(id: string): Promise<number> {
    return compterCitations(this.prisma, SOURCES_IMPACT_REOUVERTURE, id);
  }

  /**
   * `CA-3` — prévenir l'auteur de la copie qu'on la lui rend.
   *
   * Le destinataire est l'**évaluateur figé** (`RG-EVA-01`, `HRP-078`) et non
   * le manager du jour : c'est lui qui a écrit, et c'est à lui de compléter.
   * Sans évaluateur (`HRP-088`, `CA-5`) ou sans compte (`HRP-038`), personne
   * n'est prévenu — et ce n'est pas une erreur, l'évaluation reste renvoyée.
   *
   * Le **motif ne voyage pas** : le gabarit unique de `HRP-066` n'a aucun
   * champ où le mettre, et c'est à l'écran qu'on le lit, avec la copie sous
   * les yeux.
   */
  private async notifierRenvoi(evaluation: EvaluationChargee): Promise<void> {
    const destinataire = evaluation.evaluator?.userId;
    if (!destinataire) return;

    await this.notifications.envoyer({
      type: NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_RENVOYEE,
      destinataires: [destinataire],
      resourceId: evaluation.id,
      variables: {
        evalue: `${evaluation.employee.firstName} ${evaluation.employee.lastName}`,
        campagne: evaluation.campaign.name,
      },
    });
  }

  private async charger(id: string): Promise<EvaluationChargee> {
    const evaluation = await this.prisma.db.evaluation.findFirst({
      where: { id },
      select: SELECTION,
    });
    // Ni 403 ni liste vide : qui n'a pas la permission n'est pas arrivé
    // jusqu'ici (`HRP-017`), et une évaluation d'une autre entreprise est
    // **404** (`HRP-011`).
    if (!evaluation) throw ApiException.notFound('evaluation');
    return evaluation as EvaluationChargee;
  }
}

// ---------------------------------------------------------------------------
// Contrats de sortie
// ---------------------------------------------------------------------------

/** L'aperçu et l'historique, ensemble parce qu'ils se décident ensemble. */
export interface ApercuReouverture extends HistoriqueEvaluation {
  impact: ImpactReouverture;
}

/**
 * Ce que la réouverture rend (`CA-1`).
 *
 * **Pas la fiche de saisie** (`HRP-086`, même arbitrage) : `PERF-REV-001` se
 * charge par le couple `(id, évaluateur)` que les RH ne satisfont pas. Ce qui
 * est rendu est ce que le geste a produit — et le score d'avant, parce que
 * c'est lui qu'on vient de défaire.
 */
export interface EvaluationRouverte {
  id: string;
  statut: StatutEvaluation;
  /**
   * `HRP-089`, `CA-3` — lequel des deux noms ce pas en arrière portait.
   *
   * Rendu plutôt que redéduit à l'écran : la règle est la même des deux
   * côtés (`gestePasEnArriere`), mais le **statut d'arrivée** est déjà
   * changé quand la réponse revient, et la rejouer sur lui dirait l'inverse.
   */
  geste: GestePasEnArriere;
  rouverteLe: string;
  scoreCentiemesAvant: number | null;
  recommandationsPrime: number;
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

const SELECTION = {
  id: true,
  status: true,
  campaignId: true,
  scoreHundredths: true,
  scoreDetail: true,
  finalizedAt: true,
  // `HRP-089`, `CA-3` — qui prévenir, et de quoi. L'évaluateur **figé**, et
  // son compte : un dossier existe souvent avant l'invitation (`HRP-038`).
  evaluator: { select: { userId: true } },
  employee: { select: { firstName: true, lastName: true } },
  campaign: { select: { name: true, resultsVisibleToEmployee: true } },
} as const;

interface EvaluationChargee {
  id: string;
  status: string;
  campaignId: string;
  scoreHundredths: number | null;
  scoreDetail: unknown;
  finalizedAt: Date | null;
  evaluator: { userId: string | null } | null;
  employee: { firstName: string; lastName: string };
  campaign: { name: string; resultsVisibleToEmployee: boolean };
}

/**
 * `CA-7` — la table des recommandations de prime, décrite avant d'exister.
 *
 * **Le nom et la colonne viennent du contrat partagé** et ne sont plus
 * écrits ici : `HRP-117` en décrivait une seconde fois, sous un autre nom,
 * et son verrou d'usage n'aurait jamais joué (`HRP-119` l'a trouvé). Si
 * `HRP-120` nomme la table autrement, c'est `recommandation.ts` qu'il met à
 * jour — une seconde copie finirait par diverger (`HRP-033`, même
 * engagement).
 */
export const SOURCES_IMPACT_REOUVERTURE: readonly TableCitante[] = [
  {
    table: TABLE_RECOMMANDATION_PRIME,
    column: COLONNES_RECOMMANDATION_PRIME.evaluation,
  },
];

function statutDe(status: string): StatutEvaluation {
  return STATUT_EVALUATION[status] ?? 'A_FAIRE';
}

/** Une ligne du journal, réduite à ce qu'un cycle lit. */
function evenement(ligne: {
  occurredAt: Date;
  action: string;
  actorUserId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
}): EvenementCycle {
  const valeurs = (brut: unknown): Record<string, unknown> =>
    brut !== null && typeof brut === 'object' ? (brut as Record<string, unknown>) : {};

  const finalisation = ligne.action === AUDIT_ACTIONS.FINALISER;
  const source = finalisation ? valeurs(ligne.after) : valeurs(ligne.before);
  const score = source['scoreCentiemes'];
  const arrivee = valeurs(ligne.after)['statut'];

  return {
    type: finalisation ? 'FINALISATION' : 'REOUVERTURE',
    le: ligne.occurredAt.toISOString(),
    acteurUserId: ligne.actorUserId,
    scoreCentiemes: typeof score === 'number' ? score : null,
    motif: finalisation ? null : ligne.reason,
    statutApres: finalisation ? null : ((arrivee as StatutEvaluation | null) ?? null),
  };
}
