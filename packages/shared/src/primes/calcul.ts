import { arrondirDivision } from '../calculs/arrondi';
import { POURCENTAGE_PAR_CENT, pourcentageDepuisScore } from '../performance/score';
import {
  CENTIEMES_DE_POUR_CENT,
  MULTIPLICATEUR_UNITE,
  trancheApplicable,
  type BasePrime,
  type TrancheMultiplicateur,
  type TypePlafond,
} from './politique';

/**
 * Le calcul d'une prime recommandée (HRP-118, `EXI-PRI-01`, `RG-PRI-01`).
 *
 * **Écrit une fois, ici, pour le simulateur _et_ pour `HRP-120`.** C'est la
 * dépendance prise à l'envers de `HRP-107`, qui avait écrit
 * `couvertureCompetences` pour que `HRP-110` la reprenne : si la simulation
 * calculait de son côté, « combien cette politique coûte-t-elle » et
 * « combien cette personne reçoit-elle » auraient deux définitions, et
 * c'est la plus flatteuse qu'on aurait citée en réunion (`RG-REP-01`,
 * `HRP-095`). Le simulateur n'est pas un aperçu du calcul : c'est le calcul,
 * passé sur une population au lieu d'une personne.
 *
 * **Le résultat est une recommandation, jamais un paiement** (`RG-PRI-01`) :
 * aucun nom d'ici ne dit « paiement », « versement » ni « payroll ».
 */

// ---------------------------------------------------------------------------
// Entrées
// ---------------------------------------------------------------------------

/** Ce que le calcul lit d'une politique, et rien d'autre. */
export interface BaremePrime {
  base: BasePrime;
  /** Centimes ; exigé par `MONTANT_FIXE`, nul sous `SALAIRE_ELIGIBLE`. */
  montantFixe: number | null;
  /** Centièmes de pour cent. */
  tauxCible: number;
  typePlafond: TypePlafond;
  /** Centimes ou centièmes de pour cent, selon `typePlafond`. */
  plafond: number;
  tranches: readonly TrancheMultiplicateur[];
}

/**
 * Ce que le calcul lit d'un dossier, et rien d'autre.
 *
 * **Deux nombres, aucun nom** : la forme ferme la question avant qu'elle se
 * pose (`HRP-072`, `HRP-090`, `HRP-110`, même technique). Un identifiant ou
 * un libellé ici auraient fini recopiés dans un détail de calcul, puis dans
 * un agrégat écrit pour autre chose.
 */
export interface DossierPourPrime {
  /** Centimes. `null` quand aucun salaire n'est enregistré. */
  salaireCentimes: number | null;
  /** Centièmes de pour cent du score. `null` tant que rien n'est finalisé. */
  scorePourCent: number | null;
}

// ---------------------------------------------------------------------------
// Sorties
// ---------------------------------------------------------------------------

/**
 * Pourquoi un dossier éligible ne produit pas de recommandation.
 *
 * **Rien de calculé n'est pas zéro** (`HRP-083`, `HRP-092`, `HRP-109`) : un
 * dossier sans score compté pour zéro tirerait le montant moyen vers le bas
 * et laisserait croire que la politique coûte moins qu'elle ne coûtera. Les
 * écartés se comptent **à part et par motif**, parce que « il manque un
 * salaire » et « il manque un score » n'appellent pas la même correction
 * (`HRP-061`, `HRP-076`, même partage).
 */
export const MOTIFS_PRIME_ECARTEE = ['SANS_SCORE', 'SANS_SALAIRE', 'HORS_BAREME'] as const;
export type MotifPrimeEcartee = (typeof MOTIFS_PRIME_ECARTEE)[number];

export interface PrimeCalculee {
  calculable: true;
  /** Ce sur quoi le taux s'applique : salaire éligible ou forfait. */
  baseCentimes: number;
  /** La cible avant multiplicateur — `base × taux`. */
  cibleCentimes: number;
  /** Millièmes, lu sur la tranche du barème. */
  multiplicateur: number;
  /**
   * La tranche appliquée, **recopiée** (`HRP-120`, `CA-3`).
   *
   * Le multiplicateur seul ne dit pas d'où il vient : « pourquoi 1,2 et pas
   * 1,3 ? » se répond par les bornes, et le barème d'aujourd'hui ne dira pas
   * celles d'hier — une politique se versionne (`HRP-117`).
   */
  tranche: TrancheMultiplicateur;
  montantAvantPlafondCentimes: number;
  /**
   * Le plafond **ramené en centimes**, quelle que soit la façon dont la
   * politique l'exprime (`HRP-120`, `CA-3`, `CA-4`).
   *
   * Il sort du calcul plutôt que d'être recalculé par qui veut l'afficher :
   * un plafond en part de la base se lit sur la base, et le détail figé
   * d'une recommandation doit se relire **sans refaire une division**
   * (`HRP-083`, même engagement sur le détail du score).
   */
  plafondCentimes: number;
  montantCentimes: number;
  plafonne: boolean;
}

export interface PrimeEcartee {
  calculable: false;
  motif: MotifPrimeEcartee;
}

export type ResultatPrime = PrimeCalculee | PrimeEcartee;

// ---------------------------------------------------------------------------
// Le calcul
// ---------------------------------------------------------------------------

/**
 * `CA-1` — la prime recommandée pour un dossier, sous une politique donnée.
 *
 * **Fonction pure** : cinq nombres entrent, un résultat sort, et l'éprouver
 * sur un tableau de cas vaut mieux que de l'éprouver à travers trois couches
 * et une campagne (`HRP-061`, `HRP-083`, même arbitrage).
 *
 * **Deux arrondis, et ils sont délibérés** (`HRP-083`, même décision sur le
 * pourcentage déduit du score publié) : la **cible** est un chiffre qu'on
 * affiche et qu'on recompte à la main — « 10 % de 48 000, soit 4 800 » —, et
 * le multiplicateur s'applique à ce chiffre-là. Diviser une seule fois à la
 * fin aurait rendu un montant qui ne se retrouve pas en deux opérations,
 * pour un écart d'un centime sur un montant de plusieurs milliers. C'est
 * aussi ce qui garde l'arithmétique dans les entiers sûrs : la cible reste
 * de l'ordre du salaire, là où un produit triple le dépasserait.
 *
 * L'ordre des refus est **déclaré** (`HRP-061`) : sans score rien ne
 * s'applique, quelle que soit la base ; sans base il n'y a rien à
 * multiplier ; un score hors barème est le dernier cas, et il n'arrive pas
 * sur un barème valide — c'est bien pour cela que `CA-2` et `CA-3` existent.
 */
export function calculerPrime(bareme: BaremePrime, dossier: DossierPourPrime): ResultatPrime {
  if (dossier.scorePourCent === null) return { calculable: false, motif: 'SANS_SCORE' };

  const baseCentimes =
    bareme.base === 'MONTANT_FIXE' ? (bareme.montantFixe ?? null) : dossier.salaireCentimes;
  if (baseCentimes === null) return { calculable: false, motif: 'SANS_SALAIRE' };

  const tranche = trancheApplicable(bareme.tranches, dossier.scorePourCent);
  if (tranche === null) return { calculable: false, motif: 'HORS_BAREME' };

  const cibleCentimes = arrondirDivision(baseCentimes * bareme.tauxCible, CENTIEMES_DE_POUR_CENT);
  const montantAvantPlafondCentimes = arrondirDivision(
    cibleCentimes * tranche.multiplicateur,
    MULTIPLICATEUR_UNITE,
  );

  const plafondCentimes = plafondEnCentimes(bareme, baseCentimes);
  const montantCentimes = Math.min(montantAvantPlafondCentimes, plafondCentimes);

  return {
    calculable: true,
    baseCentimes,
    cibleCentimes,
    multiplicateur: tranche.multiplicateur,
    tranche,
    montantAvantPlafondCentimes,
    plafondCentimes,
    montantCentimes,
    plafonne: montantCentimes < montantAvantPlafondCentimes,
  };
}

/**
 * `CA-6` de `HRP-117` — le plafond, ramené à des centimes.
 *
 * Un plafond en part de la base se calcule **sur la base** et non sur la
 * cible : « au plus 20 % du salaire » est ce que dit une politique, et le
 * rapporter à la cible aurait fait un plafond qui bouge avec le taux.
 */
function plafondEnCentimes(bareme: BaremePrime, baseCentimes: number): number {
  return bareme.typePlafond === 'MONTANT'
    ? bareme.plafond
    : arrondirDivision(baseCentimes * bareme.plafond, CENTIEMES_DE_POUR_CENT);
}

/**
 * Le score d'une évaluation, ramené à l'unité du **barème de primes** :
 * des centièmes de pour cent, `[0, 10000]` (`HRP-117`).
 *
 * **Une conversion déclarée, et non une multiplication au point d'appel** :
 * la performance publie ses pourcentages en **dixièmes** (`HRP-083`,
 * `POURCENTAGE_PAR_CENT`), le barème lit des **centièmes**. `HRP-118` et
 * `HRP-120` passaient le premier là où le second était attendu, si bien
 * qu'un 80 % était lu 8 % et tombait dans la tranche la plus basse — défaut
 * trouvé par la suite de `HRP-121`, la première à calculer une prime sur un
 * score réel. Le pourcentage part toujours du score **publié** (`HRP-083`) :
 * seul le changement d'unité est ajouté, exact puisqu'il multiplie.
 */
export const CENTIEMES_PAR_DIXIEME_DE_POUR_CENT =
  CENTIEMES_DE_POUR_CENT / (100 * POURCENTAGE_PAR_CENT);

export function scorePourCentDuBareme(scoreCentiemes: number, echelleMaximum: number): number {
  return (
    pourcentageDepuisScore(scoreCentiemes, echelleMaximum) * CENTIEMES_PAR_DIXIEME_DE_POUR_CENT
  );
}
