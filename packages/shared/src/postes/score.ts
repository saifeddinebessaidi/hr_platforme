/**
 * Moteur de correspondance interne, **explicable** (`HRP-110`,
 * `EXI-POS-04`, `RG-POS-02`, `TST-022`).
 *
 * `RG-POS-02` pose la limite : la correspondance **est une aide, elle ne
 * décide pas**. Cinq décisions font que ce n'est pas une consigne de
 * relecture mais la forme du moteur.
 *
 * **Le score ne voyage jamais seul.** `CorrespondanceInterne` n'a pas de
 * champ « score » qu'on pourrait lire sans le reste : les compétences
 * présentes, les manquantes, les écarts de niveau et les quatre
 * contributions sont **dans le même objet**, et il n'existe aucune
 * projection qui les perde (`HRP-072`, `HRP-090`, `HRP-091`, la
 * confidentialité comme forme — ici l'explicabilité). `CA-1` cesse d'être
 * une consigne : le chiffre est inséparable de ce qui le compose.
 *
 * **Aucun seuil n'exclut personne** (`CA-4`). Le moteur **classe**, il ne
 * filtre pas : un dossier sans aucune compétence requise sort avec un score
 * bas et une liste de manquantes — qui est l'information la plus actionnable,
 * puisqu'elle devient un plan de développement (`HRP-126`). Il n'y a
 * d'ailleurs aucun paramètre de seuil dans cette signature : un filtre qu'on
 * n'écrit pas ne s'active pas par erreur.
 *
 * **Une composante sans objet change le dénominateur, elle ne vaut pas
 * zéro** (`HRP-084`, même arithmétique). Un poste qui n'exprime aucune
 * compétence souhaitée ne doit pas plafonner tout le monde à 80 % : la
 * composante sort de la base, et la proportionnalité reste exacte sans
 * arrondi intermédiaire.
 *
 * **Arithmétique entière de bout en bout** (ADR 0001, `HRP-083`) : acquis,
 * pondérations, apports et score vivent en **centièmes de pour cent**. Un
 * score flottant comparé à un seuil aurait classé deux dossiers identiques
 * dans deux ordres selon le jour.
 *
 * **Déterministe par construction** (`CA-8`) : fonction pure, aucun aléa,
 * aucun modèle appris, et les listes sont **ordonnées** — deux exécutions
 * rendent le même objet, octet pour octet.
 */

import { arrondirDivision } from '../calculs/arrondi';
import { etatPonderations, PONDERATION_TOTALE } from '../performance/modele.schema';
import {
  couvertureCompetences,
  type CompetencePourCorrespondance,
  type EcartNiveau,
  type ExigencePourCorrespondance,
} from './correspondance';

// ---------------------------------------------------------------------------
// Les quatre composantes
// ---------------------------------------------------------------------------

/**
 * Les composantes du score, **déclarées** et dans leur ordre d'affichage.
 *
 * Une liste et non « tout ce qui a une pondération » : c'est elle qui rend
 * `Record` total le typage des pondérations, si bien qu'une cinquième
 * composante ajoutée demain sans sa pondération ne compile pas (`HRP-080`,
 * `HRP-088`, `HRP-095`, même refus de la négation).
 */
export const COMPOSANTES_CORRESPONDANCE = [
  'COMPETENCES_REQUISES',
  'COMPETENCES_SOUHAITEES',
  'EXPERIENCE_DOMAINE',
  'ANCIENNETE_POSTE',
] as const;

export type ComposanteCorrespondance = (typeof COMPOSANTES_CORRESPONDANCE)[number];

/** Les pondérations, en centièmes de pour cent. Somme = 10 000 (`CA-3`). */
export type PonderationsCorrespondance = Readonly<Record<ComposanteCorrespondance, number>>;

/** 50 / 20 / 20 / 10, comme la spécification du ticket. */
export const PONDERATIONS_CORRESPONDANCE_PAR_DEFAUT: PonderationsCorrespondance = {
  COMPETENCES_REQUISES: 5_000,
  COMPETENCES_SOUHAITEES: 2_000,
  EXPERIENCE_DOMAINE: 2_000,
  ANCIENNETE_POSTE: 1_000,
};

/**
 * À partir de quelle durée une composante de temps vaut 100 %.
 *
 * **Des constantes et non des réglages** (`HRP-046`, `HRP-066`, `HRP-108`) :
 * ce sont les **pondérations** que `CA-3` rend configurables, pas les
 * barèmes — en ouvrir six au lieu de quatre aurait donné un moteur dont deux
 * entreprises ne pourraient plus comparer les scores, alors que le ticket
 * demande précisément un calcul qu'on explique.
 *
 * Cinq ans dans le domaine : au-delà, l'expérience supplémentaire ne
 * distingue plus deux candidats sur ce seul critère. Trois ans dans le poste
 * actuel : c'est une mesure de **disponibilité à bouger**, pas de mérite —
 * quelqu'un arrivé il y a deux mois n'est pas un mauvais candidat, il est un
 * candidat qu'on vient de placer ailleurs.
 */
export const EXPERIENCE_DOMAINE_PLEINE_MOIS = 60;
export const ANCIENNETE_POSTE_PLEINE_MOIS = 36;

// ---------------------------------------------------------------------------
// Entrée et sortie
// ---------------------------------------------------------------------------

/**
 * Un dossier, réduit à ce que le score regarde.
 *
 * Les deux durées sont **fournies**, pas calculées ici : elles se lisent dans
 * l'historique professionnel (`HRP-043`), et une fonction pure qui irait les
 * chercher ne serait plus pure. Le service les résout en deux requêtes
 * agrégées, jamais une par dossier (`CA-6`).
 */
export interface DossierPourCorrespondance {
  employeId: string;
  competences: readonly CompetencePourCorrespondance[];
  /** Mois révolus dans le **département du poste**, 0 s'il est ailleurs. */
  moisDansLeDomaine: number;
  /** Mois révolus dans son poste actuel. */
  moisDansLePosteActuel: number;
}

/**
 * Ce qu'une composante apporte, **et pourquoi** (`CA-2`).
 *
 * `acquis` est le niveau atteint sur la composante — « il couvre 60 % des
 * compétences requises » —, `apport` ce que cela pèse dans le score final.
 * Les deux sont rendus parce qu'ils ne répondent pas à la même question :
 * l'un se discute avec l'employé, l'autre explique le classement.
 */
export interface ContributionCorrespondance {
  composante: ComposanteCorrespondance;
  /** Niveau atteint, en centièmes de pour cent, ou `null` si sans objet. */
  acquisCentiemes: number | null;
  /** La pondération appliquée, **qui voyage avec le chiffre** (`HRP-084`). */
  ponderationCentiemes: number;
  /** Part du score final apportée, en centièmes de pour cent. */
  apportCentiemes: number;
  /**
   * `true` quand le poste ne pose pas la question (aucune compétence
   * souhaitée, par exemple) : la composante **sort de la base** au lieu de
   * compter zéro (`HRP-084`).
   */
  sansObjet: boolean;
}

export interface CorrespondanceInterne {
  employeId: string;
  /** Le score, en centièmes de pour cent — jamais seul (`CA-1`). */
  scoreCentiemes: number;
  /**
   * La base de calcul : somme des pondérations **applicables**.
   *
   * Elle voyage dans la réponse (`HRP-071`, `HRP-084`, `HRP-094` : ce qui
   * nuance un chiffre voyage avec lui) — comparer deux scores de bases
   * différentes sans le dire reviendrait à comparer deux grilles en les
   * présentant comme une seule.
   */
  baseCentiemes: number;
  /** Forme courte du même fait, **calculée avec la base** (`HRP-080`). */
  redistribue: boolean;
  contributions: readonly ContributionCorrespondance[];
  competencesPresentes: readonly string[];
  competencesManquantes: readonly string[];
  ecartsNiveau: readonly EcartNiveau[];
}

// ---------------------------------------------------------------------------
// Le calcul
// ---------------------------------------------------------------------------

/**
 * La somme des pondérations vaut-elle 100 % (`CA-3`) ?
 *
 * **La fonction de `HRP-076`, réutilisée telle quelle** : « la somme fait
 * cent » est la même question pour une grille d'évaluation et pour ce
 * moteur, et deux implantations auraient fini par ne pas refuser les mêmes
 * jeux — l'une tolérant 99,99 %, l'autre non. Elle rend l'**écart signé**,
 * ce qui permet au refus de dire de combien on s'écarte plutôt que « la
 * somme doit faire 100 % ».
 */
export function etatPonderationsCorrespondance(
  ponderations: PonderationsCorrespondance,
): ReturnType<typeof etatPonderations> {
  return etatPonderations(
    COMPOSANTES_CORRESPONDANCE.map((composante) => ({ ponderation: ponderations[composante] })),
  );
}

/**
 * Le score d'un dossier pour un poste (`CA-1`, `CA-2`, `CA-5`).
 *
 * L'ordre du calcul n'est pas indifférent : les **acquis** se calculent
 * d'abord, exacts, la **base** ensuite, et la division n'intervient qu'au
 * résultat. Pondérer chaque composante puis arrondir aurait introduit
 * l'écart de centièmes que `HRP-083` interdit.
 *
 * L'apport de chaque composante est **dérivé du même quotient** que le
 * score : la somme des apports fait donc le score à l'arrondi près, et non à
 * la louche — même arbitrage que `HRP-083`, qui laisse l'arrondi au seul
 * résultat.
 */
export function correspondanceInterne(
  exigences: readonly ExigencePourCorrespondance[],
  dossier: DossierPourCorrespondance,
  ponderations: PonderationsCorrespondance = PONDERATIONS_CORRESPONDANCE_PAR_DEFAUT,
): CorrespondanceInterne {
  const couverture = couvertureCompetences(exigences, dossier.competences);

  const acquis: Readonly<Record<ComposanteCorrespondance, number | null>> = {
    COMPETENCES_REQUISES: couverture.couvertureCentiemes,
    COMPETENCES_SOUHAITEES: couvertureSouhaitees(exigences, dossier.competences),
    EXPERIENCE_DOMAINE: proportion(dossier.moisDansLeDomaine, EXPERIENCE_DOMAINE_PLEINE_MOIS),
    ANCIENNETE_POSTE: proportion(dossier.moisDansLePosteActuel, ANCIENNETE_POSTE_PLEINE_MOIS),
  };

  /*
   * La base est la somme des pondérations **applicables** : écarter une
   * composante revient à diviser par moins, jamais à réécrire les autres
   * poids (`HRP-084`). Une pondération nulle n'est pas « sans objet » —
   * c'est une décision de l'entreprise, et la laisser dans la base ne change
   * rien au résultat puisqu'elle n'apporte rien.
   */
  const base = COMPOSANTES_CORRESPONDANCE.reduce(
    (total, composante) => (acquis[composante] === null ? total : total + ponderations[composante]),
    0,
  );
  const numerateur = COMPOSANTES_CORRESPONDANCE.reduce(
    (total, composante) => total + (acquis[composante] ?? 0) * ponderations[composante],
    0,
  );

  const contributions = COMPOSANTES_CORRESPONDANCE.map((composante) => {
    const valeur = acquis[composante];
    return {
      composante,
      acquisCentiemes: valeur,
      ponderationCentiemes: ponderations[composante],
      apportCentiemes:
        valeur === null || base === 0
          ? 0
          : arrondirDivision(valeur * ponderations[composante], base),
      sansObjet: valeur === null,
    };
  });

  return {
    employeId: dossier.employeId,
    scoreCentiemes: base === 0 ? 0 : arrondirDivision(numerateur, base),
    baseCentiemes: base,
    redistribue: base !== PONDERATION_TOTALE,
    contributions,
    competencesPresentes: [...couverture.competencesPresentes].sort(),
    competencesManquantes: [...couverture.competencesManquantes].sort(),
    ecartsNiveau: [...couverture.ecartsNiveau].sort((a, b) =>
      a.competenceId.localeCompare(b.competenceId),
    ),
  };
}

/**
 * Classe des dossiers pour un poste (`CA-1`, `CA-4`, `CA-8`).
 *
 * **Aucune exclusion** : la liste rendue compte exactement autant d'éléments
 * que de dossiers reçus. Le tri départage les ex æquo par identifiant, sans
 * quoi deux exécutions sur les mêmes données auraient pu rendre deux ordres
 * (`CA-8`).
 */
export function classerCorrespondances(
  exigences: readonly ExigencePourCorrespondance[],
  dossiers: readonly DossierPourCorrespondance[],
  ponderations: PonderationsCorrespondance = PONDERATIONS_CORRESPONDANCE_PAR_DEFAUT,
): readonly CorrespondanceInterne[] {
  return dossiers
    .map((dossier) => correspondanceInterne(exigences, dossier, ponderations))
    .sort((a, b) => b.scoreCentiemes - a.scoreCentiemes || a.employeId.localeCompare(b.employeId));
}

/**
 * La couverture des compétences **souhaitées**, ou `null` s'il n'y en a pas.
 *
 * Même règle de niveau partiel que les requises (`HRP-107`) : c'est la même
 * question posée sur une autre population d'exigences, et deux règles
 * auraient fini par ne pas compter le niveau 2 sur 3 de la même façon.
 */
function couvertureSouhaitees(
  exigences: readonly ExigencePourCorrespondance[],
  detenues: readonly CompetencePourCorrespondance[],
): number | null {
  const souhaitees = exigences
    .filter((exigence) => exigence.exigence === 'SOUHAITEE')
    .map((exigence) => ({ ...exigence, exigence: 'REQUISE' as const }));

  return souhaitees.length === 0
    ? null
    : couvertureCompetences(souhaitees, detenues).couvertureCentiemes;
}

/**
 * Une durée rapportée à son barème, plafonnée à 100 %.
 *
 * Jamais `null` : le temps est une question que tout poste pose, et zéro mois
 * est une réponse — à la différence d'un poste sans compétence souhaitée, où
 * la question n'est pas posée du tout.
 */
function proportion(mois: number, pleinMois: number): number {
  if (mois <= 0) return 0;
  return Math.min(arrondirDivision(mois * PONDERATION_TOTALE, pleinMois), PONDERATION_TOTALE);
}
