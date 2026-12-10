/**
 * La file du manager (HRP-081, `PERF-TEAM-001`, `EXI-PER-03`, `CA-EVA-05`).
 *
 * Point d'entrée du manager dans une campagne : ce qu'il a à faire, où il en
 * est, et ce qui est en retard.
 *
 * **La population n'est jamais un paramètre.** `evaluateur_id` vient de la
 * session, et la spécification du ticket prévoyait `?role=evaluateur` : ce
 * paramètre n'existe pas ici. Un sélecteur de population côté client est un
 * drapeau qu'on inverse un jour (`HRP-047`, `HRP-057`, même arbitrage), et
 * c'est l'endpoint le plus bavard qui serait rendu par défaut. La vue de
 * l'évalué (`RG-EVA-08`, `HRP-086`) et le suivi RH (`HRP-092`) sont deux
 * autres endpoints, avec leurs permissions.
 *
 * **Le retard et la progression sont des fonctions pures.** L'écran les
 * affiche, les tests les éprouvent sur un tableau de cas, et le serveur les
 * applique : trois lectures d'une seule définition.
 */

import { z } from 'zod';
import { type StatutCampagne, type StatutEvaluation } from './campagne.schema';
import type { NoteComplementaire } from './reaffectation';
import { CRITERES_MAX, PONDERATION_TOTALE, type EchelleLue } from './modele.schema';
import type { ScoreCalcule } from './score';
import type { CommentaireEvalue } from './mon-evaluation';

// ---------------------------------------------------------------------------
// Ce qu'une ligne de la file porte — CA-2
// ---------------------------------------------------------------------------

export interface EvaluationLigne {
  id: string;
  /** L'évalué. */
  employeId: string;
  nom: string;
  poste: string | null;
  statut: StatutEvaluation;
  /** La clôture des saisies de la campagne : c'est elle, l'échéance. */
  echeanceLe: string;
  /** `null` tant qu'elle n'est pas soumise (`CA-2`). */
  soumiseLe: string | null;
  /** Score pondéré en **centièmes de point** (`HRP-083`). Entier, jamais flottant. */
  scoreCentiemes: number | null;
  /** Dérivé, jamais stocké (`CA-3`). */
  enRetard: boolean;
}

/** Une campagne, telle que le sélecteur de `CA-5` la montre. */
export interface CampagneDuManager {
  id: string;
  nom: string;
  statut: StatutCampagne;
  clotureLe: string;
}

/**
 * Avancement de la campagne pour ce manager (`CA-7`).
 *
 * Le **pourcentage est en centièmes de pour cent entiers**, comme les
 * pondérations (`HRP-075`) : un flottant ici afficherait « 66.66666666667 % »
 * sur un écran, et deux arrondis différents dans deux composants.
 */
export interface Progression {
  finalisees: number;
  /**
   * `HRP-086`, `CA-6` — celles qu'une clôture a marquées non réalisées.
   *
   * Comptées **à part et non retirées du total** : une campagne de dix
   * évaluations dont deux n'ont pas été faites reste une campagne de dix, et
   * les soustraire aurait affiché 100 % devant un travail qui n'a pas eu
   * lieu — exactement ce que compter les finalisées plutôt que les soumises
   * cherchait déjà à éviter.
   */
  nonRealisees: number;
  /**
   * `HRP-088`, `CA-7` — celles qu'un départ a annulées.
   *
   * Comptées à part **et retirées du total**, à l'inverse des non réalisées,
   * et c'est toute la différence entre les deux statuts : une évaluation non
   * réalisée décrit un travail qui était attendu et n'a pas eu lieu, une
   * évaluation annulée un travail qui n'est **plus** attendu. Laisser la
   * seconde au dénominateur aurait empêché la barre d'un manager d'atteindre
   * 100 % parce que quelqu'un de son équipe a démissionné.
   */
  annulees: number;
  /** Les évaluations encore attendues : annulées déduites. */
  total: number;
  /**
   * Centièmes de pour cent — `10 000` vaut 100 %, comme les pondérations
   * (`PONDERATION_TOTALE`, `HRP-075`). `0` quand il n'y a rien à faire.
   */
  pourcentageCentiemes: number;
}

/**
 * La file entière, **en un appel** (`HRP-069`, même raison) : les campagnes,
 * celle qui est ouverte, ses lignes et l'avancement. Quatre appels auraient
 * permis d'afficher la liste sans sa progression, donc de se croire à jour.
 */
export interface FileEvaluations {
  /** Les campagnes où ce manager a quelque chose, la plus récente d'abord. */
  campagnes: readonly CampagneDuManager[];
  /** Celle qui est affichée. `null` quand il n'y en a aucune (`CA-6`). */
  campagne: CampagneDuManager | null;
  evaluations: readonly EvaluationLigne[];
  progression: Progression;
}

// ---------------------------------------------------------------------------
// Règles — CA-3, CA-7
// ---------------------------------------------------------------------------

/**
 * Les statuts où le manager **a encore la main** — donc ceux qui peuvent être
 * en retard.
 *
 * Une liste déclarée et non « tout sauf soumise » (`HRP-080`, même règle) :
 * une négation aurait signalé en retard un statut ajouté demain sans que
 * personne l'ait décidé.
 */
export const STATUTS_A_RENDRE: readonly StatutEvaluation[] = ['A_FAIRE', 'BROUILLON'];

/**
 * Une évaluation est-elle en retard (`CA-3`) ?
 *
 * **Soumise n'est jamais en retard**, même après l'échéance : le manager a
 * fait sa part, et la finalisation ne dépend plus de lui. Signaler son retard
 * lui reprocherait l'attente d'un autre.
 *
 * L'échéance est **atteinte, pas dépassée** au sens strict : le jour de la
 * clôture, la saisie est encore ouverte (`HRP-046`, même lecture d'une
 * échéance).
 */
export function evaluationEnRetard(
  statut: StatutEvaluation,
  echeanceLe: string,
  aujourdhui: string,
): boolean {
  return STATUTS_A_RENDRE.includes(statut) && echeanceLe < aujourdhui;
}

/**
 * L'avancement (`CA-7`) : **finalisées sur total**.
 *
 * Et non « soumises sur total » : `CA-7` dit finalisées, et c'est la seule
 * fin de parcours — une évaluation soumise peut encore être renvoyée
 * (`HRP-087`). Compter les soumises aurait affiché 100 % devant du travail
 * restant.
 */
export function progressionDe(
  evaluations: readonly Pick<EvaluationLigne, 'statut'>[],
): Progression {
  const annulees = evaluations.filter((evaluation) => evaluation.statut === 'ANNULEE').length;
  const total = evaluations.length - annulees;
  const finalisees = evaluations.filter((evaluation) => evaluation.statut === 'FINALISEE').length;
  const nonRealisees = evaluations.filter(
    (evaluation) => evaluation.statut === 'NON_REALISEE',
  ).length;

  return {
    finalisees,
    nonRealisees,
    annulees,
    total,
    pourcentageCentiemes: total === 0 ? 0 : Math.round((finalisees * PONDERATION_TOTALE) / total),
  };
}

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

/**
 * Le seul sélecteur accepté : **une campagne**, et rien d'autre.
 *
 * `.strict()` refuse tout autre paramètre plutôt que de l'ignorer
 * (`HRP-072`, même règle) — un `?evaluateurId=` qui passerait inaperçu est
 * exactement ce que `CA-4` interdit.
 */
export const fileEvaluationsQuerySchema = z.object({ campagneId: z.uuid().optional() }).strict();

export type FileEvaluationsQuery = z.infer<typeof fileEvaluationsQuerySchema>;

// ---------------------------------------------------------------------------
// Le score et son détail — HRP-083
// ---------------------------------------------------------------------------

/**
 * Le score d'une évaluation, tel que l'API le rend (HRP-083, `CA-2`).
 *
 * C'est `ScoreCalcule` **plus de quoi se relire seul** : la version de la
 * grille qui l'a produit, et la date à laquelle il a été figé. Rendre le
 * score sans sa version obligerait l'écran à aller la chercher, et à dire
 * « sur la grille actuelle » devant un chiffre calculé sur une autre.
 */
export interface ScoreEvaluation extends ScoreCalcule {
  evaluationId: string;
  /** La version de grille figée sur l'évaluation (`HRP-078`). */
  modele: { id: string; nom: string; version: number };
  /**
   * Date du dernier calcul **enregistré**, `null` tant qu'aucun ne l'a été.
   *
   * Le score, lui, est toujours rendu : l'endpoint recalcule à la lecture,
   * ce qui sert l'aperçu en direct de la saisie (`HRP-082`, `CA-1`) autant
   * que le recalcul d'une évaluation ancienne (`CA-3`).
   */
  calculeLe: string | null;
  /**
   * `HRP-135`, `CA-4`, `CA-5` — le score a été **ajusté en calibration**
   * pour ce cycle de soumission. `scoreCentiemes` et `pourcentageDixiemes`
   * portent alors le score **retenu**, et le calcul de la grille voyage ici,
   * à côté : ce qui nuance un chiffre voyage avec lui (`HRP-084`). Absent
   * ou `null` sans ajustement.
   */
  calibration?: { calculeCentiemes: number | null; ajusteLe: string } | null;
}

// ---------------------------------------------------------------------------
// La saisie — HRP-082, PERF-REV-001
// ---------------------------------------------------------------------------

/** Codes de refus portés par `details[].rule` (`HRP-061`, même convention). */
export const REFUS_EVALUATION = {
  /** `CA-8` — quelqu'un a enregistré entre temps : rien n'est écrasé. */
  CONFLIT_VERSION: 'evaluation-conflit',
  /** `CA-5` — soumise ou finalisée : la saisie est close. */
  EVALUATION_VERROUILLEE: 'evaluation-verrouillee',
  /** `CA-6` — la campagne est close ; une prolongation se demande aux RH. */
  CAMPAGNE_CLOSE: 'evaluation-campagne-close',
  /** `CA-3` — un critère obligatoire n'est pas noté. */
  CRITERE_MANQUANT: 'evaluation-critere-manquant',
  /** Le critère noté n'appartient pas à la grille de cette évaluation. */
  CRITERE_INCONNU: 'evaluation-critere-inconnu',
  /** `HRP-084`, `CA-3` — la grille n'autorise pas d'écarter ce critère. */
  EXCLUSION_NON_AUTORISEE: 'evaluation-exclusion-non-autorisee',
  /** `HRP-084`, `CA-2` — écarter un critère se justifie. */
  JUSTIFICATION_REQUISE: 'evaluation-justification-requise',
  /** `HRP-084`, `CA-4` — trop de poids écartés : le score ne mesure plus rien. */
  BASE_NON_SIGNIFICATIVE: 'evaluation-base-non-significative',
  /** `HRP-085`, `RG-EVA-02` — personne ne saisit l'évaluation qui le concerne. */
  AUTO_EVALUATION: 'evaluation-auto-evaluation',
  /** `HRP-086`, `CA-3` — on ne finalise que ce que le manager a rendu. */
  EVALUATION_NON_SOUMISE: 'evaluation-non-soumise',
  /**
   * `HRP-086`, `CA-1` — l'évaluation est déjà arrêtée.
   *
   * Distinct de `EVALUATION_VERROUILLEE`, qui ferme la **saisie** : ici
   * c'est la finalisation elle-même qui n'a plus d'objet, et la correction
   * n'est pas « demandez une réouverture pour saisir » mais « c'est déjà
   * fait ».
   */
  EVALUATION_DEJA_ARRETEE: 'evaluation-deja-arretee',
  /**
   * `HRP-087`, `CA-3` — il n'y a rien à rouvrir.
   *
   * Distinct de `EVALUATION_DEJA_ARRETEE`, son symétrique : là, le geste
   * avait déjà eu lieu ; ici, il n'a jamais eu lieu — l'évaluation est encore
   * à faire ou en brouillon, et c'est la saisie qu'on cherche, pas une
   * réouverture.
   */
  REOUVERTURE_SANS_OBJET: 'evaluation-reouverture-sans-objet',
  /**
   * `HRP-087`, `CA-7` — l'impact de la réouverture n'a pas été confirmé.
   *
   * **409 et non 422** : la demande est bien formée, c'est la situation qui
   * s'y oppose (`HRP-061`, même règle). Le refus porte le nombre de
   * recommandations de prime concernées — « il y a un impact » ferait aller
   * le chercher ailleurs.
   */
  IMPACT_NON_CONFIRME: 'evaluation-impact-non-confirme',
  /**
   * `HRP-088`, `CA-2` — la note complémentaire n'a pas d'objet ici.
   *
   * Distinct de `EVALUATION_VERROUILLEE` : la saisie n'est pas en cause. Une
   * évaluation qu'on n'a pas encore rendue se **reprend** (elle a été
   * réaffectée), une évaluation arrêtée ne s'annote plus — et les deux
   * corrections n'ont rien à voir.
   */
  NOTE_SANS_OBJET: 'evaluation-note-sans-objet',
  /**
   * `HRP-088`, `CA-7` — l'évalué a quitté l'entreprise.
   *
   * Distinct de `EVALUATION_VERROUILLEE` : les deux ferment la saisie, mais
   * l'une se lève par une réouverture et l'autre ne se lève pas. Dire
   * « demandez une réouverture » devant une évaluation annulée enverrait
   * écrire aux RH pour rien (`HRP-070`, même règle sur deux motifs plutôt
   * qu'un).
   */
  EVALUATION_ANNULEE: 'evaluation-annulee',
} as const;

/**
 * Pourquoi la saisie est fermée (`CA-5`, `CA-6`).
 *
 * **Trois motifs et non un booléen**, comme `HRP-070` distinguait
 * `RESERVE_RH` de `NON_OUVERT` : « vous avez déjà soumis » se corrige en
 * demandant une réouverture aux RH, « la campagne est close » en demandant
 * une prolongation, et « elle est finalisée » ne se corrige plus du tout.
 * Les confondre ferait écrire aux RH pour demander la mauvaise chose.
 */
export const MOTIFS_SAISIE_FERMEE = [
  'SOUMISE',
  'FINALISEE',
  'NON_REALISEE',
  /**
   * `HRP-088`, `CA-7` — l'évalué a quitté l'entreprise.
   *
   * Son **propre** motif, et non « finalisée » ni « campagne close » : le
   * geste qui manque n'est ni une réouverture ni une prolongation, il n'y en
   * a aucun, et le dire évite d'écrire aux RH pour rien (`HRP-070`, même
   * raison de distinguer deux motifs plutôt que d'en garder un).
   */
  'ANNULEE',
  'CAMPAGNE_CLOSE',
] as const;

export type MotifSaisieFermee = (typeof MOTIFS_SAISIE_FERMEE)[number];

export interface EtatSaisie {
  modifiable: boolean;
  motif: MotifSaisieFermee | null;
}

/**
 * La saisie est-elle ouverte, et sinon pourquoi (`CA-5`, `CA-6`) ?
 *
 * **Fonction pure**, partagée par l'écran et par le serveur : l'écran ferme
 * les champs, le serveur refuse l'écriture, et une case ouverte à l'écran est
 * une case que le serveur accepte (`HRP-070`, même engagement).
 *
 * L'ordre des causes est déclaré : le **statut de l'évaluation** prime sur
 * celui de la campagne — une évaluation déjà soumise reste soumise quand la
 * campagne se prolonge, et annoncer « la campagne est close » devant une
 * évaluation qu'on a rendue à l'heure serait faux.
 *
 * La **prolongation accordée par les RH** de `CA-6` n'est pas un mécanisme de
 * plus : c'est la date de clôture de la campagne, que `HRP-078` laisse
 * modifiable sur une campagne lancée précisément pour cela. Un drapeau
 * « prolongation » aurait créé une seconde vérité sur la date limite.
 */
export function etatSaisie(
  statut: StatutEvaluation,
  campagne: { statut: StatutCampagne; clotureLe: string },
  aujourdhui: string,
): EtatSaisie {
  if (statut === 'FINALISEE') return { modifiable: false, motif: 'FINALISEE' };
  // `HRP-086`, `CA-6` — la campagne s'est close sans que rien soit rendu. Le
  // motif est **le sien** et non « campagne close » : les deux sont vrais,
  // mais l'un décrit la campagne et l'autre ce qu'il est advenu de cette
  // évaluation-là, qui est ce qu'on vient lire.
  if (statut === 'NON_REALISEE') return { modifiable: false, motif: 'NON_REALISEE' };
  // `HRP-088`, `CA-7` — l'évalué est parti. Placé **avant** la campagne
  // close, comme les autres statuts : ce qui est advenu de cette
  // évaluation-là prime sur l'état de la campagne.
  if (statut === 'ANNULEE') return { modifiable: false, motif: 'ANNULEE' };
  if (statut === 'SOUMISE') return { modifiable: false, motif: 'SOUMISE' };
  // L'échéance est **atteinte, pas dépassée** (`HRP-046`, `HRP-081`) : le jour
  // de la clôture, la saisie est encore ouverte.
  if (campagne.statut !== 'LANCEE' || campagne.clotureLe < aujourdhui) {
    return { modifiable: false, motif: 'CAMPAGNE_CLOSE' };
  }
  return { modifiable: true, motif: null };
}

/** Un critère de la grille, tel que le formulaire le reçoit. */
export interface CritereSaisie {
  id: string;
  libelle: string;
  consigne: string | null;
  ponderation: number;
  ordre: number;
  obligatoire: boolean;
  /** `HRP-084` — la grille autorise-t-elle d'écarter ce critère ? */
  exclusionAutorisee: boolean;
  /** La note posée, en demi-points entiers ; `null` tant que rien n'est saisi. */
  note: number | null;
  commentaire: string | null;
  /** `HRP-084` — le critère est sans objet pour cette personne. */
  nonApplicable: boolean;
  /** `CA-2` — obligatoire dès que le critère est écarté. */
  justification: string | null;
}

/**
 * L'évaluation complète, telle que `PERF-REV-001` l'affiche (`HRP-082`).
 *
 * **Un appel, pas cinq** (`HRP-069`, `HRP-081`) : l'évalué, la campagne, la
 * grille, la saisie en cours et le score arrivent ensemble. Le score en
 * particulier vient **du serveur** (`HRP-083`) et n'est pas recalculé à
 * l'écran : un second calcul serait le premier lu et le second à décider.
 */
export interface FicheEvaluation {
  id: string;
  statut: StatutEvaluation;
  /** `CA-8` — à renvoyer à chaque écriture. */
  version: number;
  employe: { id: string; nom: string; poste: string | null; departement: string | null };
  campagne: {
    id: string;
    nom: string;
    statut: StatutCampagne;
    clotureLe: string;
    periodeDebut: string;
    periodeFin: string;
  };
  echelle: EchelleLue;
  criteres: readonly CritereSaisie[];
  pointsForts: string | null;
  axesAmelioration: string | null;
  soumiseLe: string | null;
  enRetard: boolean;
  saisie: EtatSaisie;
  score: ScoreEvaluation;
  /**
   * `HRP-088`, `CA-3` — l'auteur du brouillon, quand ce n'est pas le lecteur.
   *
   * `null` dans le cas ordinaire : nommer un auteur sur sa propre saisie
   * n'apprendrait rien et ferait croire à une reprise. Il n'apparaît donc
   * que là où `CA-3` l'exige — une évaluation reprise d'un prédécesseur.
   */
  brouillonDe: { id: string; nom: string } | null;
  /**
   * `HRP-089`, `RG-EVA-09` — l'évaluateur figé, **toujours rendu**.
   *
   * La règle dit « toujours visible des personnes ayant accès à
   * l'évaluation », et le lecteur de cet écran n'est plus seulement
   * l'évaluateur : `HRP-088` y a fait entrer le successeur, qui lit une copie
   * qu'il n'a pas écrite. Lui laisser deviner de qui elle est aurait fait du
   * brouillon repris le seul endroit où le nom apparaît, c'est-à-dire aucun
   * endroit une fois la copie rendue.
   *
   * Aucune permission ne la conditionne — c'est une **forme** (`HRP-072`), et
   * `null` seulement quand il n'y a réellement personne (`HRP-088`, `CA-5`).
   */
  evaluateur: { id: string; nom: string } | null;
  /** `HRP-088`, `CA-6` — les notes des successeurs, les plus anciennes d'abord. */
  notes: readonly NoteComplementaire[];
  /**
   * `HRP-088`, `CA-2` — le lecteur peut-il en ajouter une ?
   *
   * Calculé **au serveur** par la même fonction qui refuse l'écriture
   * (`verdictNote`) : une case ouverte à l'écran est une case que le serveur
   * accepte (`HRP-070`, `HRP-082`, même engagement).
   */
  peutAnnoter: boolean;
  /**
   * `HRP-090`, `CA-6` — ce que l'évalué a répondu, s'il a répondu.
   *
   * **Sur l'écran de l'évaluateur et non seulement sur celui des RH** : la
   * règle dit « visible du manager et des RH », et un désaccord qu'on ne
   * peut lire que dans la console RH n'est pas visible du manager. Les
   * commentaires sont **en lecture seule** ici — c'est la parole d'un
   * autre, et aucun geste de cet écran ne la touche.
   */
  commentairesEvalue: readonly CommentaireEvalue[];
}

export const COMMENTAIRE_CRITERE_MAX = 2_000;
/** `HRP-084`, `CA-2` — « n/a » n'est pas une justification (`HRP-021`, `HRP-062`). */
export const JUSTIFICATION_MIN = 10;
export const SYNTHESE_MAX = 4_000;

/**
 * Enregistrement d'un brouillon (`CA-2`).
 *
 * **Les réponses se fusionnent, elles ne se réécrivent pas** (`HRP-039`,
 * même règle) : l'enregistrement part aussi à la **perte de focus d'un
 * champ**, et il n'envoie alors que ce champ. Exiger le formulaire entier
 * aurait fait d'une sauvegarde partielle un effacement.
 *
 * Une clé **absente** ne change rien ; une note à `null` efface la note. Les
 * deux cas se distinguent, sans quoi on ne pourrait jamais retirer une note
 * posée par erreur.
 */
export const brouillonEvaluationSchema = z
  .object({
    /** `CA-8` — la version lue. Le serveur refuse si elle a bougé. */
    version: z.int().min(0),
    reponses: z
      .array(
        z
          .object({
            critereId: z.uuid(),
            /** Note **en demi-points entiers** (`HRP-075`). */
            note: z.int().min(0).max(200).nullable().optional(),
            commentaire: z.string().trim().max(COMMENTAIRE_CRITERE_MAX).nullable().optional(),
            /** `HRP-084` — écarter le critère comme sans objet. */
            nonApplicable: z.boolean().optional(),
            /**
             * `CA-2` — la justification. Dix caractères au moins, comme un
             * motif de refus de congé (`HRP-062`) : « n/a » n'explique rien,
             * et c'est à l'entretien qu'on la relit.
             */
            justification: z
              .string()
              .trim()
              .min(JUSTIFICATION_MIN)
              .max(COMMENTAIRE_CRITERE_MAX)
              .nullable()
              .optional(),
          })
          .strict(),
      )
      .max(CRITERES_MAX)
      .optional(),
    pointsForts: z.string().trim().max(SYNTHESE_MAX).nullable().optional(),
    axesAmelioration: z.string().trim().max(SYNTHESE_MAX).nullable().optional(),
  })
  .strict();

export type BrouillonEvaluationInput = z.infer<typeof brouillonEvaluationSchema>;

/**
 * Soumission (`CA-4`).
 *
 * Elle porte la **version** elle aussi : soumettre ce qu'on n'a pas sous les
 * yeux est exactement le geste que `CA-8` cherche à empêcher.
 */
export const soumettreEvaluationSchema = z.object({ version: z.int().min(0) }).strict();

export type SoumettreEvaluationInput = z.infer<typeof soumettreEvaluationSchema>;
