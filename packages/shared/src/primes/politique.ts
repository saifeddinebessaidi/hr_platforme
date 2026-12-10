import type { EmployeStatut } from '../employes/employe.schema';

/**
 * Politique de primes (HRP-117, `EXI-PRI-01`, `RG-PRI-01`).
 *
 * La documentation met en garde contre le module qui se réduirait à
 * multiplier un score par un pourcentage. Une politique dit donc **cinq**
 * choses — qui est éligible, sur quelle base, à quel taux, avec quel
 * multiplicateur de performance, et jusqu'à quel plafond — et c'est le
 * barème qui porte l'essentiel : il traduit une performance en coefficient,
 * et c'est le seul endroit où cette traduction existe.
 *
 * **Le résultat est une recommandation, jamais un paiement** (`RG-PRI-01`,
 * `CA-7`) : le versement est hors plateforme et confirmé à la main. Aucun
 * nom de ce module ne dit « paiement », « versement » ni « payroll » — ce
 * n'est pas une consigne de relecture, c'est ce qu'un filet de cadrage
 * viendra vérifier comme `HRP-116` le fait pour les candidats externes.
 */

// ---------------------------------------------------------------------------
// Unités
// ---------------------------------------------------------------------------

/**
 * **Tout est entier**, comme partout ailleurs (ADR 0001, `HRP-075`,
 * `HRP-083`) : un taux de 10 % appliqué en flottant à trois cents dossiers
 * donne trois cents arrondis dont la somme ne fait pas le total annoncé, et
 * une prime est exactement le chiffre qu'on recompte à la main.
 *
 *  • un **montant** est en **centimes** ;
 *  • un **taux** et un **plafond en pourcentage** sont en **centièmes de
 *    pour cent** — `1000` vaut 10 % (`HRP-075`, mêmes unités que les
 *    pondérations) ;
 *  • un **multiplicateur** est en **millièmes** — `1200` vaut 1,2 ;
 *  • un **score** est un **pourcentage en centièmes de pour cent**, et non
 *    des points.
 */
export const CENTIEMES_DE_POUR_CENT = 10_000;
export const MULTIPLICATEUR_UNITE = 1_000;

/**
 * Le barème se lit en **pourcentage du score**, jamais en points.
 *
 * Écart assumé avec l'exemple de la description, qui raisonne en points sur
 * cinq (« 4,5 et plus → 1,3 »). Deux grilles d'évaluation n'ont pas la même
 * échelle — `HRP-075` l'a rendue portée par le modèle —, si bien qu'un seuil
 * en points s'appliquerait de travers dès qu'une campagne change de grille,
 * et une politique d'entreprise serait fausse sans que rien le dise.
 * `HRP-113` a tranché exactement ainsi pour son critère de performance, et
 * `HRP-094` pour la comparaison de deux périodes : le pourcentage est **la
 * seule échelle commune**. L'exemple se transpose sans perte — 4,5 sur 5
 * valent 90 %, soit `9000`.
 *
 * C'est aussi ce qui rend `CA-3` démontrable : « toute l'échelle » est un
 * intervalle **fermé et connu**, `[0, 10000]`, là où « toute l'échelle des
 * points » aurait dépendu de la grille qu'on regarde.
 */
export const SCORE_BAREME_MIN = 0;
export const SCORE_BAREME_MAX = CENTIEMES_DE_POUR_CENT;

/** Bornes de saisie, dites une fois pour le schéma, l'écran et la base. */
export const MULTIPLICATEUR_MAX = 5 * MULTIPLICATEUR_UNITE;
export const TAUX_CIBLE_MAX = CENTIEMES_DE_POUR_CENT;
export const TRANCHES_MAX = 10;
export const NOM_POLITIQUE_MIN = 3;
export const NOM_POLITIQUE_MAX = 120;

// ---------------------------------------------------------------------------
// Formes
// ---------------------------------------------------------------------------

/** Sur quoi le taux cible s'applique. */
export const BASES_PRIME = ['SALAIRE_ELIGIBLE', 'MONTANT_FIXE'] as const;
export type BasePrime = (typeof BASES_PRIME)[number];

/** `CA-6` — un plafond s'exprime en montant **ou** en part de la base. */
export const TYPES_PLAFOND = ['MONTANT', 'POURCENTAGE_BASE'] as const;
export type TypePlafond = (typeof TYPES_PLAFOND)[number];

/**
 * **Trois statuts et non deux**, pour la raison de `HRP-075` : un brouillon
 * se construit tranche par tranche, et exiger une version à chaque virgule
 * aurait noyé les vraies versions dans le bruit.
 */
export const STATUTS_POLITIQUE_PRIME = ['BROUILLON', 'ACTIVE', 'ARCHIVEE'] as const;
export type StatutPolitiquePrime = (typeof STATUTS_POLITIQUE_PRIME)[number];

/**
 * Une tranche du barème : de `scoreMin` **inclus** à `scoreMax` **exclu**.
 *
 * **La borne haute est exclusive, et la dernière tranche fait exception au
 * sommet** : le domaine est `[0, 10000]` et la tranche la plus haute le
 * ferme. Sans cette convention, « de 3,5 à 4,5 » et « 4,5 et plus » se
 * disputeraient la valeur 4,5 — c'est exactement le recouvrement que `CA-2`
 * refuse, et le dire une fois ici évite de le trancher à chaque lecture.
 */
export interface TrancheMultiplicateur {
  /** Pourcentage de score, inclus. */
  scoreMin: number;
  /** Pourcentage de score, exclu — sauf à `10000`, qui est inclus. */
  scoreMax: number;
  /** Millièmes : `1200` vaut 1,2 ; `0` ferme la prime sur cette tranche. */
  multiplicateur: number;
}

/**
 * `CA-5` — la population éligible.
 *
 * **Des listes vides veulent dire « tout le monde »**, et non « personne » :
 * une politique qui ne nomme aucun département s'applique à tous, et c'est
 * ainsi qu'une entreprise sans découpage particulier n'a rien à remplir
 * (`HRP-099`, « zéro n'est pas jamais »). Les critères se **cumulent** : un
 * dossier doit satisfaire chacun de ceux qui sont posés.
 *
 * **Pas d'héritage de département** (`HRP-057`, même refus) : un parent ne
 * couvre pas ses enfants, faute de quoi l'écran, la simulation et le moteur
 * de calcul réinventeraient chacun leur règle de couverture.
 */
export interface PopulationPrime {
  departementIds: readonly string[];
  gradeIds: readonly string[];
  siteIds: readonly string[];
  /** Mois révolus dans l'entreprise, à la date de référence du calcul. */
  ancienneteMinMois: number;
  /** Statuts retenus ; vide signifie « quel que soit le statut ». */
  statuts: readonly EmployeStatut[];
}

/** La politique telle qu'elle est lue. */
export interface PolitiquePrime {
  id: string;
  nom: string;
  version: number;
  statut: StatutPolitiquePrime;
  /** La lignée : versionner garde le fil, dupliquer en ouvre un neuf. */
  lignee: string;
  population: PopulationPrime;
  base: BasePrime;
  /** Centimes, et seulement pour `MONTANT_FIXE` — `null` sinon. */
  montantFixe: number | null;
  /** Centièmes de pour cent. */
  tauxCible: number;
  typePlafond: TypePlafond;
  /** Centimes ou centièmes de pour cent, selon `typePlafond`. */
  plafond: number;
  tranches: readonly TrancheMultiplicateur[];
  /**
   * `CA-2` de `HRP-121` — l'écart toléré avant qu'une justification soit
   * exigée, en centièmes de pour cent du montant suggéré.
   *
   * Porté par la **politique** et non par la campagne : c'est elle qui dit ce
   * qu'est un écart acceptable, comme elle dit la base et le plafond
   * (`HRP-093` avait tranché l'inverse pour les rappels d'évaluation, parce
   * que c'est la campagne qui a une échéance ; ici c'est la politique qui a
   * une doctrine).
   */
  seuilJustification: number;
  /** `CA-4` — une politique **utilisée** ne se modifie plus. */
  utilisee: boolean;
  recommandations: number;
  creeeLe: string;
}

// ---------------------------------------------------------------------------
// Refus
// ---------------------------------------------------------------------------

export const REFUS_POLITIQUE_PRIME = {
  /** `CA-2` — deux tranches se disputent une plage de scores. */
  BAREME_RECOUVREMENT: 'prime-bareme-recouvrement',
  /** `CA-3` — une plage de scores ne tombe dans aucune tranche. */
  BAREME_TROU: 'prime-bareme-trou',
  /** Un barème sans tranche n'est pas un barème « à compléter ». */
  BAREME_VIDE: 'prime-bareme-vide',
  /** `CA-4` — la politique sert déjà : on en tire une version. */
  POLITIQUE_UTILISEE: 'prime-politique-utilisee',
  /** Une politique archivée ne se réécrit pas davantage. */
  POLITIQUE_ARCHIVEE: 'prime-politique-archivee',
  /** La base et sa valeur ne voyagent pas l'une sans l'autre. */
  BASE_INCOHERENTE: 'prime-base-incoherente',
} as const;

export type RefusPolitiquePrime =
  (typeof REFUS_POLITIQUE_PRIME)[keyof typeof REFUS_POLITIQUE_PRIME];

/** Un recouvrement : les deux tranches en cause, et la plage disputée. */
export interface RecouvrementBareme {
  scoreMin: number;
  scoreMax: number;
}

/** Un trou : la plage que personne ne couvre. */
export type TrouBareme = RecouvrementBareme;

/**
 * L'état d'un barème, en **une seule fonction** (`HRP-076`, même forme).
 *
 * L'écran s'en sert pour dire en direct ce qui manque, le service pour
 * refuser : deux calculs séparés auraient fini par se contredire, l'écran
 * annonçant « complet » devant un bouton qui refuse.
 *
 * Le refus **nomme les bornes** plutôt que de dire « le barème est
 * invalide » : sur dix tranches, retrouver à la main laquelle chevauche
 * laquelle est le travail qu'un message doit éviter (`HRP-076`, même
 * exigence sur le total et l'écart).
 */
export interface EtatBareme {
  recouvrements: readonly RecouvrementBareme[];
  trous: readonly TrouBareme[];
  valide: boolean;
}

export function etatBareme(tranches: readonly TrancheMultiplicateur[]): EtatBareme {
  if (tranches.length === 0) {
    return { recouvrements: [], trous: [], valide: false };
  }

  const triees = [...tranches].sort((a, b) => a.scoreMin - b.scoreMin || a.scoreMax - b.scoreMax);
  const recouvrements: RecouvrementBareme[] = [];
  const trous: TrouBareme[] = [];

  // Le balayage est un **parcours de bornes** et non une comparaison de
  // toutes les paires : les tranches triées, ce qui précède est derrière, et
  // la plage disputée se lit directement.
  let couvertJusqua = SCORE_BAREME_MIN;
  for (const tranche of triees) {
    if (tranche.scoreMin > couvertJusqua) {
      trous.push({ scoreMin: couvertJusqua, scoreMax: tranche.scoreMin });
    } else if (tranche.scoreMin < couvertJusqua) {
      recouvrements.push({
        scoreMin: tranche.scoreMin,
        scoreMax: Math.min(couvertJusqua, tranche.scoreMax),
      });
    }
    couvertJusqua = Math.max(couvertJusqua, tranche.scoreMax);
  }

  if (couvertJusqua < SCORE_BAREME_MAX) {
    trous.push({ scoreMin: couvertJusqua, scoreMax: SCORE_BAREME_MAX });
  }

  return {
    recouvrements,
    trous,
    valide: recouvrements.length === 0 && trous.length === 0,
  };
}

/**
 * La tranche qui s'applique à un score, en pourcentage.
 *
 * Rend `null` plutôt que d'arrondir vers la tranche voisine (`HRP-075`,
 * `demiPointsDepuis`, même refus) : un score hors barème n'a pas de
 * multiplicateur, et en inventer un ferait une prime que la politique n'a
 * pas prévue. Sur un barème valide, le cas n'arrive pas — c'est bien pour
 * cela que `CA-2` et `CA-3` existent.
 */
export function trancheApplicable(
  tranches: readonly TrancheMultiplicateur[],
  scorePourCent: number,
): TrancheMultiplicateur | null {
  return (
    tranches.find(
      (tranche) =>
        scorePourCent >= tranche.scoreMin &&
        (scorePourCent < tranche.scoreMax ||
          (tranche.scoreMax === SCORE_BAREME_MAX && scorePourCent === SCORE_BAREME_MAX)),
    ) ?? null
  );
}

/** Le dossier, tel que la population le regarde. Rien d'autre n'entre. */
export interface DossierPourPopulation {
  departementId: string;
  gradeId: string | null;
  siteId: string;
  ancienneteMois: number;
  statut: EmployeStatut;
}

/**
 * `CA-5` — ce dossier tombe-t-il dans la population éligible ?
 *
 * **Fonction pure** : « qui est éligible » se décide sur cinq valeurs, et
 * l'éprouver sur un tableau de cas vaut mieux que de l'éprouver à travers
 * trois couches et une transaction (`HRP-061`, même arbitrage). C'est elle
 * que `HRP-120` appellera, et elle seule : une seconde définition de
 * l'éligibilité serait le défaut que `RG-REP-01` existe pour empêcher.
 */
export function populationCouvre(
  population: PopulationPrime,
  dossier: DossierPourPopulation,
): boolean {
  if (
    population.departementIds.length > 0 &&
    !population.departementIds.includes(dossier.departementId)
  ) {
    return false;
  }
  if (
    population.gradeIds.length > 0 &&
    (dossier.gradeId === null || !population.gradeIds.includes(dossier.gradeId))
  ) {
    return false;
  }
  if (population.siteIds.length > 0 && !population.siteIds.includes(dossier.siteId)) return false;
  if (dossier.ancienneteMois < population.ancienneteMinMois) return false;
  if (population.statuts.length > 0 && !population.statuts.includes(dossier.statut)) return false;
  return true;
}

/** La population par défaut : tout le monde, sans condition. */
export const POPULATION_PRIME_PAR_DEFAUT: PopulationPrime = {
  departementIds: [],
  gradeIds: [],
  siteIds: [],
  ancienneteMinMois: 0,
  statuts: [],
};
