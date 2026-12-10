import { z } from 'zod';
import type { EchelleLue } from './modele.schema';
import type { StatutEvaluation } from './campagne.schema';
import type { CritereSaisie, ScoreEvaluation } from './evaluation.schema';

/**
 * Mon évaluation, vue de l'évalué (HRP-090, `PERF-ME-001`, `RG-EVA-08`).
 *
 * Six décisions portent ce fichier.
 *
 * **`RG-EVA-08` est une forme, pas un filtre** (`HRP-072`, `HRP-087`, même
 * arbitrage). Une évaluation indisponible n'est pas une évaluation dont on
 * aurait vidé les champs : c'est **un autre type**, `MonEvaluationFermee`,
 * qui n'a aucun champ où mettre une note, un commentaire ou un score. La
 * projection ne peut donc pas les rendre même en les recevant, là où un
 * objet optionnel qu'on aurait pris soin de ne pas remplir aurait fini
 * rempli « parce qu'il est là ». `TST-019` devient une impossibilité de
 * structure plutôt qu'une consigne de relecture.
 *
 * **Trois motifs de fermeture et non un.** « Pas encore finalisée », « la
 * campagne ne les publie pas » et « elle n'aura pas de suite » n'appellent
 * ni la même attente ni le même interlocuteur : la première se corrige
 * toute seule, la deuxième est une politique d'entreprise, la troisième
 * n'ouvre aucune porte. Les confondre en « non consultable » aurait fait
 * écrire aux RH pour demander ce qui arrive demain (`HRP-070`, qui a
 * distingué `RESERVE_RH` de `NON_OUVERT` pour la même raison).
 *
 * **Le motif est lu dans une table indexée par le statut** (`HRP-080`,
 * `HRP-088`), totale et non une négation : « tout ce qui n'est pas finalisé
 * attend la finalisation » aurait décrit une évaluation annulée comme un
 * travail en cours, et aurait classé d'office tout statut ajouté demain.
 * La politique de campagne ne s'applique **qu'au-delà** de cette table :
 * elle décide de publier ce qui est arrêté, pas de masquer ce qui n'existe
 * pas encore.
 *
 * **La prise de connaissance vaut pour un cycle de finalisation, et ce
 * cycle est la date de finalisation elle-même** (`CA-7`). `HRP-087` a posé
 * que rouvrir **efface** `finalizedAt` ; une nouvelle finalisation en pose
 * donc une nouvelle, et la prise de connaissance de l'ancienne cesse d'être
 * à jour sans qu'aucun compteur n'ait à être tenu ni remis à zéro. Un
 * drapeau « déjà vue » aurait créé l'endroit où l'on oublie de le rabattre.
 *
 * **L'accusé de lecture n'est pas un accord, et la nuance est juridique.**
 * Elle ne tient pas dans un commentaire : les libellés de cet écran sont
 * passés au crible de `MOTS_INTERDITS_ACCORD` par un test qui se vérifie
 * lui-même, parce qu'une phrase se réécrit sans qu'on y pense et que c'est
 * celle-là que l'on produira au litige.
 *
 * **Le commentaire de l'évalué est une pièce, pas un champ.** Il est
 * horodaté, rattaché au cycle qu'il commente, et **en ajout seul** comme la
 * note complémentaire du successeur (`HRP-088`) : un désaccord que son
 * auteur peut réécrire après coup, ou que l'évaluation suivante écraserait,
 * ne vaut rien devant qui vient le relire.
 */

// ---------------------------------------------------------------------------
// Pourquoi une évaluation ne se montre pas
// ---------------------------------------------------------------------------

export const MOTIFS_EVALUATION_FERMEE = ['NON_FINALISEE', 'POLITIQUE', 'SANS_SUITE'] as const;

export type MotifEvaluationFermee = (typeof MOTIFS_EVALUATION_FERMEE)[number];

/**
 * Ce que le **statut** dit à lui seul, sans la politique de campagne.
 *
 * `null` ne veut pas dire « visible » : il veut dire « arrêtée, donc la
 * politique a son mot à dire ». La séparation est volontaire — c'est elle
 * qui empêche une campagne discrète de répondre « pas encore finalisée »
 * sur une évaluation qui l'est.
 */
export const MOTIF_FERMETURE_PAR_STATUT: Readonly<
  Record<StatutEvaluation, MotifEvaluationFermee | null>
> = {
  A_FAIRE: 'NON_FINALISEE',
  BROUILLON: 'NON_FINALISEE',
  // `TST-019` — soumise n'est pas finalisée : le manager a rendu sa copie,
  // les RH ne l'ont pas encore arrêtée, et c'est justement l'instant que le
  // test de référence vient essayer.
  SOUMISE: 'NON_FINALISEE',
  FINALISEE: null,
  // `HRP-086` — « personne ne l'a faite » ; `HRP-088` — « elle n'avait plus
  // d'objet ». Ni l'une ni l'autre n'arrivera : annoncer une finalisation à
  // venir serait une attente qu'on ne tiendra pas.
  NON_REALISEE: 'SANS_SUITE',
  ANNULEE: 'SANS_SUITE',
};

/**
 * `RG-EVA-08` — « uniquement après finalisation, et si la politique
 * l'autorise ».
 *
 * Les deux conditions dans **une** fonction, appelée par le serveur avant
 * toute projection et par l'écran pour choisir son message : deux lectures
 * séparées auraient fini par ne pas s'accorder sur une évaluation annulée
 * d'une campagne discrète.
 */
export function motifFermeture(
  statut: StatutEvaluation,
  campagneVisibleParEmploye: boolean,
): MotifEvaluationFermee | null {
  const motif = MOTIF_FERMETURE_PAR_STATUT[statut];
  if (motif !== null) return motif;
  return campagneVisibleParEmploye ? null : 'POLITIQUE';
}

// ---------------------------------------------------------------------------
// Le cycle de finalisation
// ---------------------------------------------------------------------------

/**
 * `CA-7` — la prise de connaissance enregistrée vaut-elle encore ?
 *
 * Le cycle **est** l'horodatage de finalisation (`HRP-087` : rouvrir
 * l'efface). Comparer deux dates suffit donc, et il n'existe aucun drapeau
 * à rabattre lors d'une réouverture — la prise de connaissance de l'ancien
 * cycle reste au registre, elle cesse simplement d'être celle du cycle
 * courant.
 */
export function priseDeConnaissanceAJour(
  finaliseeLe: string | null,
  cyclePris: string | null,
): boolean {
  if (finaliseeLe === null || cyclePris === null) return false;
  return cyclePris === finaliseeLe;
}

// ---------------------------------------------------------------------------
// Les formes rendues
// ---------------------------------------------------------------------------

/** La campagne, telle que l'évalué la lit — sans sa fenêtre de saisie. */
export interface CampagneLue {
  id: string;
  nom: string;
  periodeDebut: string;
  periodeFin: string;
}

/**
 * Un commentaire de l'évalué (`CA-6`), horodaté et rattaché à son cycle.
 *
 * `cycle` dit **quelle version** il commente : après une réouverture et une
 * nouvelle finalisation, un désaccord écrit sur la copie précédente ne doit
 * pas se lire comme portant sur celle qu'on a sous les yeux.
 */
export interface CommentaireEvalue {
  id: string;
  contenu: string;
  cycle: string;
  ajouteLe: string;
}

/**
 * L'évaluation que l'évalué peut lire (`CA-2`).
 *
 * Le statut n'y figure pas : il vaut `FINALISEE` ou cet objet n'existe pas.
 */
export interface MonEvaluationOuverte {
  disponible: true;
  id: string;
  campagne: CampagneLue;
  /** `RG-EVA-09` — toujours rendu, `null` seulement s'il n'y a personne. */
  evaluateur: { id: string; nom: string } | null;
  echelle: EchelleLue;
  criteres: readonly CritereSaisie[];
  pointsForts: string | null;
  axesAmelioration: string | null;
  finaliseeLe: string;
  score: ScoreEvaluation;
  /** Celle du **cycle courant**, `null` tant qu'elle n'a pas été donnée. */
  priseDeConnaissance: { prisLe: string } | null;
  /** `CA-6` — les plus anciens d'abord : c'est une chronologie. */
  commentaires: readonly CommentaireEvalue[];
}

/**
 * L'évaluation que l'évalué **ne** peut **pas** lire (`CA-1`, `CA-3`).
 *
 * Aucun champ de contenu, et c'est tout l'objet du type : la campagne et la
 * période situent la ligne — « votre entretien 2027 » —, le motif dit
 * pourquoi elle est close. Rien d'autre ne peut y entrer.
 */
export interface MonEvaluationFermee {
  disponible: false;
  id: string;
  campagne: CampagneLue;
  motif: MotifEvaluationFermee;
}

export type MonEvaluation = MonEvaluationOuverte | MonEvaluationFermee;

/**
 * `CA-8` — mes évaluations, la plus récente en tête.
 *
 * **Une liste et non « la courante plus un historique »** : la frontière
 * entre les deux se déplace à chaque campagne, et l'aurait fait côté
 * serveur comme côté écran. Trier par fin de période suffit à les ranger.
 */
export interface MesEvaluations {
  evaluations: readonly MonEvaluation[];
}

// ---------------------------------------------------------------------------
// Écriture
// ---------------------------------------------------------------------------

export const COMMENTAIRE_EVALUE_MAX = 4_000;

/**
 * `CA-6` — un commentaire, ou un désaccord.
 *
 * Aucun champ « nature » : classer soi-même son propos en « accord » ou
 * « désaccord » le ferait lire comme un vote, et cet écran n'en organise
 * aucun (`CA-4`). Le texte se suffit.
 */
export const commentaireEvalueSchema = z
  .object({
    contenu: z.string().trim().min(1).max(COMMENTAIRE_EVALUE_MAX),
  })
  .strict();

export type CommentaireEvalueInput = z.infer<typeof commentaireEvalueSchema>;

/**
 * La prise de connaissance n'a **pas de corps** (`CA-4`).
 *
 * Pas de case « j'accepte » à cocher, pas de champ à remplir : le geste est
 * l'accusé de lecture lui-même, et lui adjoindre une donnée aurait ouvert la
 * porte à la transformer un jour en consentement.
 */
export const priseDeConnaissanceSchema = z.object({}).strict();

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

export const REFUS_MON_EVALUATION = {
  /**
   * `CA-1`, `CA-3` — l'évaluation existe, elle n'est pas consultable.
   *
   * **403 et non 404** : c'est bien son évaluation, et l'évalué sait que sa
   * campagne existe — la liste le lui a dit. Un 404 serait un mensonge
   * envers qui en connaît déjà la moitié (`HRP-085`, même partage). Le 404
   * reste celui de l'évaluation **d'autrui**, que le `where` ne lit pas.
   */
  NON_CONSULTABLE: 'evaluation-non-consultable',
  /**
   * `CA-5` — l'action n'est plus disponible une fois donnée.
   *
   * **409 et non 422** : la saisie n'est pas en cause, la situation l'est
   * (`HRP-061`). Elle redevient disponible après une réouverture suivie
   * d'une nouvelle finalisation, et c'est `CA-7`.
   */
  PRISE_DE_CONNAISSANCE_FAITE: 'evaluation-prise-de-connaissance-faite',
} as const;

export type RefusMonEvaluation = (typeof REFUS_MON_EVALUATION)[keyof typeof REFUS_MON_EVALUATION];

// ---------------------------------------------------------------------------
// « Accusé de lecture, jamais accord » (CA-4)
// ---------------------------------------------------------------------------

/**
 * Les racines qu'aucun libellé de `PERF-ME-001` ne doit porter.
 *
 * **Des racines déclarées, jamais de la prose** (`HRP-085`, même technique) :
 * on cherche des mots, pas des phrases, et le filet **se vérifie lui-même**
 * sur des libellés fautifs fabriqués avant d'être passé sur les vrais — un
 * contrôle qui ne trouve jamais rien passe aussi les écrans fautifs
 * (`HRP-074`).
 *
 * `valide` et `signe` y figurent au même titre qu'`accepte` : « validez
 * votre évaluation » et « signez votre évaluation » disent un engagement
 * que `RG-EVA-08` refuse autant qu'« accepter ».
 *
 * Elles sont cherchées **en début de mot**, et c'est la seule façon de les
 * chercher : « désaccord » est exactement ce que `CA-6` invite l'employé à
 * exprimer, et une recherche par sous-chaîne l'aurait interdit — de même
 * que « désigné », « consigne » ou « renseignement ». Un filet qui refuse
 * le mot juste finit par être désactivé.
 */
export const MOTS_INTERDITS_ACCORD: readonly string[] = [
  'accept',
  'accord',
  'approb',
  'approuv',
  'adhes',
  'adhér',
  'consen',
  'agré',
  'sign',
  'valid',
  'entérin',
  'ratifi',
  'engag',
];

/**
 * Les racines fautives trouvées dans un libellé, sans accent ni casse.
 *
 * Rend la **liste** et non un booléen, pour que l'échec nomme le mot : un
 * test qui dit seulement « ce libellé est interdit » devant trente chaînes
 * oblige à les relire une par une.
 */
export function motsDAccord(libelle: string): readonly string[] {
  const mots = sansAccent(libelle)
    .split(/[^a-z]+/)
    .filter((mot) => mot.length > 0);

  return MOTS_INTERDITS_ACCORD.filter((racine) => {
    const cherchee = sansAccent(racine);
    return mots.some((mot) => mot.startsWith(cherchee));
  });
}

function sansAccent(valeur: string): string {
  return valeur
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}
