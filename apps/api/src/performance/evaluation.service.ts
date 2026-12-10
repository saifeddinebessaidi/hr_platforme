import { Injectable } from '@nestjs/common';
import {
  evaluationEnRetard,
  progressionDe,
  type CampagneDuManager,
  type EvaluationLigne,
  type FileEvaluations,
} from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';
import { PrismaService } from '../prisma/prisma.service';
import { ouEvaluationLisible } from './acces';
import { STATUT_CAMPAGNE, STATUT_EVALUATION } from './statuts';

/**
 * La file du manager (HRP-081, `PERF-TEAM-001`, `CA-EVA-05`).
 *
 * Quatre décisions la portent.
 *
 * **L'évaluateur vient de la session, jamais d'un paramètre.** Le dossier est
 * résolu par `@EmployeCourant()` (`HRP-068`) et le `where` porte la relation
 * (`ouEvaluationLisible`). Il n'existe aucun chemin par lequel un client
 * désignerait une autre population : `CA-4` cesse d'être un contrôle à ne
 * pas oublier pour devenir une impossibilité de structure (`HRP-066`,
 * `HRP-072`, même raisonnement).
 *
 * **Depuis `HRP-088`, la relation en compte deux.** L'évaluateur figé, et le
 * **successeur** d'une copie déjà rendue, qui la lit pour l'annoter
 * (`RG-EVA-07`). La file les montre donc ensemble — les cacher aurait rendu
 * inatteignable le seul écran d'où l'on peut écrire cette note.
 *
 * **La relation décide, pas la portée.** `Evaluation` n'entre **pas** dans
 * `SCOPED_MODELS` : une portée `propre` aurait rendu les évaluations *me
 * concernant*, soit l'exact contraire de ce qu'un manager vient chercher, et
 * une portée `equipe` aurait suivi l'équipe **du jour** là où `RG-EVA-01` fige
 * l'évaluateur au lancement (`HRP-078`). Même arbitrage que les checklists
 * (`HRP-055`) et les documents (`HRP-045`), pour la même raison : la portée
 * d'une requête est celle de la permission que la route déclare, et elle ne
 * sait rien du lien figé.
 *
 * **Une évaluation qui n'est pas la mienne n'existe pas** (`CA-4`) : **404**,
 * jamais 403 — un 403 confirmerait qu'elle existe, et pour qui.
 *
 * **Un appel, pas quatre** (`HRP-069`) : campagnes, campagne ouverte, lignes
 * et progression voyagent ensemble. Les séparer aurait permis d'afficher la
 * liste sans sa progression, donc de se croire à jour.
 */
@Injectable()
export class EvaluationService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * La file pour une campagne (`CA-1`, `CA-2`, `CA-5`, `CA-6`, `CA-7`).
   *
   * Sans `campagneId`, **la campagne en cours** est choisie : la plus récente
   * de celles qui sont encore ouvertes, à défaut la plus récente tout court —
   * un manager qui ouvre l'écran en février veut la campagne de janvier, pas
   * celle d'il y a deux ans.
   */
  async file(evaluateurId: string, campagneId?: string): Promise<FileEvaluations> {
    const campagnes = await this.campagnesDe(evaluateurId);
    const campagne =
      (campagneId === undefined
        ? campagneParDefaut(campagnes)
        : campagnes.find((ligne) => ligne.id === campagneId)) ?? null;

    // Une campagne demandée où ce manager n'a rien n'est pas une liste vide :
    // elle n'existe pas pour lui (`CA-4`, même règle que la ligne).
    if (campagneId !== undefined && campagne === null) {
      throw ApiException.notFound('evaluation campaign');
    }

    const evaluations =
      campagne === null ? [] : await this.lignes(evaluateurId, campagne.id, campagne.clotureLe);

    return { campagnes, campagne, evaluations, progression: progressionDe(evaluations) };
  }

  /** Une ligne de la file, pour l'écran de saisie (`HRP-082`). */
  async lire(evaluateurId: string, id: string): Promise<EvaluationLigne> {
    const ligne = await this.prisma.db.evaluation.findFirst({
      // `CA-4` — le filtre est dans le `where`, et non un contrôle après coup :
      // la ligne d'autrui n'est pas lue puis refusée, elle n'est pas lue.
      where: { id, ...ouEvaluationLisible(evaluateurId) },
      select: SELECTION,
    });
    if (!ligne) throw ApiException.notFound('evaluation');

    return projeter(ligne, jour(ligne.campaign.closesOn));
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Les campagnes où ce manager a quelque chose à faire (`CA-5`).
   *
   * Dérivées de **ses** évaluations et non de la liste des campagnes : un
   * manager arrivé après le lancement n'a rien dans une campagne, et la lui
   * proposer l'aurait envoyé sur une liste vide sans explication.
   */
  private async campagnesDe(evaluateurId: string): Promise<CampagneDuManager[]> {
    const lignes = await this.prisma.db.evaluation.findMany({
      where: ouEvaluationLisible(evaluateurId),
      select: {
        campaign: { select: { id: true, name: true, status: true, closesOn: true } },
      },
      distinct: ['campaignId'],
      orderBy: { campaign: { createdAt: 'desc' } },
    });

    return lignes.map((ligne) => ({
      id: ligne.campaign.id,
      nom: ligne.campaign.name,
      statut: STATUT_CAMPAGNE[ligne.campaign.status] ?? 'LANCEE',
      clotureLe: jour(ligne.campaign.closesOn),
    }));
  }

  private async lignes(
    evaluateurId: string,
    campagneId: string,
    echeanceLe: string,
  ): Promise<EvaluationLigne[]> {
    const lignes = await this.prisma.db.evaluation.findMany({
      where: { ...ouEvaluationLisible(evaluateurId), campaignId: campagneId },
      select: SELECTION,
      orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }],
    });

    return lignes.map((ligne) => projeter(ligne, echeanceLe));
  }
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

const SELECTION = {
  id: true,
  status: true,
  submittedAt: true,
  scoreHundredths: true,
  employeeId: true,
  employee: { select: { firstName: true, lastName: true, jobTitle: true } },
  campaign: { select: { closesOn: true } },
} as const;

interface LigneEvaluation {
  id: string;
  status: string;
  submittedAt: Date | null;
  scoreHundredths: number | null;
  employeeId: string;
  employee: { firstName: string; lastName: string; jobTitle: string | null };
  campaign: { closesOn: Date };
}

function projeter(ligne: LigneEvaluation, echeanceLe: string): EvaluationLigne {
  const statut = STATUT_EVALUATION[ligne.status] ?? 'A_FAIRE';

  return {
    id: ligne.id,
    employeId: ligne.employeeId,
    nom: `${ligne.employee.firstName} ${ligne.employee.lastName}`,
    poste: ligne.employee.jobTitle,
    statut,
    echeanceLe,
    soumiseLe: ligne.submittedAt ? ligne.submittedAt.toISOString() : null,
    scoreCentiemes: ligne.scoreHundredths,
    // Le retard est **calculé au serveur** : l'horloge d'un poste mal réglé
    // ne décide de rien (`HRP-046`, même règle).
    enRetard: evaluationEnRetard(statut, echeanceLe, jourCourant()),
  };
}

/**
 * La campagne ouverte par défaut (`CA-5`).
 *
 * La plus récente de celles qui le sont encore ; à défaut, la plus récente
 * tout court — une campagne clôturée reste consultable, c'est l'historique du
 * manager.
 */
function campagneParDefaut(campagnes: readonly CampagneDuManager[]): CampagneDuManager | null {
  return campagnes.find((campagne) => campagne.statut === 'LANCEE') ?? campagnes[0] ?? null;
}

function jour(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}

function jourCourant(): string {
  return new Date().toISOString().slice(0, 10);
}
