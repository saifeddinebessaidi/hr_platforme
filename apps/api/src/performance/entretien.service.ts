import { Injectable } from '@nestjs/common';
import {
  REFUS_ENTRETIEN,
  actionEnRetard,
  entretienOuvert,
  verdictEntretien,
  type ActionDeveloppement,
  type ActionDeveloppementInput,
  type ActionSuivie,
  type AvancementActionInput,
  type Entretien,
  type EntretienInput,
  type EntretienLu,
  type StatutAction,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';
import { STATUT_EVALUATION } from './statuts';

/**
 * Entretien et plan de développement (HRP-091, `PERF-MTG-001`).
 *
 * Cinq décisions portent ce service.
 *
 * **La relation décide, et le tiers n'est pas lu** (`HRP-081`, `HRP-090`).
 * `verdictEntretien` rend trois verdicts, et les trois ne se refusent pas de
 * la même façon : un tiers reçoit **404** — l'évaluation est chargée par un
 * `where` qui ne lui ouvre rien —, l'évalué reçoit **403** à l'écriture,
 * parce qu'il sait que son entretien existe, l'écran le lui montre
 * (`HRP-085`, même partage).
 *
 * **`CA-7` est posée deux fois**, ici et par un déclencheur : l'écran n'est
 * pas le seul chemin d'écriture (`HRP-035`, `HRP-063`, `HRP-084`).
 *
 * **Un `PUT` et non un `PATCH`** : un seul entretien par évaluation, deux
 * champs saisis au même moment, et une fusion partielle n'aurait servi qu'à
 * rendre possible une date enregistrée sans ses notes.
 *
 * **Le retard est dérivé** (`HRP-038`, `HRP-055`) : il n'existe aucune
 * colonne où l'écrire, et la date de référence vient du serveur — l'horloge
 * d'un poste mal réglé ne décide de rien (`HRP-046`).
 *
 * **L'audit ne consigne que ce qui a changé** (`HRP-039`, `HRP-082`) : des
 * notes d'entretien se reprennent plusieurs fois le même jour, et une
 * entrée « modifié » sans différence ferait croire à un geste qui n'a pas
 * eu lieu.
 */
@Injectable()
export class EntretienService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** `CA-1`, `CA-2`, `CA-5` — l'entretien, et le droit d'y écrire. */
  async lire(evaluationId: string, acteurId: string): Promise<EntretienLu> {
    const evaluation = await this.charger(evaluationId, acteurId);
    const entretien = await this.entretienDe(evaluationId);

    return {
      evaluationId,
      entretien,
      peutSaisir: this.verdict(evaluation, acteurId) === 'CONDUCTEUR' && this.ouvert(evaluation),
    };
  }

  /** `CA-1` — consigner la date et les notes de discussion. */
  async enregistrer(
    evaluationId: string,
    acteurId: string,
    saisie: EntretienInput,
  ): Promise<EntretienLu> {
    const evaluation = await this.charger(evaluationId, acteurId);
    this.exigerConducteur(evaluation, acteurId);

    const avant = await this.entretienDe(evaluationId);

    await this.prisma.db.$transaction(async (tx) => {
      const ecrit = await tx.evaluationMeeting.upsert({
        where: { evaluationId },
        create: {
          tenantId: evaluation.tenantId,
          evaluationId,
          heldOn: new Date(`${saisie.tenuLe}T00:00:00.000Z`),
          notes: saisie.notes,
          // Le conducteur est celui de la **session**, jamais de la requête
          // (`RG-SEC-02`, `HRP-060`) : accepter un auteur du client aurait
          // permis de signer les notes d'un autre.
          conductedById: acteurId,
        },
        update: {
          heldOn: new Date(`${saisie.tenuLe}T00:00:00.000Z`),
          notes: saisie.notes,
        },
        select: { id: true },
      });

      // Rien n'a changé : rien ne se consigne (`HRP-039`).
      const apres = { tenuLe: saisie.tenuLe, notes: saisie.notes };
      const inchange =
        avant !== null && avant.tenuLe === apres.tenuLe && avant.notes === apres.notes;
      if (inchange) return;

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.EVALUATION,
          resourceId: evaluationId,
          // **Un seul verbe**, et le `before` dit le reste : chercher la
          // reprise d'un entretien parmi les `modifier` de l'évaluation —
          // que la saisie remplit déjà (`HRP-082`) — reviendrait à ne pas
          // l'avoir consignée (`HRP-084`, même arbitrage).
          action: AUDIT_ACTIONS.ENTRETIEN_CONSIGNE,
          before:
            avant === null
              ? null
              : ({ tenuLe: avant.tenuLe, notes: avant.notes } as unknown as Valeurs),
          after: { entretienId: ecrit.id, ...apres } as unknown as Valeurs,
        },
        tx as never,
      );
    });

    return this.lire(evaluationId, acteurId);
  }

  /** `CA-3` — une action convenue : libellé, responsable, échéance. */
  async ajouterAction(
    evaluationId: string,
    acteurId: string,
    saisie: ActionDeveloppementInput,
  ): Promise<EntretienLu> {
    const evaluation = await this.charger(evaluationId, acteurId);
    this.exigerConducteur(evaluation, acteurId);

    const entretien = await this.prisma.db.evaluationMeeting.findFirst({
      where: { evaluationId },
      select: { id: true, conductedById: true },
    });
    if (!entretien) {
      // Une action sans entretien n'a pas été « convenue » : elle a été
      // posée. Le refus dit quoi faire — consigner l'entretien d'abord.
      throw ApiException.conflict(`meeting for evaluation ${evaluationId} does not exist`, [
        { field: 'entretien', rule: REFUS_ENTRETIEN.EVALUATION_NON_FINALISEE },
      ]);
    }

    // `CA-3` — le responsable est l'un des deux de la pièce. La règle est
    // répétée en base par un déclencheur (`HRP-035`, même forme) ; ici elle
    // rend un **refus nommé** plutôt qu'une violation de contrainte.
    const admissibles = [evaluation.employeeId, entretien.conductedById];
    if (!admissibles.includes(saisie.responsableId)) {
      throw ApiException.validation([
        { field: 'responsableId', rule: REFUS_ENTRETIEN.RESPONSABLE_HORS_ENTRETIEN },
      ]);
    }

    await this.prisma.db.$transaction(async (tx) => {
      const action = await tx.developmentAction.create({
        data: {
          tenantId: evaluation.tenantId,
          meetingId: entretien.id,
          label: saisie.libelle,
          ownerId: saisie.responsableId,
          dueOn: new Date(`${saisie.echeance}T00:00:00.000Z`),
        },
        select: { id: true },
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.EVALUATION,
          resourceId: evaluationId,
          action: AUDIT_ACTIONS.ACTION_CONVENUE,
          before: null,
          after: {
            actionId: action.id,
            libelle: saisie.libelle,
            responsableId: saisie.responsableId,
            echeance: saisie.echeance,
          } as unknown as Valeurs,
        },
        tx as never,
      );
    });

    return this.lire(evaluationId, acteurId);
  }

  /**
   * Faire avancer une action.
   *
   * **Réservé au conducteur** (écart assumé) : le suivi par le responsable
   * est le sujet de `HRP-126`, qui livrera les objectifs et leur tableau de
   * bord. L'ouvrir ici aurait demandé une troisième permission pour un
   * écran qui n'existe pas encore.
   */
  async avancerAction(
    actionId: string,
    acteurId: string,
    saisie: AvancementActionInput,
  ): Promise<EntretienLu> {
    const action = await this.prisma.db.developmentAction.findFirst({
      where: { id: actionId },
      select: { id: true, status: true, meeting: { select: { evaluationId: true } } },
    });
    if (!action) throw ApiException.notFound('development action');

    const evaluationId = action.meeting.evaluationId;
    const evaluation = await this.charger(evaluationId, acteurId);
    this.exigerConducteur(evaluation, acteurId);

    const avant = STATUT_ACTION[action.status] ?? 'A_FAIRE';
    if (avant === saisie.statut) return this.lire(evaluationId, acteurId);

    await this.prisma.db.$transaction(async (tx) => {
      await tx.developmentAction.update({
        where: { id: actionId },
        data: { status: STATUT_ACTION_BASE[saisie.statut] },
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.EVALUATION,
          resourceId: evaluationId,
          action: AUDIT_ACTIONS.ACTION_CONVENUE,
          before: { actionId, statut: avant } as unknown as Valeurs,
          after: { actionId, statut: saisie.statut } as unknown as Valeurs,
        },
        tx as never,
      );
    });

    return this.lire(evaluationId, acteurId);
  }

  /**
   * `CA-4` — mes actions convenues, les retards compris.
   *
   * **Une requête, et le retard dérivé** : « en retard » n'a pas de colonne,
   * et le calculer au serveur fait qu'une seule valeur ne peut pas se
   * contredire (`HRP-046`).
   */
  async mesActions(employeId: string): Promise<readonly ActionSuivie[]> {
    const lignes = await this.prisma.db.developmentAction.findMany({
      where: { ownerId: employeId },
      select: {
        id: true,
        label: true,
        dueOn: true,
        status: true,
        createdAt: true,
        owner: { select: { id: true, firstName: true, lastName: true } },
        meeting: {
          select: {
            evaluationId: true,
            evaluation: { select: { campaign: { select: { name: true } } } },
          },
        },
      },
      orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
    });

    const aujourdhui = jourCourant();
    return lignes.map((ligne) => ({
      ...projeterAction(ligne, aujourdhui),
      evaluationId: ligne.meeting.evaluationId,
      campagne: ligne.meeting.evaluation.campaign.name,
    }));
  }

  /**
   * `CA-2` — l'entretien pour la supervision RH (`PERF-REV-002`).
   *
   * **Sans filtre de relation, et c'est la permission qui ouvre** : la
   * supervision est une autre population (`HRP-089`), qui n'a de relation
   * avec aucune évaluation ; lui faire emprunter `charger` lui aurait
   * répondu 404 sur toutes. L'isolation par entreprise, elle, n'est jamais
   * levée — c'est l'extension Prisma qui la tient.
   */
  async lireEnSupervision(evaluationId: string): Promise<Entretien | null> {
    return this.entretienDe(evaluationId);
  }

  /** `CA-6` — combien d'entretiens ont été tenus sur une campagne. */
  async compterPourCampagne(campagneId: string): Promise<number> {
    return this.prisma.db.evaluationMeeting.count({
      where: { evaluation: { campaignId: campagneId } },
    });
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private verdict(evaluation: EvaluationLue, acteurId: string) {
    return verdictEntretien(
      {
        evalueId: evaluation.employeeId,
        managerActuelId: evaluation.employee.managerId,
        evaluateurId: evaluation.evaluatorId,
      },
      acteurId,
    );
  }

  private ouvert(evaluation: EvaluationLue): boolean {
    return entretienOuvert(STATUT_EVALUATION[evaluation.status] ?? 'A_FAIRE');
  }

  /** `CA-5`, `CA-7` — les deux refus, et ils ne disent pas la même chose. */
  private exigerConducteur(evaluation: EvaluationLue, acteurId: string): void {
    if (!this.ouvert(evaluation)) {
      throw ApiException.conflict(`evaluation ${evaluation.id} is not finalized`, [
        { field: 'evaluation', rule: REFUS_ENTRETIEN.EVALUATION_NON_FINALISEE },
      ]);
    }
    if (this.verdict(evaluation, acteurId) !== 'CONDUCTEUR') {
      throw ApiException.forbidden('meeting notes are written by the manager', [
        { field: 'entretien', rule: REFUS_ENTRETIEN.LECTURE_SEULE },
      ]);
    }
  }

  /**
   * Charge l'évaluation, ou **404**.
   *
   * Le `where` n'ouvre rien à un tiers (`HRP-081`) ; l'évalué et les deux
   * managers y entrent, et c'est `verdictEntretien` qui tranche ensuite ce
   * que chacun peut faire. Les RH passent par leur propre endpoint
   * (`PERF-REV-002`), qui porte `performance.evaluation.superviser`.
   */
  private async charger(evaluationId: string, acteurId: string): Promise<EvaluationLue> {
    const evaluation = await this.prisma.db.evaluation.findFirst({
      where: {
        id: evaluationId,
        OR: [
          { employeeId: acteurId },
          { evaluatorId: acteurId },
          { employee: { managerId: acteurId } },
        ],
      },
      select: {
        id: true,
        tenantId: true,
        status: true,
        employeeId: true,
        evaluatorId: true,
        employee: { select: { managerId: true } },
      },
    });
    if (!evaluation) throw ApiException.notFound('evaluation');
    return evaluation;
  }

  private async entretienDe(evaluationId: string): Promise<Entretien | null> {
    const ligne = await this.prisma.db.evaluationMeeting.findFirst({
      where: { evaluationId },
      select: {
        id: true,
        evaluationId: true,
        heldOn: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
        conductedBy: { select: { id: true, firstName: true, lastName: true } },
        actions: {
          select: {
            id: true,
            label: true,
            dueOn: true,
            status: true,
            createdAt: true,
            owner: { select: { id: true, firstName: true, lastName: true } },
          },
          orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!ligne) return null;

    const aujourdhui = jourCourant();
    return {
      id: ligne.id,
      evaluationId: ligne.evaluationId,
      tenuLe: jour(ligne.heldOn),
      notes: ligne.notes,
      conduitPar: {
        id: ligne.conductedBy.id,
        nom: `${ligne.conductedBy.firstName} ${ligne.conductedBy.lastName}`,
      },
      actions: ligne.actions.map((action) => projeterAction(action, aujourdhui)),
      creeLe: ligne.createdAt.toISOString(),
      modifieLe: ligne.updatedAt.toISOString(),
    };
  }
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

interface EvaluationLue {
  id: string;
  tenantId: string;
  status: string;
  employeeId: string;
  evaluatorId: string | null;
  employee: { managerId: string | null };
}

/** La traduction des statuts d'action, dans les deux sens. */
const STATUT_ACTION: Readonly<Record<string, StatutAction>> = {
  TODO: 'A_FAIRE',
  IN_PROGRESS: 'EN_COURS',
  DONE: 'FAITE',
  ABANDONED: 'ABANDONNEE',
};

const STATUT_ACTION_BASE: Readonly<
  Record<StatutAction, 'TODO' | 'IN_PROGRESS' | 'DONE' | 'ABANDONED'>
> = {
  A_FAIRE: 'TODO',
  EN_COURS: 'IN_PROGRESS',
  FAITE: 'DONE',
  ABANDONNEE: 'ABANDONED',
};

function projeterAction(
  ligne: {
    id: string;
    label: string;
    dueOn: Date;
    status: string;
    createdAt: Date;
    owner: { id: string; firstName: string; lastName: string };
  },
  aujourdhui: string,
): ActionDeveloppement {
  const statut = STATUT_ACTION[ligne.status] ?? 'A_FAIRE';
  const echeance = jour(ligne.dueOn);
  return {
    id: ligne.id,
    libelle: ligne.label,
    responsable: {
      id: ligne.owner.id,
      nom: `${ligne.owner.firstName} ${ligne.owner.lastName}`,
    },
    echeance,
    statut,
    // `CA-4` — dérivé ici et nulle part ailleurs, sur l'horloge du serveur.
    enRetard: actionEnRetard({ echeance, statut }, aujourdhui),
    creeeLe: ligne.createdAt.toISOString(),
  };
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

function jourCourant(): string {
  return new Date().toISOString().slice(0, 10);
}
