import { arrondirDivision } from '../calculs/arrondi';
import {
  CENTIEMES_DE_POUR_CENT,
  type BasePrime,
  type TrancheMultiplicateur,
  type TypePlafond,
} from './politique';
import type { MotifPrimeEcartee, PrimeCalculee } from './calcul';

/**
 * La table des recommandations de prime, **décrite avant d'exister**
 * (HRP-119, `HRP-033`, `HRP-075`, `HRP-108`, `HRP-117`, même technique).
 *
 * Trois modules la décrivent déjà sans qu'elle soit créée : la réouverture
 * d'évaluation, qui avertit qu'une correction de note touche une prime
 * (`HRP-087`, `CA-7`) ; la politique de primes, qui compte son usage pour
 * décider de son immuabilité (`HRP-117`, `CA-4`) ; et le budget, qui somme
 * ses montants (`HRP-119`, `RG-PRI-02`). **Trois descriptions écrites à côté
 * les unes des autres auraient divergé** — et elles l'avaient déjà fait :
 * `HRP-117` comptait `recommandation_prime` quand `HRP-087` et la
 * spécification de `HRP-120` nommaient `bonus_recommendation`, si bien que
 * son verrou d'usage n'aurait **jamais** joué, sans bruit et sans échec, le
 * `to_regclass` étant ouvert par construction.
 *
 * D'où un seul fichier : **`HRP-120` crée la table en lisant ceci**, et s'il
 * la nomme autrement, c'est ici qu'il le dit.
 */

/** Le nom physique de la table. */
export const TABLE_RECOMMANDATION_PRIME = 'bonus_recommendation';

/**
 * Les colonnes que les descripteurs lisent, et elles seules.
 *
 * Elles ne décrivent pas toute la table — `HRP-120` en ajoutera le détail du
 * calcul, l'auteur, les horodatages. Ce sont celles dont **un autre module
 * dépend**, et les nommer ici est ce qui empêche `HRP-120` de les renommer
 * sans voir ce qui casse.
 */
export const COLONNES_RECOMMANDATION_PRIME = {
  entreprise: 'tenant_id',
  /** L'évaluation dont le score a produit la suggestion (`HRP-087`). */
  evaluation: 'evaluation_id',
  /** La version de politique appliquée (`HRP-117`). */
  politique: 'policy_id',
  /**
   * Le département **figé à la recommandation** (`HRP-119`).
   *
   * Figé, et non relu sur le dossier : une campagne de primes court sur
   * plusieurs semaines, et une mobilité en cours de route ferait changer
   * d'enveloppe une prime déjà approuvée — c'est-à-dire un budget qui se
   * dépasse tout seul, sans qu'aucune approbation ait eu lieu (`HRP-078`,
   * même instantané).
   */
  departement: 'department_id',
  /** Centimes (ADR 0001). */
  montant: 'amount_cents',
  statut: 'status',
} as const;

/**
 * Le vocabulaire du circuit, **tranché ici parce que c'est ici qu'il
 * compte**.
 *
 * `HRP-120` produit la recommandation et `HRP-122` la fait circuler, mais
 * c'est le budget qui a besoin de savoir **ce qui engage l'enveloppe** : une
 * liste écrite au moment du circuit aurait été lue par le contrôle
 * budgétaire sans que personne vérifie qu'elle dit la même chose.
 */
export const STATUTS_RECOMMANDATION_PRIME = [
  'BROUILLON',
  'RECOMMANDEE',
  'VALIDEE_RH',
  'APPROUVEE',
  'AUTORISEE',
  'REJETEE',
  'ANNULEE',
  'VERSEE',
] as const;

export type StatutRecommandationPrime = (typeof STATUTS_RECOMMANDATION_PRIME)[number];

/**
 * Ce qui compte dans le **montant recommandé** : tout ce qui est soumis et
 * vivant.
 *
 * Un brouillon n'est pas une demande — le manager écrit encore ; un rejet et
 * une annulation ne demandent plus rien. `CA-2` veut qu'une recommandation
 * au-delà du budget soit **acceptée et signalée**, et c'est ce chiffre qui
 * porte le signal : il décrit le besoin remonté, pas l'engagement pris.
 */
export const STATUTS_RECOMMANDES: readonly StatutRecommandationPrime[] = [
  'RECOMMANDEE',
  'VALIDEE_RH',
  'APPROUVEE',
  'AUTORISEE',
  'VERSEE',
];

/**
 * Ce qui **engage l'enveloppe** : l'approbation Finance et au-delà.
 *
 * `RG-PRI-02` porte sur les primes **approuvées**, et c'est tout le ticket :
 * bloquer plus tôt empêcherait de remonter le besoin réel. Une liste
 * **déclarée** et non une négation (`HRP-080`, `HRP-088`, `HRP-106`) — « tout
 * sauf brouillon et rejeté » aurait fait engager d'office tout statut ajouté
 * demain, c'est-à-dire un budget qui se consomme sans qu'une décision ait
 * été prise.
 *
 * `CA-8` n'a dès lors **aucune ligne de code** : les montants sont calculés
 * et jamais stockés en compteur, si bien qu'une approbation retirée quitte
 * cette liste et rend son montant d'elle-même (`HRP-058`, « le solde est la
 * somme d'une table », même conséquence).
 */
export const STATUTS_ENGAGEANTS: readonly StatutRecommandationPrime[] = [
  'APPROUVEE',
  'AUTORISEE',
  'VERSEE',
];

// ---------------------------------------------------------------------------
// La recommandation elle-même (HRP-120, `RG-PRI-01`, `EXI-PRI-03`)
// ---------------------------------------------------------------------------

/** Bornes de saisie, dites une fois pour le schéma, l'écran et la base. */
export const JUSTIFICATION_RECOMMANDATION_MIN = 20;
export const JUSTIFICATION_RECOMMANDATION_MAX = 2000;
/** Centimes : un million dans la devise de l'entreprise. */
export const MONTANT_RECOMMANDATION_MAX = 100_000_000;

/**
 * Pourquoi aucune suggestion n'a pu être calculée.
 *
 * Les trois premiers motifs sont ceux du calcul lui-même (`HRP-118`) ; le
 * quatrième dit qu'aucune politique **active** ne couvre ce dossier. Quatre
 * motifs et non un seul « pas de calcul » (`HRP-061`, `HRP-070`, `HRP-109`,
 * même partage) : « il manque un salaire » se corrige sur la fiche, « aucune
 * politique ne vous couvre » se corrige dans les paramètres, et « le score
 * tombe hors barème » est un défaut de la politique — les confondre enverrait
 * le manager frapper à la mauvaise porte.
 */
export type MotifSansSuggestion = MotifPrimeEcartee | 'SANS_POLITIQUE';

/**
 * `CA-3`, `CA-4` — le détail du calcul, **figé avec le chiffre**.
 *
 * Il **recopie** le nom et la version de la politique, le taux et la tranche
 * appliquée, exactement comme le détail d'un score recopie libellés et
 * pondérations (`HRP-083`, `HRP-078`) : c'est lui qu'on relit dans dix-huit
 * mois devant une contestation, et il doit se relire **sans jointure** — la
 * politique aura été versionnée, la grille aussi, et le barème d'aujourd'hui
 * ne dit rien de celui qui a produit ce montant.
 *
 * `CA-4` est une **conséquence de la forme** : `montantAvantPlafondCentimes`
 * et `montantCentimes` sont deux champs, et le second ne remplace jamais le
 * premier — un montant plafonné qui n'afficherait que le retenu laisserait
 * croire que la politique a calculé ce chiffre-là.
 */
export interface DetailCalculPrime {
  /** Horodatage du calcul, ISO. */
  calculeLe: string;
  politiqueId: string;
  /** Recopié : la politique peut être versionnée ou renommée depuis. */
  politiqueNom: string;
  politiqueVersion: number;
  base: BasePrime;
  /** Centimes : salaire éligible ou forfait, selon `base`. */
  baseCentimes: number;
  /** Centièmes de pour cent. */
  tauxCible: number;
  /** Le score ramené en **pourcentage** (`HRP-117`), centièmes de pour cent. */
  scorePourCent: number;
  /** Le score tel qu'il est figé sur l'évaluation : centièmes de point. */
  scoreCentiemes: number;
  /** Le maximum de l'échelle de la grille, pour relire le score sans jointure. */
  echelleMaximum: number;
  /** La tranche appliquée, recopiée. */
  tranche: TrancheMultiplicateur;
  /** Millièmes. */
  multiplicateur: number;
  /** `base × taux`, en centimes. */
  cibleCentimes: number;
  montantAvantPlafondCentimes: number;
  typePlafond: TypePlafond;
  plafondCentimes: number;
  montantCentimes: number;
  plafonne: boolean;
}

/** Ce que la politique apporte au détail, et rien d'autre. */
export interface PolitiqueAppliquee {
  id: string;
  nom: string;
  version: number;
  base: BasePrime;
  tauxCible: number;
  typePlafond: TypePlafond;
}

/** Ce que l'évaluation apporte au détail, et rien d'autre. */
export interface ScoreApplique {
  /** Centièmes de point, tel que `HRP-083` l'a figé. */
  scoreCentiemes: number;
  echelleMaximum: number;
  /** Centièmes de pour cent, tel que le barème le lit. */
  scorePourCent: number;
}

/**
 * Le détail, composé **une fois** à partir du calcul (`CA-3`).
 *
 * Fonction pure, et c'est ce qui empêche le détail d'être rempli à la main
 * au point d'écriture : un champ recopié de travers — la cible au lieu du
 * plafond, le montant retenu au lieu du montant calculé — ne se verrait que
 * le jour où quelqu'un vient recompter.
 */
export function detailDepuisCalcul(
  calcul: PrimeCalculee,
  politique: PolitiqueAppliquee,
  score: ScoreApplique,
  calculeLe: string,
): DetailCalculPrime {
  return {
    calculeLe,
    politiqueId: politique.id,
    politiqueNom: politique.nom,
    politiqueVersion: politique.version,
    base: politique.base,
    baseCentimes: calcul.baseCentimes,
    tauxCible: politique.tauxCible,
    scorePourCent: score.scorePourCent,
    scoreCentiemes: score.scoreCentiemes,
    echelleMaximum: score.echelleMaximum,
    tranche: calcul.tranche,
    multiplicateur: calcul.multiplicateur,
    cibleCentimes: calcul.cibleCentimes,
    montantAvantPlafondCentimes: calcul.montantAvantPlafondCentimes,
    typePlafond: politique.typePlafond,
    plafondCentimes: calcul.plafondCentimes,
    montantCentimes: calcul.montantCentimes,
    plafonne: calcul.plafonne,
  };
}

/** La recommandation telle qu'elle est lue. */
export interface RecommandationPrime {
  id: string;
  campagneId: string;
  campagneNom: string;
  employeId: string;
  employeNom: string;
  /** Figé à la création : une mobilité ne change pas d'enveloppe en route. */
  departementId: string;
  departementNom: string;
  /** `CA-5` — nul quand aucune évaluation finalisée n'existe. */
  evaluationId: string | null;
  /** La version de politique appliquée. Nul quand aucune ne couvrait. */
  politiqueId: string | null;
  statut: StatutRecommandationPrime;
  devise: string;
  /** Centimes. `null` sous `CA-5` : aucun calcul n'a eu lieu. */
  montantSuggereCentimes: number | null;
  /** Centimes. Le montant **retenu** par le manager. */
  montantCentimes: number | null;
  justification: string | null;
  detail: DetailCalculPrime | null;
  motifSansSuggestion: MotifSansSuggestion | null;
  modifiable: boolean;
  recommandeeLe: string | null;
  creeeLe: string;
}

/**
 * Ce qui reste modifiable, **par statut** (`HRP-080`, `HRP-088`, `HRP-106`,
 * même forme).
 *
 * Table **totale** et non une négation : « tout sauf approuvé » aurait laissé
 * modifiable d'office tout statut ajouté demain, c'est-à-dire un montant
 * réécrit sous une approbation déjà donnée. `HRP-122` ouvrira les gestes du
 * circuit, il n'aura pas à rouvrir celui-ci.
 */
export const RECOMMANDATION_MODIFIABLE_PAR_STATUT: Record<StatutRecommandationPrime, boolean> = {
  BROUILLON: true,
  RECOMMANDEE: false,
  VALIDEE_RH: false,
  APPROUVEE: false,
  AUTORISEE: false,
  REJETEE: false,
  ANNULEE: false,
  VERSEE: false,
};

/**
 * Le seuil au-delà duquel un écart doit être motivé, en **centièmes de pour
 * cent du montant suggéré** (`HRP-121`, `CA-2`).
 *
 * Vingt pour cent, et c'est le défaut que la spécification pose. Il est
 * **configurable par la politique** — c'est elle qui dit ce qu'est un écart
 * acceptable, comme elle dit la base et le plafond — et non par la campagne
 * (`HRP-093` avait tranché l'inverse pour les rappels, parce que c'est la
 * campagne qui a une échéance ; ici c'est la politique qui a une doctrine).
 */
export const SEUIL_JUSTIFICATION_PAR_DEFAUT = 2_000;

/**
 * `CA-5` de `HRP-120`, `CA-2` de `HRP-121` — **quand un montant doit-il être
 * motivé ?**
 *
 * Une seule règle et non deux : « sans suggestion, justification
 * obligatoire » et « au-delà du seuil, justification obligatoire » décrivent
 * le même fait — le manager s'écarte de ce que la politique dit —, et
 * **l'absence de suggestion est l'écart maximal**. Les écrire séparément
 * aurait laissé un chemin ouvert, celui du dossier sans score dont on aurait
 * oublié qu'il n'a pas de suggestion à égaler.
 *
 * **Le seuil est une tolérance, pas une permission de s'écarter en
 * silence** : en deçà, l'écart reste visible dans la colonne qui le porte et
 * dans le journal ; ce qu'il règle est le moment où le produit **exige** un
 * mot. Un seuil nul rend donc tout écart motivé, ce qui est la règle que
 * `HRP-120` avait posée, et un seuil est toujours lu **en valeur absolue** —
 * recommander moitié moins que ce que la politique calcule est un écart
 * autant que recommander le double.
 */
export function justificationRequise(
  montantCentimes: number | null,
  montantSuggereCentimes: number | null,
  seuilPourCent: number = SEUIL_JUSTIFICATION_PAR_DEFAUT,
): boolean {
  if (montantCentimes === null) return false;
  if (montantSuggereCentimes === null) return true;

  const ecart = Math.abs(montantCentimes - montantSuggereCentimes);
  if (ecart === 0) return false;

  // Comparaison **par produit en croix** (`HRP-065`, même technique) : une
  // division aurait arrondi, et c'est exactement sur la valeur du seuil que
  // l'arrondi décide. Un suggéré nul fait de tout montant un écart infini —
  // il n'y a rien à dépasser en proportion de zéro.
  if (montantSuggereCentimes === 0) return true;
  return ecart * CENTIEMES_DE_POUR_CENT > montantSuggereCentimes * seuilPourCent;
}

/**
 * L'écart à la suggestion, en **centièmes de pour cent signés**.
 *
 * Signé parce que `CA-2` parle d'un écart et non d'un dépassement : rogner
 * une prime s'explique autant que l'augmenter. `null` quand il n'y a rien à
 * comparer — **rien de suggéré n'est pas zéro pour cent** (`HRP-083`).
 */
export function ecartPourCent(
  montantCentimes: number | null,
  montantSuggereCentimes: number | null,
): number | null {
  if (montantCentimes === null || montantSuggereCentimes === null) return null;
  if (montantSuggereCentimes === 0) return null;
  return arrondirDivision(
    (montantCentimes - montantSuggereCentimes) * CENTIEMES_DE_POUR_CENT,
    montantSuggereCentimes,
  );
}

export const REFUS_RECOMMANDATION_PRIME = {
  /** `RG-PRI-03` — nul ne recommande sa propre prime. */
  PROPRE_DOSSIER: 'prime-recommandation-propre-dossier',
  /** L'unicité `(entreprise, campagne, dossier)` a déjà tranché. */
  DEJA_RECOMMANDEE: 'prime-recommandation-existante',
  /** Le circuit a pris la main : la saisie du manager est close. */
  RECOMMANDATION_FIGEE: 'prime-recommandation-figee',
  /** `CA-5` — un montant qui s'écarte de la suggestion se justifie. */
  JUSTIFICATION_REQUISE: 'prime-recommandation-justification-requise',
  /** On ne recommande pas un montant qui n'a pas été arrêté. */
  MONTANT_ABSENT: 'prime-recommandation-montant-absent',
} as const;

export type RefusRecommandationPrime =
  (typeof REFUS_RECOMMANDATION_PRIME)[keyof typeof REFUS_RECOMMANDATION_PRIME];
