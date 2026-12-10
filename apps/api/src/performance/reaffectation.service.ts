import { Injectable } from '@nestjs/common';
import {
  MOTIFS_ANNULATION,
  NOTIFICATION_TYPES,
  STATUTS_ANNULABLES,
  STATUTS_REAFFECTABLES,
  type EvaluationSansEvaluateur,
  type StatutEvaluation,
} from '@hrp/shared';
import {
  AUDIT_ACTIONS,
  AUDIT_RESOURCES,
  type EntreeAudit,
  type Valeurs,
} from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { createLogger } from '../common/logger/logger';
import type {
  AbonneDossier,
  ChangementDeManager,
  ClientTransactionDossier,
  DepartDEmploye,
} from '../employes/evenements';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { STATUT_BASE, STATUT_EVALUATION } from './statuts';

const logger = createLogger('performance');

/** Ce qu'une réaffectation laisse à annoncer, une fois la transaction close. */
export interface EvaluationReaffectee {
  evaluationId: string;
  destinataireUserId: string;
  evalue: string;
  campagne: string;
}

/**
 * Réaffectation des évaluations en cours de campagne (HRP-088, `RG-EVA-07`,
 * `TST-018`).
 *
 * Sept décisions portent ce service.
 *
 * **Le module performance s'abonne, il n'est pas appelé.** `EmployesService`
 * ne connaît ni les campagnes ni `RG-EVA-07` : il dit « le rattachement de
 * cette personne a changé », et ceux que cela regarde en tirent les
 * conséquences (`HRP-025`, même forme avec les collecteurs de
 * réaffectation). Le jour où les primes suivront les mutations, elles
 * s'abonneront sans qu'une ligne change dans les dossiers.
 *
 * **Dans la transaction du geste qui la cause.** Une mutation enregistrée
 * dont l'évaluation serait restée chez l'ancien manager décrirait un fait
 * qui n'a pas eu lieu (`HRP-026`) — et, à l'inverse de l'instanciation
 * d'une checklist (`HRP-055`), il n'y a rien ici qui puisse échouer pour une
 * raison extérieure : c'est un `UPDATE` sur des lignes déjà identifiées. Les
 * **notifications**, elles, partent après (`HRP-060`, `HRP-086`).
 *
 * **Le statut décide, et la table est partagée.** `gesteChangementManager`
 * est une fonction pure éprouvée sans base ; ce service n'en lit que les
 * listes dérivées (`STATUTS_REAFFECTABLES`, `STATUTS_ANNULABLES`), posées
 * **dans le `where`**. Une évaluation qui ne doit pas bouger n'est donc pas
 * lue puis écartée — elle n'est pas lue, et `CA-4` cesse d'être un contrôle
 * à ne pas oublier (`HRP-081`, `HRP-066`, même raisonnement).
 *
 * **Aucun filtre sur la campagne.** « Pendant une campagne » est déjà dit
 * par le statut : une évaluation d'une campagne close est finalisée, non
 * réalisée ou annulée, donc `INCHANGE`. Ajouter `campagne lancée` aurait
 * fait deux conditions là où une seule décide, et la seconde aurait fini par
 * ne pas dire la même chose que la première.
 *
 * **Une évaluation soumise ne s'écrit pas, elle se relit.** `CA-2` n'a aucun
 * effet de bord : le droit du successeur à annoter se **lit du dossier** au
 * moment où il ouvre l'écran (`verdictNote`). Constater la mutation sur
 * l'évaluation aurait créé un second registre de « qui est mon manager »,
 * qui se serait périmé à la mutation suivante (`HRP-038`, `HRP-087` : le
 * rapport est dérivé, jamais stocké).
 *
 * **Le brouillon n'est pas touché, et il ne peut pas l'être.** La
 * réaffectation n'écrit que `evaluator_id`. `CA-3` n'est donc pas une
 * précaution mais une impossibilité de structure — rien ici ne nomme une
 * réponse, une synthèse ni un score. Son auteur, lui, est inscrit par la
 * saisie à chaque enregistrement (`last_editor_id`).
 *
 * **Sans remplaçant, l'évaluation perd son évaluateur sans rien perdre
 * d'autre** (`CA-5`). Ni suppression — le brouillon déjà écrit s'effacerait
 * —, ni désignation d'office d'un responsable RH, qui chargerait quelqu'un
 * sans qu'il l'ait su tout en dédouanant les autres (`HRP-063`). Elle est
 * **signalée**, et le signalement est dérivé de la base, jamais stocké.
 */
@Injectable()
export class ReaffectationEvaluationsService implements AbonneDossier {
  readonly domaine = 'performance';

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  // -------------------------------------------------------------------------
  // Le changement de manager — CA-1, CA-2, CA-3, CA-4, CA-5
  // -------------------------------------------------------------------------

  async managerChangeDans(
    tx: ClientTransactionDossier,
    evenement: ChangementDeManager,
  ): Promise<readonly EvaluationReaffectee[]> {
    const nouveau = evenement.nouveauManagerId;

    const concernees = await tx.evaluation.findMany({
      where: {
        employeeId: evenement.employeId,
        // `CA-4` — le filtre est dans le `where` : une évaluation finalisée
        // n'est pas lue puis laissée, elle n'est pas lue.
        status: { in: STATUTS_REAFFECTABLES.map((statut) => STATUT_BASE[statut]) },
        // Rien à faire quand l'évaluateur est déjà le bon : une mutation qui
        // ramène quelqu'un chez son ancien manager ne doit pas produire une
        // entrée d'audit et une notification pour une écriture nulle
        // (`HRP-039`, même règle).
        NOT: { evaluatorId: nouveau },
      },
      select: {
        id: true,
        status: true,
        campaignId: true,
        evaluatorId: true,
        campaign: { select: { name: true } },
        employee: { select: { firstName: true, lastName: true } },
      },
    });

    if (concernees.length === 0) return [];

    await tx.evaluation.updateMany({
      where: { id: { in: concernees.map((evaluation) => evaluation.id) } },
      // **Seul l'évaluateur change** : `CA-3` tient parce que rien d'autre
      // n'est nommé ici.
      data: { evaluatorId: nouveau },
    });

    // Une entrée **par évaluation** (`HRP-086`, même règle) : « pourquoi
    // cette évaluation est-elle dans ma file ? » se pose sur une évaluation,
    // et une entrée unique portant dix identifiants ne se retrouverait sur
    // aucune d'elles. L'action est `reaffecter`, celle que `HRP-063` a posée
    // pour un valideur de congé changé sans décision : c'est le même fait.
    await this.audit.consignerPlusieurs(
      concernees.map((evaluation) => ({
        resourceType: AUDIT_RESOURCES.EVALUATION,
        resourceId: evaluation.id,
        action: AUDIT_ACTIONS.REAFFECTER,
        before: { evaluateurId: evaluation.evaluatorId } as unknown as Valeurs,
        after: {
          evaluateurId: nouveau,
          statut: STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE',
          campagneId: evaluation.campaignId,
          // `CA-5` — le fait se lit dans la trace, et pas seulement dans un
          // rapport : « depuis quand cette évaluation n'a-t-elle personne ? »
          sansEvaluateur: nouveau === null,
        } as unknown as Valeurs,
      })) satisfies EntreeAudit[],
      tx as never,
    );

    if (nouveau === null) {
      logger.warn('Évaluations sans évaluateur après un changement de manager', {
        employeId: evenement.employeId,
        evaluations: concernees.length,
      });
      return [];
    }

    // Le compte du nouvel évaluateur, lu **ici** : un dossier existe souvent
    // sans compte (`HRP-038`), et une notification sans destinataire n'est
    // pas une erreur.
    const destinataire = await tx.employee.findFirst({
      where: { id: nouveau },
      select: { userId: true },
    });
    if (!destinataire?.userId) return [];

    return concernees.map((evaluation) => ({
      evaluationId: evaluation.id,
      destinataireUserId: destinataire.userId as string,
      evalue: `${evaluation.employee.firstName} ${evaluation.employee.lastName}`,
      campagne: evaluation.campaign.name,
    }));
  }

  // -------------------------------------------------------------------------
  // Le départ de l'évalué — CA-7
  // -------------------------------------------------------------------------

  /**
   * Annule ce qui n'aboutira pas (`CA-7`).
   *
   * **Le motif voyage dans la trace, pas dans une colonne** (`HRP-087`, même
   * arbitrage sur le motif de réouverture) : il n'y a qu'une cause
   * aujourd'hui, et lui donner une colonne aurait créé une seconde vérité à
   * côté du journal — qui est l'endroit où on vient la lire.
   *
   * **Idempotent sans drapeau** : une évaluation déjà annulée n'est plus
   * dans `STATUTS_ANNULABLES`, donc plus dans la sélection. Deux passages de
   * la tâche des départs ne produisent rien la seconde fois (`HRP-038`).
   */
  /**
   * `HRP-115` — la performance n'a rien à faire d'une embauche.
   *
   * Déclaré **explicitement** plutôt qu'optionnel dans l'interface : un
   * membre facultatif aurait laissé un domaine oublier d'y répondre le jour
   * où l'événement le concerne, et c'est le silence qu'on ne remarque pas
   * (`HRP-080`, une liste dit ce qui existe).
   */
  async embaucheDans(): Promise<readonly never[]> {
    return [];
  }

  async departDans(
    tx: ClientTransactionDossier,
    evenement: DepartDEmploye,
  ): Promise<readonly EvaluationReaffectee[]> {
    const concernees = await tx.evaluation.findMany({
      where: {
        employeeId: evenement.employeId,
        status: { in: STATUTS_ANNULABLES.map((statut) => STATUT_BASE[statut]) },
      },
      select: { id: true, status: true, campaignId: true },
    });

    if (concernees.length === 0) return [];

    await tx.evaluation.updateMany({
      where: { id: { in: concernees.map((evaluation) => evaluation.id) } },
      data: { status: 'CANCELLED' },
    });

    await this.audit.consignerPlusieurs(
      concernees.map((evaluation) => ({
        resourceType: AUDIT_RESOURCES.EVALUATION,
        resourceId: evaluation.id,
        action: AUDIT_ACTIONS.ANNULER,
        before: { statut: STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE' } as unknown as Valeurs,
        after: { statut: 'ANNULEE', campagneId: evaluation.campaignId } as unknown as Valeurs,
        reason: MOTIFS_ANNULATION.EVALUE_PARTI,
      })) satisfies EntreeAudit[],
      tx as never,
    );

    // Personne n'est prévenu : le manager apprend le départ par la fiche, et
    // une notification « l'évaluation est annulée » le lendemain d'un
    // départ qu'il a lui-même enregistré n'apprendrait rien.
    return [];
  }

  // -------------------------------------------------------------------------
  // Les notifications — CA-1
  // -------------------------------------------------------------------------

  /**
   * `CA-1` — le nouvel évaluateur est prévenu, **hors transaction**.
   *
   * Un type de notification à lui (`performance.evaluation.reaffectee`) et
   * non celui du lancement de campagne : il n'hérite pas d'une campagne, il
   * hérite d'une évaluation, parfois d'un brouillon déjà écrit (`HRP-066`,
   * le type décide et le service exécute).
   */
  async notifier(effets: readonly unknown[]): Promise<void> {
    for (const effet of effets as readonly EvaluationReaffectee[]) {
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.PERFORMANCE_EVALUATION_REAFFECTEE,
        destinataires: [effet.destinataireUserId],
        resourceId: effet.evaluationId,
        variables: { evalue: effet.evalue, campagne: effet.campagne },
      });
    }
  }

  // -------------------------------------------------------------------------
  // Le signalement aux RH — CA-5
  // -------------------------------------------------------------------------

  /**
   * Les évaluations que plus personne ne porte (`CA-5`).
   *
   * **Dérivé, jamais stocké** (`HRP-038`, `HRP-087`, même règle) : un
   * rapport enregistré se périmerait dès la première réaffectation, et c'est
   * exactement le moment où on vient le lire.
   *
   * Hors portée d'autorisation : la question est posée par les RH sur
   * l'entreprise entière, et `Evaluation` n'entre de toute façon pas dans
   * `SCOPED_MODELS` (`HRP-081`). L'isolation par entreprise, elle, n'est
   * jamais levée.
   */
  async sansEvaluateur(campagneId?: string): Promise<readonly EvaluationSansEvaluateur[]> {
    const lignes = await this.prisma.db.evaluation.findMany({
      where: {
        evaluatorId: null,
        // Une évaluation arrêtée sans évaluateur n'est pas une anomalie :
        // il n'y a plus rien à confier à personne.
        status: { in: STATUTS_REAFFECTABLES.map((statut) => STATUT_BASE[statut]) },
        ...(campagneId === undefined ? {} : { campaignId: campagneId }),
      },
      select: {
        id: true,
        status: true,
        campaignId: true,
        campaign: { select: { name: true } },
        employeeId: true,
        employee: {
          select: {
            firstName: true,
            lastName: true,
            manager: { select: { firstName: true, lastName: true } },
          },
        },
        lastEditor: { select: { firstName: true, lastName: true } },
      },
      orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }],
    });

    return lignes.map((ligne) => ({
      id: ligne.id,
      campagneId: ligne.campaignId,
      campagne: ligne.campaign.name,
      employeId: ligne.employeeId,
      employe: `${ligne.employee.firstName} ${ligne.employee.lastName}`,
      statut: (STATUT_EVALUATION[ligne.status] ?? 'A_FAIRE') as StatutEvaluation,
      // Le dernier à y avoir écrit : c'est à lui qu'on pense quand on
      // cherche à qui reconfier l'évaluation, et il est souvent le manager
      // qui vient d'être retiré.
      ancienEvaluateur: ligne.lastEditor
        ? `${ligne.lastEditor.firstName} ${ligne.lastEditor.lastName}`
        : null,
    }));
  }
}
