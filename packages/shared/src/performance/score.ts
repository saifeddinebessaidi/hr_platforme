/**
 * Moteur de score pondéré (HRP-083, `RG-EVA-04`, `EXI-PER-04`, `TST-014`).
 *
 * Le ticket se résume à une phrase du récit utilisateur : « pouvoir
 * justifier une note lors d'une contestation, **même deux ans après** ». Tout
 * ce fichier en découle — le calcul est la partie facile, c'est la
 * reproductibilité qui coûte.
 *
 * Cinq décisions le portent.
 *
 * **L'arithmétique est entière, et c'est exactement ce que « décimal exact »
 * veut dire** (`CA-7`). La spécification du ticket évoquait une
 * « bibliothèque décimale » ; il n'en est pas installé, il n'en sera pas
 * installé — on ne peut rien installer hors ligne —, et surtout il n'en faut
 * pas : le produit compte déjà en centièmes de pour cent, en centièmes de
 * point et en demi-journées, et une seconde représentation des nombres aurait
 * créé l'endroit où les deux se convertissent de travers. Une note vaut
 * `4,20` ? elle voyage à `420`. Il n'y a **aucun flottant** dans ce fichier,
 * division finale comprise.
 *
 * **L'arrondi n'intervient qu'au résultat** (`CA-4`). Les contributions sont
 * conservées **exactes**, en millionièmes de point, et jamais arrondies :
 * arrondir chacune puis les additionner déplace le total de quelques
 * centièmes, et c'est précisément le genre d'écart qu'on ne sait pas
 * justifier devant quelqu'un qui recompte. Corollaire désagréable mais
 * assumé : **la somme des contributions affichées peut ne pas faire le score
 * affiché**, et c'est le score qui fait foi.
 *
 * **Le pourcentage se déduit du score publié** et non de la somme exacte.
 * C'est un second arrondi, délibéré : les deux chiffres paraissent **côte à
 * côte** — « 4,11 sur 5 (82,2 %) » —, et quelqu'un qui pose la division à la
 * main doit retomber dessus. Les déduire tous deux de la somme exacte aurait
 * affiché 4,11 et 82,1 %, soit deux nombres vrais qui se contredisent à
 * l'écran. `CA-4` interdit d'arrondir les **contributions**, pas de dériver un
 * résultat publié d'un autre résultat publié.
 *
 * **Le pourcentage dépend du maximum de l'échelle** (`CA-5`), jamais d'une
 * base fixe : sur une échelle de 1 à 10, 8,14 vaut 81,4 % — c'est la même
 * fraction que 4,07 sur 5, et une base figée à 5 l'aurait rendue fausse.
 *
 * **La redistribution est un changement de dénominateur, pas une réécriture
 * des poids** (`HRP-084`, `RG-EVA-04`). Écarter un critère revient à diviser
 * par la somme des pondérations **applicables** au lieu de cent : la
 * proportionnalité est alors exacte et sans arrondi, là où recalculer chaque
 * poids puis sommer aurait introduit l'écart de quelques centièmes que
 * `CA-4` interdit. Les pondérations effectives **existent quand même**, parce
 * que `CA-6` veut les lire — mais elles sont une **lecture** du calcul, pas
 * son moyen, et leur arrondi est celui du plus fort reste, pour qu'une liste
 * de poids affichés totalise exactement cent (`RG-EVA-03` sous les yeux du
 * lecteur).
 *
 * **Rien de noté n'est pas zéro.** Une évaluation dont aucun critère n'est
 * renseigné rend un score `null` et non `0` : zéro est une note qu'un manager
 * peut avoir donnée. Dès qu'un critère manque, le score existe mais il est
 * **provisoire** (`CA-6`) et la pondération réellement notée voyage avec lui,
 * pour que l'écran puisse dire « sur 65 % de la grille » au lieu de laisser
 * comparer un demi-score à un score entier. La redistribution des poids d'un
 * critère « non applicable » est `HRP-084`, et n'a pas sa place ici.
 */

import { arrondirDivision } from '../calculs/arrondi';
import { PONDERATION_TOTALE, type EchelleLue } from './modele.schema';

// ---------------------------------------------------------------------------
// Unités
// ---------------------------------------------------------------------------

/**
 * Une note en **centièmes de point** : 4,20 s'écrit `420`.
 *
 * La même unité que `Evaluation.scoreHundredths`, et ce n'est pas un hasard :
 * une note et un score se comparent, et deux unités les auraient fait
 * diverger au premier affichage.
 *
 * Les notes sont **saisies** en demi-points (`HRP-075`) — c'est le
 * vocabulaire du produit, et 3,7 n'y existe pas. Le moteur, lui, raisonne en
 * centièmes : il calcule sur ce qui est enregistré, il ne redit pas ce que la
 * saisie a déjà refusé.
 */
export const NOTE_PAR_POINT = 100;

/** Contributions exactes, en **millionièmes de point** (100 × 10 000). */
export const CONTRIBUTION_PAR_POINT = 1_000_000;

/** Scores en centièmes de point, comme la colonne qui les porte. */
export const SCORE_PAR_POINT = 100;

/** Pourcentages en dixièmes de pour cent : 81,4 % s'écrit `814`. */
export const POURCENTAGE_PAR_CENT = 10;

/** Traduit une note enregistrée en demi-points vers l'unité du moteur. */
export function noteCentiemesDepuisDemiPoints(demiPoints: number): number {
  return demiPoints * 50;
}

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

/** Un critère de la grille, avec la note qu'il a reçue — ou aucune. */
export interface CritereNote {
  critereId: string;
  /**
   * Le libellé **au moment du calcul**.
   *
   * Il est recopié dans le détail conservé, comme l'historique professionnel
   * stocke des libellés et non des identifiants (`HRP-043`) : un critère
   * renommé ne doit pas réécrire une évaluation close.
   */
  libelle: string;
  /** Pondération en centièmes de pour cent ; la grille en totalise 10 000. */
  ponderationCentiemes: number;
  /** `RG-EVA-04` : obligatoire par défaut. */
  obligatoire: boolean;
  /** Note en centièmes de point, `null` tant que rien n'est saisi. */
  noteCentiemes: number | null;
  /**
   * `HRP-084` — le critère est **sans objet** pour cette personne.
   *
   * À distinguer d'une note manquante : écarté, il sort du dénominateur et
   * ne compte pas comme un oubli. « Encadrement d'équipe » n'a pas de sens
   * pour un contributeur individuel — le noter 1 le pénaliserait, le noter 5
   * fausserait son score.
   */
  nonApplicable?: boolean | undefined;
}

// ---------------------------------------------------------------------------
// Sortie
// ---------------------------------------------------------------------------

/**
 * La part d'un critère dans le score (`CA-2`).
 *
 * `contributionMillioniemes` est **exacte** : `note × pondération`, sans le
 * moindre arrondi. Elle se lit en divisant par `CONTRIBUTION_PAR_POINT`, et
 * l'additionner aux autres redonne la somme d'où le score est tiré — ce
 * qu'une contribution arrondie ne permettrait plus.
 */
export interface ContributionCritere {
  critereId: string;
  libelle: string;
  /** La pondération **de la grille**, telle qu'elle y est écrite. */
  ponderationCentiemes: number;
  /**
   * `CA-6` — la pondération **effectivement appliquée**, après redistribution.
   *
   * Égale à la précédente quand rien n'est écarté. Elle est ici pour être
   * **lue** : le score, lui, se calcule sans elle (voir l'en-tête).
   */
  ponderationEffectiveCentiemes: number;
  noteCentiemes: number;
  contributionMillioniemes: number;
}

/** `CA-2`, `CA-5` — un critère écarté et la raison qui l'a écarté. */
export interface CritereExclu {
  critereId: string;
  libelle: string;
  ponderationCentiemes: number;
}

/** Un critère attendu et non renseigné (`CA-6`, et `CA-3` de `HRP-082`). */
export interface CritereManquant {
  critereId: string;
  libelle: string;
  obligatoire: boolean;
}

/**
 * Le résultat complet : le score, et de quoi l'expliquer sans le refaire.
 *
 * C'est cet objet qui est **conservé** sur l'évaluation (`Evaluation.
 * scoreDetail`). Il se lit seul, deux ans plus tard, sans jointure et sans
 * la grille sous les yeux.
 */
export interface ScoreCalcule {
  /** Score pondéré en centièmes de point ; `null` si rien n'est noté. */
  scoreCentiemes: number | null;
  /** Pourcentage en dixièmes de pour cent ; `null` avec le score. */
  pourcentageDixiemes: number | null;
  /** Le maximum de l'échelle, recopié : le pourcentage ne se relit pas sans lui. */
  echelleMaximum: number;
  /** Somme exacte des contributions, en millionièmes de point. */
  sommeMillioniemes: number;
  /** `CA-6` — un critère manque : le score n'est pas comparable. */
  provisoire: boolean;
  /** Pondération effectivement notée, en centièmes de pour cent. */
  ponderationNoteeCentiemes: number;
  /**
   * `CA-5` — la **base de calcul** : somme des pondérations applicables.
   *
   * 10 000 quand rien n'est écarté. Elle voyage dans la réponse plutôt que
   * d'être seulement appliquée : comparer deux scores calculés sur des bases
   * différentes sans le dire reviendrait à comparer deux grilles en les
   * présentant comme une seule (`HRP-071`, le repli qui voyage, même règle).
   */
  baseCentiemes: number;
  /** Forme courte du même fait, calculée **avec** la base et jamais à côté. */
  redistribue: boolean;
  criteresExclus: readonly CritereExclu[];
  criteresManquants: readonly CritereManquant[];
  contributions: readonly ContributionCritere[];
}

/** `CA-4` — en deçà, le score ne mesure plus grand-chose. */
export const BASE_MINIMALE_CENTIEMES = 5_000;

// ---------------------------------------------------------------------------
// Le calcul — RG-EVA-04
// ---------------------------------------------------------------------------

/**
 * `score = Σ (note × pondération)`, arrondi à deux décimales **en fin de
 * calcul** ; `pourcentage = score ÷ maximum de l'échelle`, à une décimale.
 *
 * Fonction **pure**, sans base ni horloge : c'est ce qui rend `CA-3`
 * mécanique — recalculer une évaluation d'il y a un an, c'est rappeler cette
 * fonction avec les mêmes entrées, et les mêmes entrées existent encore
 * parce que la version du modèle est figée sur l'évaluation (`HRP-078`) et
 * qu'une grille en service ne se modifie plus (`HRP-080`).
 */
export function calculerScore(
  echelle: Pick<EchelleLue, 'maximum'>,
  criteres: readonly CritereNote[],
): ScoreCalcule {
  const criteresExclus: CritereExclu[] = [];
  const criteresManquants: CritereManquant[] = [];
  const retenus: CritereNote[] = [];
  let baseCentiemes = 0;

  for (const critere of criteres) {
    // `HRP-084` — écarté, le critère sort du **dénominateur**. C'est là, et
    // nulle part ailleurs, que la redistribution a lieu.
    if (critere.nonApplicable === true) {
      criteresExclus.push({
        critereId: critere.critereId,
        libelle: critere.libelle,
        ponderationCentiemes: critere.ponderationCentiemes,
      });
      continue;
    }

    baseCentiemes += critere.ponderationCentiemes;
    if (critere.noteCentiemes === null) {
      criteresManquants.push({
        critereId: critere.critereId,
        libelle: critere.libelle,
        obligatoire: critere.obligatoire,
      });
      continue;
    }
    retenus.push(critere);
  }

  const effectives = ponderationsEffectives(
    criteres.filter((critere) => critere.nonApplicable !== true),
    baseCentiemes,
  );

  const contributions: ContributionCritere[] = [];
  let sommeMillioniemes = 0;
  let ponderationNoteeCentiemes = 0;

  for (const critere of retenus) {
    // Exact, et conservé exact : aucun arrondi n'a lieu ici (`CA-4`).
    const contributionMillioniemes = (critere.noteCentiemes ?? 0) * critere.ponderationCentiemes;
    sommeMillioniemes += contributionMillioniemes;
    ponderationNoteeCentiemes += critere.ponderationCentiemes;

    contributions.push({
      critereId: critere.critereId,
      libelle: critere.libelle,
      ponderationCentiemes: critere.ponderationCentiemes,
      ponderationEffectiveCentiemes: effectives.get(critere.critereId) ?? 0,
      noteCentiemes: critere.noteCentiemes ?? 0,
      contributionMillioniemes,
    });
  }

  /*
   * Le dénominateur est la **base applicable** et non cent : c'est toute la
   * redistribution de `RG-EVA-04`, et elle est exacte parce qu'elle ne passe
   * par aucun poids réécrit. Sans exclusion, `baseCentiemes` vaut 10 000 et
   * la formule est celle de `HRP-083`, inchangée.
   *
   * Rien de noté n'est pas zéro : zéro est une note qu'on a pu donner.
   */
  const scoreCentiemes =
    contributions.length === 0 || baseCentiemes === 0
      ? null
      : arrondirDivision(sommeMillioniemes, baseCentiemes);

  return {
    scoreCentiemes,
    pourcentageDixiemes:
      scoreCentiemes === null ? null : pourcentageDepuisScore(scoreCentiemes, echelle.maximum),
    echelleMaximum: echelle.maximum,
    sommeMillioniemes,
    provisoire: criteresManquants.length > 0,
    ponderationNoteeCentiemes,
    baseCentiemes,
    redistribue: criteresExclus.length > 0,
    criteresExclus,
    criteresManquants,
    contributions,
  };
}

/**
 * `CA-1`, `CA-6` — les pondérations **effectivement appliquées**.
 *
 * `poids_i ÷ Σ(poids applicables) × 10 000`, au plus fort reste : la division
 * tombe rarement juste, et des poids arrondis chacun de son côté
 * totaliseraient 99,99 % ou 100,01 % — une grille dont les poids ne font pas
 * tout à fait cent est exactement ce que `RG-EVA-03` refuse, et la voir
 * affichée ferait douter du score.
 *
 * Le reste est attribué aux **plus forts restes**, à égalité au plus gros
 * poids, puis à l'ordre de la grille : il faut une règle totale, sinon deux
 * exécutions pourraient répartir différemment le même centième.
 */
export function ponderationsEffectives(
  applicables: readonly { critereId: string; ponderationCentiemes: number }[],
  baseCentiemes: number,
): Map<string, number> {
  const effectives = new Map<string, number>();
  if (baseCentiemes <= 0 || applicables.length === 0) return effectives;

  const parts = applicables.map((critere, rang) => {
    const exact = critere.ponderationCentiemes * PONDERATION_TOTALE;
    return {
      critereId: critere.critereId,
      rang,
      ponderationCentiemes: critere.ponderationCentiemes,
      plancher: Math.floor(exact / baseCentiemes),
      reste: exact % baseCentiemes,
    };
  });

  let attribue = 0;
  for (const part of parts) {
    effectives.set(part.critereId, part.plancher);
    attribue += part.plancher;
  }

  const aRepartir = PONDERATION_TOTALE - attribue;
  const ordre = [...parts].sort(
    (a, b) =>
      b.reste - a.reste || b.ponderationCentiemes - a.ponderationCentiemes || a.rang - b.rang,
  );
  for (let rang = 0; rang < aRepartir; rang += 1) {
    const part = ordre[rang % ordre.length];
    if (part) effectives.set(part.critereId, (effectives.get(part.critereId) ?? 0) + 1);
  }

  return effectives;
}

/**
 * `CA-5` — le pourcentage est une fraction du **maximum de l'échelle**.
 *
 * Il part du score **publié** et non de la somme exacte : voir l'en-tête du
 * fichier. Sur une échelle de 1 à 10, un score de 8,14 vaut 81,4 % ; sur une
 * échelle de 1 à 5, 4,07 vaut la même chose.
 */
export function pourcentageDepuisScore(scoreCentiemes: number, echelleMaximum: number): number {
  if (echelleMaximum <= 0) return 0;
  return arrondirDivision(scoreCentiemes * POURCENTAGE_PAR_CENT, echelleMaximum);
}
