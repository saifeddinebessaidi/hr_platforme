import { Injectable } from '@nestjs/common';
import {
  BASE_MINIMALE_CENTIEMES,
  JUSTIFICATION_MIN,
  REFUS_EVALUATION,
  REFUS_MODELE,
  etatSaisie,
  evaluationEnRetard,
  noteValide,
  verdictNote,
  type BrouillonEvaluationInput,
  type CommentaireEvalue,
  type CritereSaisie,
  type EchelleLue,
  type FicheEvaluation,
  type MotifSaisieFermee,
  type NoteComplementaire,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';
import { ouEvaluationLisible } from './acces';
import { AccesEvaluationService } from './acces-evaluation.service';
import { ScoreService } from './score.service';
import { ValidationN2Service, type DesignationN2 } from './validation-n2.service';
import { STATUT_CAMPAGNE, STATUT_EVALUATION } from './statuts';

type ClientTransaction = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];

/**
 * Espace d'évaluation du manager (HRP-082, `PERF-REV-001`, `EXI-PER-03`).
 *
 * Cinq décisions le portent.
 *
 * **Les réponses se fusionnent, elles ne se réécrivent pas** (`HRP-039`,
 * même règle). L'enregistrement automatique part toutes les trente secondes
 * *et* à la perte de focus d'un champ : il n'envoie alors que ce champ.
 * Exiger le formulaire entier aurait fait d'une sauvegarde partielle un
 * effacement — exactement la perte que `CA-2` cherche à éviter.
 *
 * **La concurrence se tranche en base, par la version** (`CA-8`). Un
 * `updateMany` conditionné à la version attendue est atomique ; deux onglets
 * ne peuvent donc pas s'écraser, et le second reçoit un **409** avec sa
 * saisie encore sous les yeux. Même technique que la décision sur une demande
 * de congé (`HRP-062`), et pour la même raison : il n'y a qu'une ligne à
 * protéger, un verrou consultatif aurait été disproportionné.
 *
 * **La saisie est fermée par une fonction pure partagée** (`etatSaisie`),
 * que l'écran et le serveur appellent tous deux : une case ouverte à l'écran
 * est une case que le serveur accepte (`HRP-070`, même engagement). Elle rend
 * **trois motifs et non un booléen** — « déjà soumise » se corrige en
 * demandant une réouverture, « campagne close » une prolongation, et
 * « finalisée » ne se corrige plus.
 *
 * **La prolongation de `CA-6` n'est pas un mécanisme de plus** : c'est la
 * date de clôture de la campagne, que `HRP-078` laisse modifiable sur une
 * campagne lancée précisément pour cela. Un drapeau « prolongée » aurait
 * créé une seconde vérité sur la date limite.
 *
 * **La validation à la soumission réutilise le moteur de score** (`HRP-083`)
 * plutôt que de recompter les critères notés : `criteresManquants` existe
 * déjà, le moteur le calcule pour l'écran, et deux définitions de
 * « complet » auraient divergé au premier critère facultatif.
 */
@Injectable()
export class SaisieEvaluationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scores: ScoreService,
    private readonly audit: AuditService,
    private readonly acces: AccesEvaluationService,
    private readonly validation: ValidationN2Service,
  ) {}

  /** L'évaluation complète (`PERF-REV-001`). Un appel, pas cinq. */
  async fiche(evaluateurId: string, id: string): Promise<FicheEvaluation> {
    const evaluation = await this.charger(evaluateurId, id);
    return this.projeter(evaluateurId, evaluation);
  }

  /**
   * Enregistre un brouillon (`CA-2`, `CA-7`, `CA-8`).
   *
   * Le premier enregistrement fait passer l'évaluation de `A_FAIRE` à
   * `BROUILLON`. Le passage est consigné **dans l'entrée de modification**,
   * par son `before`, et non par une entrée « passage en brouillon » à côté :
   * deux lignes pour une frappe laisseraient croire à deux gestes
   * (`HRP-039`, même règle).
   */
  async enregistrer(
    evaluateurId: string,
    id: string,
    saisie: BrouillonEvaluationInput,
  ): Promise<FicheEvaluation> {
    const evaluation = await this.charger(evaluateurId, id);
    this.exigerSaisieOuverte(evaluation);

    const parCritere = new Map(evaluation.template.criteria.map((c) => [c.id, c]));
    const echelle = echelleDe(evaluation.template);

    for (const reponse of saisie.reponses ?? []) {
      if (!parCritere.has(reponse.critereId)) {
        throw ApiException.validation([
          { field: 'reponses', rule: REFUS_EVALUATION.CRITERE_INCONNU },
        ]);
      }
      const critere = parCritere.get(reponse.critereId);

      if (reponse.nonApplicable === true) {
        // `CA-3` — le garde-fou est sur la **grille** : tous les critères ne
        // s'écartent pas, sinon chaque manager composerait la sienne.
        if (critere?.exclusionAllowed !== true) {
          throw ApiException.validation([
            {
              field: 'reponses',
              rule: REFUS_EVALUATION.EXCLUSION_NON_AUTORISEE,
              params: { critere: critere?.label ?? '' },
            },
          ]);
        }

        /*
         * `CA-2` — écarter se justifie, et la justification est exigée **sur
         * l'état fusionné** et non sur la requête : un critère déjà écarté et
         * justifié se recommente sans avoir à la redonner (`HRP-039`, même
         * règle que le champ personnalisé obligatoire).
         */
        const justification =
          reponse.justification ??
          evaluation.answers.find((ligne) => ligne.criterionId === reponse.critereId)
            ?.justification ??
          null;
        if (justification === null || justification.trim().length < JUSTIFICATION_MIN) {
          throw ApiException.validation([
            {
              field: 'reponses',
              rule: REFUS_EVALUATION.JUSTIFICATION_REQUISE,
              params: { critere: critere.label },
            },
          ]);
        }
      }

      /*
       * `CA-7` — une note hors échelle envoyée par appel direct est refusée.
       * Le contrôle est **ici** et non au schéma : l'échelle dépend du
       * modèle, qu'un schéma ne connaît pas. `noteValide` est la même
       * fonction que l'écran utilise pour dessiner les boutons (`HRP-075`),
       * si bien qu'un palier affiché est un palier accepté.
       */
      if (
        reponse.note !== undefined &&
        reponse.note !== null &&
        !noteValide(echelle, reponse.note)
      ) {
        throw ApiException.validation([
          {
            field: 'reponses',
            rule: REFUS_MODELE.NOTE_HORS_ECHELLE,
            params: { critere: critere?.label ?? '' },
          },
        ]);
      }
    }

    const avant = instantane(evaluation);

    await this.prisma.db.$transaction(async (tx) => {
      await this.verrouillerParVersion(tx, evaluation, saisie.version, {
        status: 'DRAFT',
        // `HRP-088`, `CA-3` — qui écrit s'inscrit **à l'écriture**. Le
        // déduire plus tard, au moment d'une réaffectation, aurait menti dès
        // la deuxième mutation : A rédige, l'évaluation passe à B qui n'y
        // touche pas, puis à C, et c'est B qu'on aurait nommé.
        lastEditorId: evaluateurId,
        ...(saisie.pointsForts === undefined ? {} : { strengths: saisie.pointsForts }),
        ...(saisie.axesAmelioration === undefined ? {} : { improvements: saisie.axesAmelioration }),
      });

      for (const reponse of saisie.reponses ?? []) {
        // Un critère écarté **perd sa note** : la garder laisserait une
        // appréciation sans effet sur le score, qu'un lecteur prendrait pour
        // un jugement. La base le répète par un `CHECK`.
        const ecarte = reponse.nonApplicable === true;
        const donnees = {
          ...(reponse.note === undefined && !ecarte
            ? {}
            : { ratingHalfPoints: ecarte ? null : (reponse.note ?? null) }),
          ...(reponse.commentaire === undefined ? {} : { comment: reponse.commentaire }),
          ...(reponse.nonApplicable === undefined ? {} : { notApplicable: reponse.nonApplicable }),
          ...(reponse.justification === undefined ? {} : { justification: reponse.justification }),
        };
        await tx.evaluationAnswer.upsert({
          where: {
            tenantId_evaluationId_criterionId: {
              tenantId: evaluation.tenantId,
              evaluationId: id,
              criterionId: reponse.critereId,
            },
          },
          create: {
            tenantId: evaluation.tenantId,
            evaluationId: id,
            criterionId: reponse.critereId,
            ratingHalfPoints: ecarte ? null : (reponse.note ?? null),
            comment: reponse.commentaire ?? null,
            notApplicable: ecarte,
            justification: reponse.justification ?? null,
          },
          update: donnees,
        });
      }

      const apres = instantane(await this.charger(evaluateurId, id, tx));
      // **Rien n'est consigné quand rien n'a changé** : une ligne « modifié »
      // sans différence ferait croire à un geste qui n'a pas eu lieu
      // (`HRP-039`). Un enregistrement automatique toutes les trente secondes
      // en produirait quatre-vingts par heure de rédaction.
      if (JSON.stringify(avant) !== JSON.stringify(apres)) {
        await this.consigner(tx, AUDIT_ACTIONS.MODIFIER, id, avant, apres);
      }

      /*
       * `HRP-084` — l'exclusion d'un critère a son **entrée propre**, en plus
       * de la modification. « Pourquoi ce critère a-t-il été écarté ? » est la
       * question qu'une contestation pose des mois plus tard, et la chercher
       * parmi les enregistrements automatiques — quatre-vingts par heure de
       * rédaction — reviendrait à ne pas l'avoir consignée (`HRP-058`,
       * `HRP-063`, même raisonnement).
       *
       * Seules les exclusions **nouvelles** : renvoyer la même ferait croire
       * à une décision reprise.
       */
      for (const reponse of saisie.reponses ?? []) {
        if (reponse.nonApplicable !== true) continue;
        const etait = evaluation.answers.find(
          (ligne) => ligne.criterionId === reponse.critereId,
        )?.notApplicable;
        if (etait === true) continue;

        await this.consigner(tx, AUDIT_ACTIONS.EXCLURE_CRITERE, id, null, {
          critere: parCritere.get(reponse.critereId)?.label ?? '',
          critereId: reponse.critereId,
          justification:
            reponse.justification ??
            evaluation.answers.find((ligne) => ligne.criterionId === reponse.critereId)
              ?.justification ??
            '',
        });
      }
    });

    return this.fiche(evaluateurId, id);
  }

  /**
   * Soumet l'évaluation (`CA-3`, `CA-4`, `CA-6`).
   *
   * Le score est **calculé et figé dans la même transaction** (`HRP-083`) :
   * soumettre sans figer aurait laissé une évaluation visible des RH dont le
   * chiffre se recalculerait à chaque lecture.
   */
  async soumettre(evaluateurId: string, id: string, version: number): Promise<FicheEvaluation> {
    const evaluation = await this.charger(evaluateurId, id);
    this.exigerSaisieOuverte(evaluation);

    const score = await this.scores.lire(evaluateurId, id);

    /*
     * `CA-4` — un score calculé sur moins de la moitié de la grille ne mesure
     * plus grand-chose, et le comparer à un autre serait trompeur. Le contrôle
     * est **avant** celui des critères manquants : réclamer des notes sur une
     * base qu'on refusera de toute façon enverrait travailler pour rien.
     */
    if (score.baseCentiemes < BASE_MINIMALE_CENTIEMES) {
      throw ApiException.validation([
        {
          field: 'reponses',
          rule: REFUS_EVALUATION.BASE_NON_SIGNIFICATIVE,
          params: {
            base: Math.round(score.baseCentiemes / 100),
            minimum: BASE_MINIMALE_CENTIEMES / 100,
          },
        },
      ]);
    }

    const manquants = score.criteresManquants.filter((critere) => critere.obligatoire);
    if (manquants.length > 0) {
      // `CA-3` — le refus **nomme** les critères : « des critères manquent »
      // ferait reparcourir une grille de douze lignes (`HRP-076`, même règle).
      throw ApiException.validation([
        {
          field: 'reponses',
          rule: REFUS_EVALUATION.CRITERE_MANQUANT,
          params: {
            criteres: manquants.map((critere) => critere.libelle).join(', '),
            nombre: manquants.length,
          },
        },
      ]);
    }

    let designation: DesignationN2 | null = null;
    await this.prisma.db.$transaction(async (tx) => {
      await this.verrouillerParVersion(tx, evaluation, version, {
        status: 'SUBMITTED',
        submittedAt: new Date(),
      });

      // `HRP-135`, `CA-1`, `CA-2` — le valideur N+2 est désigné **avec** la
      // soumission et figé avec elle ; sans l'étape, rien n'est écrit (`CA-8`).
      designation = await this.validation.designerDans(tx, id);

      const fige = await this.scores.enregistrerDans(tx, id);
      await this.consigner(tx, AUDIT_ACTIONS.SOUMETTRE, id, instantane(evaluation), {
        statut: 'SOUMISE',
        scoreCentiemes: fige.scoreCentiemes,
        pourcentageDixiemes: fige.pourcentageDixiemes,
      });
    });

    // Après le commit : une panne de messagerie ne défait pas une soumission
    // (`HRP-060`).
    await this.validation.notifier(designation);
    return this.fiche(evaluateurId, id);
  }

  // -------------------------------------------------------------------------
  // La note complémentaire — HRP-088, CA-2, CA-6
  // -------------------------------------------------------------------------

  /**
   * Ajoute une note complémentaire (`HRP-088`, `CA-2`, `RG-EVA-07`).
   *
   * **Elle n'est pas une seconde saisie.** Le successeur n'écrit pas dans la
   * grille — la copie reste celle de son auteur, qui est le seul à avoir
   * observé la personne sur la période —, il ajoute un avis signé et daté
   * que les RH liront avant de finaliser.
   *
   * **Le verdict est la fonction pure partagée** (`verdictNote`), celle-là
   * même qui décide de l'affichage du bouton. Les deux refus n'ont ni le
   * même code ni la même suite : un statut qui n'accepte pas de note est un
   * **409** qui dit lequel, un tiers n'a de toute façon pas lu l'évaluation
   * et reçoit un **404** (`HRP-081`), et l'évalué un **403 consigné**
   * (`HRP-085`).
   *
   * **Aucune version optimiste** : une note ne remplace rien, deux notes
   * simultanées sont deux notes, et exiger la version aurait fait échouer
   * l'une des deux sans que rien ne soit perdu — c'est-à-dire pour rien
   * (`HRP-082`, dont le `CA-8` protège une écriture qui écrase).
   */
  async annoter(acteurId: string, id: string, contenu: string): Promise<FicheEvaluation> {
    const evaluation = await this.charger(acteurId, id);
    const statut = STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE';

    const verdict = verdictNote(
      acteurId,
      {
        evalueId: evaluation.employeeId,
        evaluateurId: evaluation.evaluatorId,
        managerActuelId: evaluation.employee.managerId,
      },
      statut,
    );

    if (verdict !== 'SUCCESSEUR') {
      // `TIERS` ici ne peut venir que du **statut** ou de l'évaluateur
      // d'origine : le `where` de `charger` a déjà écarté ceux qui n'ont
      // aucune relation à l'évaluation. L'évaluateur figé qui voudrait
      // continuer d'écrire après sa soumission n'est pas refusé « parce
      // qu'il est un tiers » mais parce qu'il doit demander une réouverture
      // (`HRP-087`), qui laisse un motif.
      throw ApiException.conflict('evaluation does not accept a follow-up note', [
        { field: 'statut', rule: REFUS_EVALUATION.NOTE_SANS_OBJET, params: { statut } },
      ]);
    }

    await this.prisma.db.$transaction(async (tx) => {
      const note = await tx.evaluationNote.create({
        data: {
          tenantId: evaluation.tenantId,
          evaluationId: id,
          // L'auteur vient de la **session**, jamais de la requête : accepter
          // un auteur du client aurait permis de signer l'avis d'un autre
          // (`RG-SEC-02`, `HRP-060`).
          authorId: acteurId,
          content: contenu,
        },
        select: { id: true },
      });

      // Une entrée propre, et non `MODIFIER` : rien de l'évaluation ne
      // change ici. « Qui a ajouté quoi après la soumission ? » est
      // exactement ce qu'une contestation vient lire (`HRP-084`, même
      // raisonnement sur l'exclusion d'un critère).
      await this.consigner(tx, AUDIT_ACTIONS.ANNOTER, id, null, {
        noteId: note.id,
        evaluateurId: evaluation.evaluatorId,
        statut,
      });
    });

    return this.fiche(acteurId, id);
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * `CA-8` — l'écriture n'a lieu que si la version n'a pas bougé.
   *
   * `updateMany` conditionné est **atomique en base** : deux onglets qui
   * enregistrent au même instant ne peuvent pas passer tous les deux. Le
   * refus porte la version **courante**, pour que l'écran propose de
   * recharger plutôt que de laisser réessayer en boucle.
   */
  private async verrouillerParVersion(
    tx: ClientTransaction,
    evaluation: EvaluationChargee,
    version: number,
    donnees: Record<string, unknown>,
  ): Promise<void> {
    const ecrites = await tx.evaluation.updateMany({
      where: { id: evaluation.id, version },
      data: { ...donnees, version: { increment: 1 } },
    });

    if (ecrites.count === 0) {
      throw ApiException.conflict('evaluation was modified elsewhere', [
        {
          field: 'version',
          rule: REFUS_EVALUATION.CONFLIT_VERSION,
          params: { version: evaluation.version },
        },
      ]);
    }
  }

  /** `CA-5`, `CA-6` — la saisie est close, et le refus dit laquelle des causes. */
  private exigerSaisieOuverte(evaluation: EvaluationChargee): void {
    const etat = etatSaisie(
      STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE',
      {
        statut: STATUT_CAMPAGNE[evaluation.campaign.status] ?? 'LANCEE',
        clotureLe: jour(evaluation.campaign.closesOn),
      },
      jourCourant(),
    );
    if (etat.modifiable) return;

    throw ApiException.conflict('evaluation is no longer editable', [
      { field: 'statut', rule: REFUS_PAR_MOTIF[etat.motif ?? 'SOUMISE'] },
    ]);
  }

  private async charger(
    evaluateurId: string,
    id: string,
    client: Pick<PrismaService['db'], 'evaluation'> = this.prisma.db,
  ): Promise<EvaluationChargee> {
    const evaluation = await client.evaluation.findFirst({
      // `CA-4` — le filtre est **dans le `where`** (`HRP-081`) : l'évaluation
      // d'autrui n'est pas lue puis refusée, elle n'est pas lue. Depuis
      // `HRP-088`, la condition porte **deux relations** — l'évaluateur figé
      // et le successeur, qui lit une copie rendue pour l'annoter — et elle
      // est écrite une seule fois (`acces.ts`), la fiche, le score, la file
      // et la note posant la même question.
      where: { id, ...ouEvaluationLisible(evaluateurId) },
      select: SELECTION_FICHE,
    });
    // `HRP-085` — ce qui n'a pas été trouvé n'est pas toujours absent : si
    // l'évaluation **me concerne**, le refus est un 403 consigné, et non un
    // 404 muet (`RG-EVA-02`, `CA-2`). La question n'est posée que sur ce
    // chemin, et par un seul service.
    if (!evaluation) throw await this.acces.refus(evaluateurId, id);
    return evaluation;
  }

  private async projeter(
    evaluateurId: string,
    evaluation: EvaluationChargee,
  ): Promise<FicheEvaluation> {
    const notes = new Map(evaluation.answers.map((r) => [r.criterionId, r]));
    const statut = STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE';
    const campagne = {
      id: evaluation.campaign.id,
      nom: evaluation.campaign.name,
      statut: STATUT_CAMPAGNE[evaluation.campaign.status] ?? 'LANCEE',
      clotureLe: jour(evaluation.campaign.closesOn),
      periodeDebut: jour(evaluation.campaign.periodStart),
      periodeFin: jour(evaluation.campaign.periodEnd),
    };

    const criteres: CritereSaisie[] = evaluation.template.criteria.map((critere) => {
      const reponse = notes.get(critere.id);
      return {
        id: critere.id,
        libelle: critere.label,
        consigne: critere.guidance,
        ponderation: critere.weight,
        ordre: critere.position,
        obligatoire: critere.required,
        exclusionAutorisee: critere.exclusionAllowed,
        note: reponse?.ratingHalfPoints ?? null,
        commentaire: reponse?.comment ?? null,
        nonApplicable: reponse?.notApplicable ?? false,
        justification: reponse?.justification ?? null,
      };
    });

    return {
      id: evaluation.id,
      statut,
      version: evaluation.version,
      employe: {
        id: evaluation.employeeId,
        nom: `${evaluation.employee.firstName} ${evaluation.employee.lastName}`,
        poste: evaluation.employee.jobTitle,
        departement: evaluation.employee.department?.name ?? null,
      },
      campagne,
      echelle: echelleDe(evaluation.template),
      criteres,
      pointsForts: evaluation.strengths,
      axesAmelioration: evaluation.improvements,
      soumiseLe: evaluation.submittedAt ? evaluation.submittedAt.toISOString() : null,
      enRetard: evaluationEnRetard(statut, campagne.clotureLe, jourCourant()),
      saisie: etatSaisie(statut, campagne, jourCourant()),
      // `CA-3` — nommé seulement quand ce n'est pas le lecteur : « rédigé
      // par vous » n'apprendrait rien et ferait croire à une reprise.
      brouillonDe:
        evaluation.lastEditor && evaluation.lastEditor.id !== evaluateurId
          ? {
              id: evaluation.lastEditor.id,
              nom: `${evaluation.lastEditor.firstName} ${evaluation.lastEditor.lastName}`,
            }
          : null,
      // `HRP-089`, `RG-EVA-09` — jamais conditionné : il n'existe aucun
      // chemin par lequel cette fiche se rende sans dire de qui elle est.
      evaluateur: evaluation.evaluator
        ? {
            id: evaluation.evaluator.id,
            nom: `${evaluation.evaluator.firstName} ${evaluation.evaluator.lastName}`,
          }
        : null,
      notes: notesDe(evaluation),
      commentairesEvalue: commentairesEvalueDe(evaluation),
      // `CA-2` — la **même fonction** qui refuse l'écriture dit si le bouton
      // s'affiche : une case ouverte à l'écran est une case que le serveur
      // accepte (`HRP-070`, `HRP-082`).
      peutAnnoter:
        verdictNote(
          evaluateurId,
          {
            evalueId: evaluation.employeeId,
            evaluateurId: evaluation.evaluatorId,
            managerActuelId: evaluation.employee.managerId,
          },
          statut,
        ) === 'SUCCESSEUR',
      // Le score vient du **serveur** (`HRP-083`) et n'est pas recalculé à
      // l'écran : un second calcul serait le premier lu et le second à
      // décider (`HRP-060`, même arbitrage).
      score: await this.scores.lire(evaluateurId, evaluation.id),
    };
  }

  private async consigner(
    tx: ClientTransaction,
    action: string,
    resourceId: string,
    before: unknown,
    after: unknown,
  ): Promise<void> {
    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.EVALUATION,
        resourceId,
        action,
        before: (before as Valeurs | null) ?? null,
        after: (after as Valeurs | null) ?? null,
      },
      tx as never,
    );
  }
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

const SELECTION_FICHE = {
  id: true,
  tenantId: true,
  status: true,
  version: true,
  strengths: true,
  improvements: true,
  submittedAt: true,
  employeeId: true,
  evaluatorId: true,
  lastEditorId: true,
  // `CA-3` — l'auteur du brouillon, inscrit par la saisie à chaque
  // enregistrement et jamais deviné à la réaffectation.
  lastEditor: { select: { id: true, firstName: true, lastName: true } },
  // `HRP-089`, `RG-EVA-09` — l'évaluateur figé, toujours rendu : depuis
  // `HRP-088` le lecteur n'est plus forcément celui qui a écrit.
  evaluator: { select: { id: true, firstName: true, lastName: true } },
  employee: {
    select: {
      firstName: true,
      lastName: true,
      jobTitle: true,
      // `HRP-088` — le manager **du jour** : c'est lui qui peut annoter une
      // copie rendue, et c'est le dossier qui le dit (`RG-EVA-01`).
      managerId: true,
      department: { select: { name: true } },
    },
  },
  // `CA-6` — les notes des successeurs, les plus anciennes d'abord : c'est
  // une chronologie, et le tri vient de la base, une seconde fois ici
  // aurait fini par trier autrement (`HRP-065`).
  notes: {
    select: {
      id: true,
      content: true,
      createdAt: true,
      authorId: true,
      author: { select: { firstName: true, lastName: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
  // `HRP-090`, `CA-6` — la réponse de l'évalué, en lecture seule.
  employeeComments: {
    select: { id: true, content: true, finalizedForAt: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  },
  campaign: {
    select: {
      id: true,
      name: true,
      status: true,
      closesOn: true,
      periodStart: true,
      periodEnd: true,
    },
  },
  template: {
    select: {
      scaleMin: true,
      scaleMax: true,
      scaleStep: true,
      scaleLabels: true,
      criteria: {
        select: {
          id: true,
          label: true,
          guidance: true,
          weight: true,
          position: true,
          required: true,
          exclusionAllowed: true,
        },
        orderBy: { position: 'asc' },
      },
    },
  },
  answers: {
    select: {
      criterionId: true,
      ratingHalfPoints: true,
      comment: true,
      notApplicable: true,
      justification: true,
    },
  },
} as const;

interface EvaluationChargee {
  id: string;
  tenantId: string;
  status: string;
  version: number;
  strengths: string | null;
  improvements: string | null;
  submittedAt: Date | null;
  employeeId: string;
  evaluatorId: string | null;
  lastEditorId: string | null;
  lastEditor: { id: string; firstName: string; lastName: string } | null;
  evaluator: { id: string; firstName: string; lastName: string } | null;
  employee: {
    firstName: string;
    lastName: string;
    jobTitle: string | null;
    managerId: string | null;
    department: { name: string } | null;
  };
  notes: {
    id: string;
    content: string;
    createdAt: Date;
    authorId: string;
    author: { firstName: string; lastName: string };
  }[];
  employeeComments: { id: string; content: string; finalizedForAt: Date; createdAt: Date }[];
  campaign: {
    id: string;
    name: string;
    status: string;
    closesOn: Date;
    periodStart: Date;
    periodEnd: Date;
  };
  template: {
    scaleMin: number;
    scaleMax: number;
    scaleStep: string;
    scaleLabels: unknown;
    criteria: {
      id: string;
      label: string;
      guidance: string | null;
      weight: number;
      position: number;
      required: boolean;
      exclusionAllowed: boolean;
    }[];
  };
  answers: {
    criterionId: string;
    ratingHalfPoints: number | null;
    comment: string | null;
    notApplicable: boolean;
    justification: string | null;
  }[];
}

/** Un motif, un code de refus : la table remplace trois `if` dispersés. */
const REFUS_PAR_MOTIF: Readonly<Record<MotifSaisieFermee, string>> = {
  SOUMISE: REFUS_EVALUATION.EVALUATION_VERROUILLEE,
  FINALISEE: REFUS_EVALUATION.EVALUATION_VERROUILLEE,
  // `HRP-086`, `CA-2` — une évaluation arrêtée est verrouillée, qu'elle ait
  // été finalisée ou laissée non réalisée : dans les deux cas la correction
  // passe par une réouverture (`HRP-087`), pas par une prolongation.
  NON_REALISEE: REFUS_EVALUATION.EVALUATION_VERROUILLEE,
  // `HRP-088`, `CA-7` — l'évalué est parti : aucune réouverture ne rouvrira
  // cette saisie, et le dire évite d'aller la demander.
  ANNULEE: REFUS_EVALUATION.EVALUATION_ANNULEE,
  CAMPAGNE_CLOSE: REFUS_EVALUATION.CAMPAGNE_CLOSE,
};

function echelleDe(modele: EvaluationChargee['template']): EchelleLue {
  const libelles = modele.scaleLabels as Record<string, string> | null;
  return {
    minimum: modele.scaleMin,
    maximum: modele.scaleMax,
    pas: modele.scaleStep === 'HALF' ? 'DEMI_POINT' : 'ENTIER',
    ...(libelles && Object.keys(libelles).length > 0 ? { libelles } : {}),
  };
}

/**
 * Ce que l'audit compare : **la saisie, pas la fiche**.
 *
 * La grille, l'évalué et la campagne ne bougent pas d'un enregistrement à
 * l'autre ; les inclure aurait noyé « quelle note a changé ? » sous le
 * contenu complet de l'écran, à chaque sauvegarde automatique.
 */
function instantane(evaluation: EvaluationChargee): Record<string, unknown> {
  return {
    statut: STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE',
    pointsForts: evaluation.strengths,
    axesAmelioration: evaluation.improvements,
    notes: Object.fromEntries(
      [...evaluation.answers]
        .sort((a, b) => a.criterionId.localeCompare(b.criterionId))
        .map((reponse) => [
          reponse.criterionId,
          {
            note: reponse.ratingHalfPoints,
            commentaire: reponse.comment,
            nonApplicable: reponse.notApplicable,
            justification: reponse.justification,
          },
        ]),
    ),
  };
}

/** `CA-6` — une note, telle que la fiche la rend : son texte, son auteur, sa date. */
function notesDe(evaluation: EvaluationChargee): readonly NoteComplementaire[] {
  return evaluation.notes.map((note) => ({
    id: note.id,
    contenu: note.content,
    auteur: { id: note.authorId, nom: `${note.author.firstName} ${note.author.lastName}` },
    ajouteeLe: note.createdAt.toISOString(),
  }));
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

function jourCourant(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * `HRP-090`, `CA-6` — les commentaires de l'évalué, tels qu'il les a écrits.
 *
 * Une **recopie et non une jointure à la lecture** : ce sont les mêmes
 * champs que `/moi/evaluations` rend, et les deux écrans doivent dire la
 * même chose du même texte.
 */
function commentairesEvalueDe(evaluation: {
  employeeComments: { id: string; content: string; finalizedForAt: Date; createdAt: Date }[];
}): readonly CommentaireEvalue[] {
  return evaluation.employeeComments.map((ligne) => ({
    id: ligne.id,
    contenu: ligne.content,
    cycle: ligne.finalizedForAt.toISOString(),
    ajouteLe: ligne.createdAt.toISOString(),
  }));
}
