/**
 * Détail d'une évaluation, vue RH (HRP-089, `PERF-REV-002`, `RG-EVA-09`).
 *
 * Six décisions portent ce fichier.
 *
 * **Renvoyer n'est pas un geste de plus.** `HRP-087` avait déjà posé le pas
 * en arrière `SOUMISE → BROUILLON`, en notant que le message de lecture
 * seule de `HRP-082` disait « demandez une réouverture » devant une
 * évaluation soumise. Renvoyer au manager **est** ce pas-là ; ce qui change
 * n'est pas l'écriture mais le **nom** qu'on lui donne, et ce nom se lit sur
 * le statut de départ (`gestePasEnArriere`). Un second chemin d'écriture
 * aurait fini par ne plus verrouiller dans le même ordre ni auditer de la
 * même façon (`HRP-062`, `HRP-086`, même engagement).
 *
 * **L'identité de l'évaluateur est une forme, pas une permission**
 * (`RG-EVA-09`, `HRP-072`, même arbitrage). Elle n'est conditionnée par
 * rien : il n'existe aucun chemin où le détail se rende sans elle, et c'est
 * ce qui fait tenir « toujours visible » autrement que par une consigne de
 * relecture. Elle est `null` dans un seul cas — l'évaluation dont le manager
 * a été retiré (`HRP-088`, `CA-5`) —, et ce `null` est un fait, pas un
 * masquage.
 *
 * **La distribution situe, elle ne juge pas** (`CA-2`). Les signaux sont une
 * **liste déclarée** (`HRP-080`) et aucun ne bloque quoi que ce soit : un
 * manager qui met 5 à tout le monde peut avoir une excellente équipe, et
 * faire de l'indicateur un refus aurait transformé un instrument de lecture
 * en politique de notation — ce que `HRP-135` (calibration) tranchera, pas
 * ce ticket. Ils ne sont émis qu'à partir de `EFFECTIF_MIN_SIGNAL`
 * évaluations : sur deux copies, « étendue nulle » ne décrit rien.
 *
 * **Les scores antérieurs voyagent avec leur échelle** (`CA-7`). Une
 * campagne de 2026 notée sur 5 et une de 2027 notée sur 10 donnent « 4 » et
 * « 4 » qui ne veulent pas dire la même chose ; comparer sans le dire
 * reviendrait à présenter deux grilles comme une seule (`HRP-084`, même
 * règle sur la base de calcul qui voyage). Le pourcentage est **déduit du
 * score publié** (`HRP-083`) et non recalculé, pour qu'il se vérifie à la
 * main.
 *
 * **Les actions viennent du serveur** (`HRP-069`, `CA-4`) : une règle
 * rejouée à l'écran serait la première lue et la seconde à décider. Et
 * **une liste vide a un motif** — un écran sans bouton et sans un mot se lit
 * comme une panne.
 *
 * **L'arithmétique reste entière** (`HRP-083`) : médianes et longueurs se
 * calculent en centièmes de point et en caractères, et la médiane d'un
 * effectif pair s'arrondit **moitié vers le haut**, comme le score — c'est
 * ainsi que recompte la personne qui conteste.
 */

import type { StatutEvaluation } from './campagne.schema';
import type { CritereSaisie, ScoreEvaluation } from './evaluation.schema';
import type { EchelleLue } from './modele.schema';
import type { Entretien } from './entretien';
import type { CommentaireEvalue } from './mon-evaluation';
import type { NoteComplementaire } from './reaffectation';

// ---------------------------------------------------------------------------
// Le pas en arrière, nommé par son départ — CA-3, CA-4
// ---------------------------------------------------------------------------

/**
 * Les deux noms d'un même pas en arrière (`CA-3`, `CA-4`).
 *
 * - `RENVOYER` — rendre sa copie au manager : l'évaluation était **soumise**,
 *   les RH la relisent et demandent un complément ;
 * - `ROUVRIR` — défaire un acte déjà arrêté : finalisée, ou non réalisée sur
 *   une campagne close.
 *
 * Le nom se **lit sur le statut de départ** et ne se choisit pas : un
 * paramètre `geste` aurait permis d'appeler « renvoi » ce qui défait une
 * finalisation, c'est-à-dire de ranger sous un mot anodin la seule exception
 * au verrou de `RG-EVA-06`.
 */
export const GESTES_PAS_EN_ARRIERE = ['RENVOYER', 'ROUVRIR'] as const;

export type GestePasEnArriere = (typeof GESTES_PAS_EN_ARRIERE)[number];

/**
 * Table **totale** sur les statuts et **déclarée**, non déduite (`HRP-080`) :
 * les deux noms ne se calculent pas l'un de l'autre. Elle s'accorde avec
 * `REOUVERTURES` statut par statut — là où `HRP-087` ne voit rien à défaire,
 * il n'y a pas de geste à nommer —, et un test tient les deux tables face à
 * face plutôt que de les dériver, pour qu'ajouter un statut demande les deux
 * décisions.
 */
export const GESTE_PAS_EN_ARRIERE_PAR_STATUT: Readonly<
  Record<StatutEvaluation, GestePasEnArriere | null>
> = {
  A_FAIRE: null,
  BROUILLON: null,
  SOUMISE: 'RENVOYER',
  FINALISEE: 'ROUVRIR',
  NON_REALISEE: 'ROUVRIR',
  ANNULEE: null,
};

export function gestePasEnArriere(statut: StatutEvaluation): GestePasEnArriere | null {
  return GESTE_PAS_EN_ARRIERE_PAR_STATUT[statut];
}

// ---------------------------------------------------------------------------
// Les actions de l'écran — CA-3, CA-4, CA-5
// ---------------------------------------------------------------------------

export const ACTIONS_EVALUATION = ['FINALISER', 'RENVOYER', 'ROUVRIR'] as const;

export type ActionEvaluation = (typeof ACTIONS_EVALUATION)[number];

/**
 * Pourquoi il n'y a rien à faire ici.
 *
 * **Deux motifs et non un écran muet** (`HRP-070`, même règle) : « le manager
 * n'a pas encore rendu » s'attend, « l'évalué est parti » ne se corrige pas.
 */
export const MOTIFS_AUCUNE_ACTION = ['NON_SOUMISE', 'ANNULEE'] as const;

export type MotifAucuneAction = (typeof MOTIFS_AUCUNE_ACTION)[number];

export interface ActionsEvaluation {
  actions: readonly ActionEvaluation[];
  /** `null` dès qu'il reste une action : un motif sans refus ferait croire à un blocage. */
  motif: MotifAucuneAction | null;
}

/**
 * Ce que les RH peuvent faire, selon le seul statut (`CA-3`, `CA-4`).
 *
 * **Fonction pure et totale**, éprouvée sans base. Elle ne connaît ni rôle ni
 * session : le droit est tenu par les permissions que les routes déclarent
 * (`performance.evaluation.finaliser`, `…rouvrir`), et le mélanger ici aurait
 * fait deux endroits où se tromper. `CA-5` en découle sans code : le manager
 * n'atteint pas cet écran, et ses permissions ne portent aucune de ces
 * actions.
 */
export function actionsPourStatut(statut: StatutEvaluation): ActionsEvaluation {
  const geste = gestePasEnArriere(statut);

  if (statut === 'SOUMISE') return { actions: ['FINALISER', 'RENVOYER'], motif: null };
  if (geste !== null) return { actions: [geste], motif: null };

  return { actions: [], motif: statut === 'ANNULEE' ? 'ANNULEE' : 'NON_SOUMISE' };
}

// ---------------------------------------------------------------------------
// La distribution — CA-2
// ---------------------------------------------------------------------------

/**
 * Le nombre d'évaluations à partir duquel un signal décrit quelque chose.
 *
 * **Une constante et non un réglage** (`HRP-046`, `HRP-065`, `HRP-079`) :
 * aucun critère ne demandait un seuil par entreprise, et une table sans écran
 * est une promesse vide. Trois copies : sur deux, « tous les scores sont
 * identiques » est une coïncidence ordinaire.
 */
export const EFFECTIF_MIN_SIGNAL = 3;

/**
 * En deçà, un commentaire ne dit rien de plus que la note.
 *
 * Mesuré sur la **médiane** et non sur la moyenne : un seul commentaire long
 * ne doit pas effacer dix lignes vides.
 */
export const COMMENTAIRE_COURT_MAX = 80;

/**
 * Ce qu'on remarque sur la notation d'un évaluateur (`CA-2`).
 *
 * **Une liste déclarée, et rien de bloquant.** Chacun décrit un fait
 * vérifiable, pas un jugement : c'est à la personne qui relit d'en tirer une
 * conclusion, et l'outil n'en tire aucune.
 */
export const SIGNAUX_NOTATION = [
  /** Tous les scores sont le même : la grille n'a rien distingué. */
  'ETENDUE_NULLE',
  /** Aucune copie ne porte le moindre commentaire. */
  'COMMENTAIRES_ABSENTS',
  /** Des commentaires, mais trop courts pour expliquer une note. */
  'COMMENTAIRES_COURTS',
] as const;

export type SignalNotation = (typeof SIGNAUX_NOTATION)[number];

/** Une copie de l'évaluateur, réduite à ce que la distribution lit. */
export interface LigneNotation {
  evaluationId: string;
  /** Score figé, en centièmes de point ; `null` si rien n'a été arrêté. */
  scoreCentiemes: number | null;
  /** Somme des longueurs des commentaires de critères et de la synthèse. */
  longueurCommentaires: number;
}

/** Une barre de l'histogramme : un point entier de l'échelle. */
export interface TrancheDistribution {
  point: number;
  effectif: number;
}

export interface DistributionEvaluateur {
  /** Copies **notées** de cet évaluateur sur cette campagne, celle-ci comprise. */
  effectif: number;
  tranches: readonly TrancheDistribution[];
  medianeCentiemes: number | null;
  minCentiemes: number | null;
  maxCentiemes: number | null;
  /** La tranche où tombe l'évaluation regardée — `null` si elle n'a pas de score. */
  trancheCourante: number | null;
  signaux: readonly SignalNotation[];
}

/**
 * Situe une évaluation parmi celles que son évaluateur a rendues (`CA-2`).
 *
 * **Fonction pure**, éprouvée sur des tableaux : « comment ce manager
 * note-t-il ? » est une question de lecture, pas de requête. Les tranches
 * couvrent **toute l'échelle**, vides comprises — un histogramme qui saute
 * les barres vides montre une distribution resserrée comme une distribution
 * étalée.
 *
 * Une copie sans score ne compte pas dans l'effectif : elle n'a rien à
 * situer. Elle n'est pas pour autant une absence de commentaire — les
 * signaux de commentaires se lisent sur les copies **notées**, pour que le
 * même effectif porte tous les chiffres.
 */
export function composerDistribution(
  lignes: readonly LigneNotation[],
  echelle: { minimum: number; maximum: number },
  evaluationCourante: string,
): DistributionEvaluateur {
  const notees = lignes.filter(
    (ligne): ligne is LigneNotation & { scoreCentiemes: number } => ligne.scoreCentiemes !== null,
  );
  const scores = notees.map((ligne) => ligne.scoreCentiemes).sort((a, b) => a - b);

  const tranches: TrancheDistribution[] = [];
  for (let point = Math.floor(echelle.minimum); point <= Math.floor(echelle.maximum); point += 1) {
    tranches.push({ point, effectif: 0 });
  }

  for (const score of scores) {
    const tranche = tranches.find((candidate) => candidate.point === trancheDe(score, echelle));
    if (tranche) tranche.effectif += 1;
  }

  const courante = notees.find((ligne) => ligne.evaluationId === evaluationCourante);

  return {
    effectif: notees.length,
    tranches,
    medianeCentiemes: mediane(scores),
    minCentiemes: scores[0] ?? null,
    maxCentiemes: scores[scores.length - 1] ?? null,
    trancheCourante: courante ? trancheDe(courante.scoreCentiemes, echelle) : null,
    signaux: signauxDe(notees, scores),
  };
}

/**
 * La tranche d'un score : son point entier, **borné à l'échelle**.
 *
 * `[p, p+1[` pour chaque point, le dernier incluant son maximum — sans quoi
 * un 5,00 sur 5 ouvrirait une sixième barre.
 */
function trancheDe(scoreCentiemes: number, echelle: { minimum: number; maximum: number }): number {
  const point = Math.floor(scoreCentiemes / 100);
  return Math.min(Math.max(point, Math.floor(echelle.minimum)), Math.floor(echelle.maximum));
}

/**
 * La médiane, en **arithmétique entière** (`HRP-083`).
 *
 * Effectif pair : la moyenne des deux valeurs centrales, arrondie **moitié
 * vers le haut** — le même mode que le score publié, parce que c'est ainsi
 * que recompte la personne qui vérifie.
 */
function mediane(scoresTries: readonly number[]): number | null {
  if (scoresTries.length === 0) return null;

  const milieu = scoresTries.length >> 1;
  if (scoresTries.length % 2 === 1) return scoresTries[milieu] as number;

  const bas = scoresTries[milieu - 1] as number;
  const haut = scoresTries[milieu] as number;
  return Math.floor((bas + haut + 1) / 2);
}

function signauxDe(
  notees: readonly LigneNotation[],
  scoresTries: readonly number[],
): readonly SignalNotation[] {
  // En deçà du seuil, aucun signal : trois copies est le minimum à partir
  // duquel « il note tout le monde pareil » décrit une habitude et non un
  // hasard.
  if (notees.length < EFFECTIF_MIN_SIGNAL) return [];

  const signaux: SignalNotation[] = [];

  const minimum = scoresTries[0] as number;
  const maximum = scoresTries[scoresTries.length - 1] as number;
  if (minimum === maximum) signaux.push('ETENDUE_NULLE');

  const longueurs = notees.map((ligne) => ligne.longueurCommentaires).sort((a, b) => a - b);
  if (longueurs.every((longueur) => longueur === 0)) {
    signaux.push('COMMENTAIRES_ABSENTS');
  } else if ((mediane(longueurs) ?? 0) <= COMMENTAIRE_COURT_MAX) {
    // **Exclusif de `COMMENTAIRES_ABSENTS`** : « rien du tout » et « trop
    // court » appellent la même conversation, et les afficher ensemble
    // ferait lire deux fois le même fait.
    signaux.push('COMMENTAIRES_COURTS');
  }

  return signaux;
}

// ---------------------------------------------------------------------------
// Les périodes précédentes — CA-7
// ---------------------------------------------------------------------------

/**
 * Un score arrêté sur une campagne précédente (`CA-7`).
 *
 * **L'échelle voyage avec le chiffre** : « 4 » sur une grille notée sur 5 et
 * « 4 » sur une grille notée sur 10 sont deux faits différents, et les poser
 * côte à côte sans le dire serait présenter deux grilles comme une seule
 * (`HRP-084`, même règle sur la base de calcul). Le pourcentage, lui, se
 * compare — il est **déduit du score publié** (`HRP-083`) et non recalculé
 * depuis la somme exacte, pour qu'il se vérifie à la main.
 *
 * **Finalisées seulement** : un score provisoire n'est pas un historique, et
 * `RG-EVA-08` ne rend lisible que ce qui est arrêté.
 */
export interface ScoreAnterieur {
  evaluationId: string;
  campagneId: string;
  campagne: string;
  /** Fin de la période évaluée : c'est elle qui ordonne, pas la date de clôture. */
  periodeFin: string;
  scoreCentiemes: number;
  echelleMaximum: number;
  pourcentageDixiemes: number;
}

// ---------------------------------------------------------------------------
// Le contrat de sortie
// ---------------------------------------------------------------------------

/**
 * L'évaluation telle que `PERF-REV-002` l'affiche (`CA-1`).
 *
 * **Un appel, pas quatre** (`HRP-069`, `HRP-081`, `HRP-087`) : la copie, le
 * score et son détail, la distribution, l'historique et les actions arrivent
 * ensemble, parce qu'on les lit ensemble pour décider. Quatre appels auraient
 * permis d'afficher le bouton « Finaliser » avant la distribution, c'est-à-dire
 * de décider sans ce qui sert à décider.
 */
export interface DetailEvaluation {
  id: string;
  statut: StatutEvaluation;
  employe: { id: string; nom: string; poste: string | null; departement: string | null };
  campagne: {
    id: string;
    nom: string;
    periodeDebut: string;
    periodeFin: string;
    clotureLe: string;
  };
  /**
   * `RG-EVA-09` — **toujours là.** Aucune permission ne la conditionne, et
   * aucune projection ne la retire : c'est une forme, pas un filtre
   * (`HRP-072`). `null` seulement quand il n'y a réellement personne
   * (`HRP-088`, `CA-5`).
   */
  evaluateur: { id: string; nom: string } | null;
  echelle: EchelleLue;
  criteres: readonly CritereSaisie[];
  pointsForts: string | null;
  axesAmelioration: string | null;
  soumiseLe: string | null;
  finaliseeLe: string | null;
  score: ScoreEvaluation;
  /** `HRP-088`, `CA-6` — les notes des successeurs, lues avant de finaliser. */
  notes: readonly NoteComplementaire[];
  /** `HRP-090`, `CA-6` — la réponse de l'évalué, s'il en a donné une. */
  commentairesEvalue: readonly CommentaireEvalue[];
  /**
   * `HRP-091`, `CA-2` — l'entretien, tel que les RH le relisent.
   *
   * **Il voyage avec le détail et non par son propre endpoint** : celui de
   * `PERF-MTG-001` se gouverne par la **relation** au dossier
   * (`verdictEntretien`), et un contrôleur RH n'en a aucune — il lirait
   * **404**. La supervision est une autre population (`HRP-089`), et c'est
   * sa permission qui ouvre cette lecture, pas une relation inventée.
   */
  entretien: Entretien | null;
  distribution: DistributionEvaluateur;
  historique: readonly ScoreAnterieur[];
  actions: ActionsEvaluation;
}
