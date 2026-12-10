/**
 * Suivi d'une campagne d'évaluation (HRP-092, `PERF-OVR-001`, `EXI-PER-08`).
 *
 * Poste de pilotage des RH pendant une campagne : où en est-on, qui n'a pas
 * rendu, et qui rend systématiquement la veille de l'échéance.
 *
 * Six décisions portent ce fichier.
 *
 * **« Rendues » et non « finalisées » sur la ligne d'un manager.** La
 * synthèse compte les **finalisées**, parce que c'est l'avancement de la
 * *campagne* et que `HRP-081` le compte déjà ainsi ; la ligne d'un manager
 * compte les **soumises**, parce qu'elle mesure *le manager*. Finaliser est
 * l'acte des RH (`HRP-086`), et l'imputer à l'évaluateur lui reprocherait
 * l'attente d'un autre — exactement ce que « soumise n'est jamais en
 * retard » refusait déjà (`HRP-081`). Les deux chiffres coexistent sur le
 * même écran, et c'est pourquoi la répartition par statut de `CA-1` y
 * figure : elle rend la différence lisible au lieu de la laisser deviner.
 *
 * **Le délai moyen est en centièmes de jour entiers.** Une moyenne est
 * l'endroit où le flottant s'invite (`HRP-057`, même arbitrage sur les
 * demi-journées) — et c'est aussi pourquoi l'agrégation ne se fait pas par
 * un `AVG` SQL, qui rend un `double precision`.
 *
 * **Le délai se compte du lancement à la soumission**, en jours civils,
 * comme la spécification le dit. Une soumission le jour même vaut zéro :
 * c'est un délai nul, pas une absence de délai.
 *
 * **Une évaluation jamais rendue n'entre pas dans la moyenne.** Lui
 * attribuer le délai jusqu'à aujourd'hui ferait baisser la moyenne d'un
 * manager chaque fois qu'il rend enfin, ce qui se lit à l'envers ; et lui
 * attribuer zéro récompenserait l'abandon. Le retard, lui, se compte à part
 * — c'est précisément la colonne d'à côté.
 *
 * **Les groupes sont les mêmes des deux côtés.** Managers et départements
 * sont deux clés sur la même liste de lignes : une seconde fonction
 * d'agrégation aurait fini par ne pas compter le retard de la même façon.
 *
 * **La ligne « sans évaluateur » est en tête**, à l'inverse du département
 * sans nom de `HRP-078`, qui va en queue : un département absent est une
 * case à part, une évaluation sans évaluateur est un travail que personne
 * ne fera (`HRP-088`). Elle ne se relance pas — il n'y a personne à
 * relancer —, elle se reconfie, sur le dossier (`RG-EVA-01`).
 */

import { z } from 'zod';
import {
  STATUTS_A_RENDRE,
  evaluationEnRetard,
  progressionDe,
  type Progression,
} from './evaluation.schema';
import { PONDERATION_TOTALE } from './modele.schema';
import { STATUTS_EVALUATION, type StatutCampagne, type StatutEvaluation } from './campagne.schema';
import { joursEcoules } from '../conges/calendrier';

// ---------------------------------------------------------------------------
// Ce que le suivi lit
// ---------------------------------------------------------------------------

/**
 * Une évaluation, telle que l'agrégation la regarde.
 *
 * Volontairement pauvre : ni note, ni score, ni commentaire. Le suivi compte
 * et date, il ne lit pas les copies — et ce qu'une structure ne porte pas ne
 * peut pas fuir (`HRP-072`, `HRP-090`, même technique).
 */
export interface LigneSuivi {
  statut: StatutEvaluation;
  /** `null` quand l'évalué a perdu son manager sans remplaçant (`HRP-088`). */
  evaluateurId: string | null;
  evaluateurNom: string | null;
  departementId: string | null;
  departement: string | null;
  /** Date civile de soumission. `null` tant que rien n'a été rendu. */
  soumiseLe: string | null;
}

/**
 * Une ligne du détail, par manager (`CA-2`) ou par département.
 *
 * `progression` porte le dénominateur et les cas particuliers — non
 * réalisées, annulées — que `HRP-081` et `HRP-086` ont déjà arbitrés ; les
 * recompter ici aurait fait une seconde définition de « combien reste-t-il
 * à faire ».
 */
export interface GroupeSuivi {
  /** `null` : sans évaluateur (`HRP-088`) ou sans département (`HRP-078`). */
  id: string | null;
  /** Libellé. `null` avec `id` : c'est l'écran qui nomme le cas. */
  nom: string | null;
  /** Attribuées, annulées comprises — ce que `progression.total` exclut. */
  attribuees: number;
  /** Soumises **ou** finalisées : ce que l'évaluateur a rendu. */
  rendues: number;
  /** Encore à rendre — ce sur quoi porte une relance (`CA-3`). */
  aRendre: number;
  /** Encore à rendre, échéance atteinte (`HRP-081`). */
  enRetard: number;
  /** Moyenne des délais de soumission, en centièmes de jour. */
  delaiMoyenCentiemes: number | null;
  progression: Progression;
}

/** La zone de synthèse (`CA-1`, `CA-6`). */
export interface SyntheseSuivi {
  /** Finalisées sur attendues, par `progressionDe` (`HRP-081`). */
  progression: Progression;
  /** Le compte, statut par statut — `CA-1` le demande nommément. */
  parStatut: Readonly<Record<StatutEvaluation, number>>;
  /** Rendues, tous évaluateurs confondus. */
  rendues: number;
  aRendre: number;
  enRetard: number;
  delaiMoyenCentiemes: number | null;
  /**
   * Jours civils jusqu'à la clôture des saisies, **signés** : négatif, c'est
   * un dépassement (`HRP-046`, même lecture). `null` hors campagne lancée —
   * un décompte devant une campagne close décrirait une attente qui n'existe
   * plus, et devant un brouillon une échéance que rien n'a encore ouverte.
   */
  joursRestants: number | null;
}

/** La campagne, réduite à ce que l'écran de suivi en dit. */
export interface CampagneSuivie {
  id: string;
  nom: string;
  statut: StatutCampagne;
  /** `null` tant que la campagne est en brouillon. */
  lanceeLe: string | null;
  clotureLe: string;
}

/**
 * Le suivi entier, **en un appel** (`HRP-069`, `HRP-081`, même raison) : les
 * trois zones voyagent ensemble, parce qu'un écran qui afficherait sa
 * synthèse sans son détail laisserait croire que le détail est vide.
 */
export interface SuiviCampagne {
  campagne: CampagneSuivie;
  synthese: SyntheseSuivi;
  parEvaluateur: readonly GroupeSuivi[];
  parDepartement: readonly GroupeSuivi[];
  /**
   * `CA-4` — les évaluateurs déjà relancés aujourd'hui.
   *
   * L'écran grise le bouton plutôt que de le laisser cliquer vers un refus.
   * Il voyage **avec** le suivi : un second appel aurait permis d'afficher
   * le tableau sans savoir qui a déjà été prévenu, c'est-à-dire de relancer
   * à l'aveugle (`HRP-062`, même arbitrage sur le contexte de décision).
   */
  relancesDuJour: readonly string[];
}

// ---------------------------------------------------------------------------
// Règles
// ---------------------------------------------------------------------------

/**
 * Les statuts où l'évaluateur **a rendu sa copie**.
 *
 * Une liste déclarée et non « tout sauf à faire » (`HRP-080`, `HRP-088`,
 * même règle) : une négation aurait compté comme rendu tout statut ajouté
 * demain. `NON_REALISEE` n'en est pas — personne ne l'a faite (`HRP-086`) —
 * et `ANNULEE` non plus : elle n'avait plus d'objet (`HRP-088`), et la
 * compter comme rendue créditerait le manager d'un travail qui n'a pas eu
 * lieu, là où `progressionDe` se contente de la sortir du dénominateur.
 */
export const STATUTS_RENDUS: readonly StatutEvaluation[] = ['SOUMISE', 'FINALISEE'];

export function evaluationRendue(statut: StatutEvaluation): boolean {
  return STATUTS_RENDUS.includes(statut);
}

/**
 * Le délai d'une soumission, en jours civils depuis le lancement.
 *
 * `null` quand il n'y a rien à mesurer : campagne pas lancée, ou copie pas
 * rendue. Une soumission **antérieure** au lancement est impossible — les
 * évaluations naissent au lancement — mais une donnée reprise de travers ne
 * doit pas rendre un délai négatif qui ferait baisser une moyenne : elle
 * vaut alors zéro.
 */
export function delaiDeSoumission(
  lanceeLe: string | null,
  soumiseLe: string | null,
): number | null {
  if (lanceeLe === null || soumiseLe === null) return null;
  return Math.max(0, joursEcoules(lanceeLe, soumiseLe));
}

/**
 * La moyenne des délais, en **centièmes de jour entiers**.
 *
 * `null` sur une liste vide : « aucune soumission » n'est pas « zéro jour »,
 * et afficher 0,00 devant un manager qui n'a rien rendu en ferait le plus
 * rapide du tableau (`HRP-083`, « rien de noté n'est pas zéro »).
 */
export function delaiMoyenCentiemes(delais: readonly number[]): number | null {
  if (delais.length === 0) return null;
  const somme = delais.reduce((total, delai) => total + delai, 0);
  return Math.round((somme * 100) / delais.length);
}

/**
 * Jours restants avant la clôture des saisies (`CA-1`).
 *
 * **Calculés au serveur** : l'horloge d'un poste mal réglé ne décide de rien
 * (`HRP-046`, `HRP-081`, même règle).
 */
export function joursRestants(
  statut: StatutCampagne,
  clotureLe: string,
  aujourdhui: string,
): number | null {
  return statut === 'LANCEE' ? joursEcoules(aujourdhui, clotureLe) : null;
}

// ---------------------------------------------------------------------------
// Agrégation
// ---------------------------------------------------------------------------

/** Ce qui s'accumule par groupe, avant d'être réduit en `GroupeSuivi`. */
interface Accumulateur {
  id: string | null;
  nom: string | null;
  statuts: StatutEvaluation[];
  rendues: number;
  enRetard: number;
  delais: number[];
}

/**
 * L'agrégation, une fois pour les deux clés.
 *
 * Elle prend un **extracteur** plutôt qu'un champ, pour que l'appelant
 * nomme la population qu'il regarde ; mais elle ne compte qu'une fois, et
 * c'est tout l'intérêt : managers et départements ne peuvent pas diverger
 * sur ce qu'est un retard.
 */
function grouper(
  lignes: readonly LigneSuivi[],
  cle: (ligne: LigneSuivi) => { id: string | null; nom: string | null },
  lanceeLe: string | null,
  clotureLe: string,
  aujourdhui: string,
): GroupeSuivi[] {
  const groupes = new Map<string, Accumulateur>();

  for (const ligne of lignes) {
    const { id, nom } = cle(ligne);
    const accumulateur = groupes.get(id ?? '') ?? {
      id,
      nom,
      statuts: [],
      rendues: 0,
      enRetard: 0,
      delais: [],
    };

    accumulateur.statuts.push(ligne.statut);
    if (evaluationRendue(ligne.statut)) accumulateur.rendues += 1;
    if (evaluationEnRetard(ligne.statut, clotureLe, aujourdhui)) accumulateur.enRetard += 1;

    const delai = delaiDeSoumission(lanceeLe, ligne.soumiseLe);
    if (delai !== null) accumulateur.delais.push(delai);

    groupes.set(id ?? '', accumulateur);
  }

  return [...groupes.values()].map(reduire).sort(parPriorite);
}

function reduire(accumulateur: Accumulateur): GroupeSuivi {
  return {
    id: accumulateur.id,
    nom: accumulateur.nom,
    attribuees: accumulateur.statuts.length,
    rendues: accumulateur.rendues,
    // Calculé **avec** le reste et jamais à côté (`HRP-080`, `HRP-084`) :
    // un `aRendre` séparé aurait pu valoir zéro devant un retard non nul.
    aRendre: aRendreParmi(accumulateur.statuts),
    enRetard: accumulateur.enRetard,
    delaiMoyenCentiemes: delaiMoyenCentiemes(accumulateur.delais),
    progression: progressionDe(accumulateur.statuts.map((statut) => ({ statut }))),
  };
}

/**
 * Ordre **déclaré** (`HRP-079`, même règle) : le cas sans titulaire d'abord,
 * puis le retard le plus lourd, puis l'alphabet. Un ordre d'insertion aurait
 * suivi le tri SQL, et la ligne qu'on vient chercher se serait retrouvée au
 * milieu.
 */
function parPriorite(a: GroupeSuivi, b: GroupeSuivi): number {
  if (a.id === null) return b.id === null ? 0 : -1;
  if (b.id === null) return 1;
  if (a.enRetard !== b.enRetard) return b.enRetard - a.enRetard;
  return (a.nom ?? '').localeCompare(b.nom ?? '', 'fr');
}

/** Le détail par manager (`CA-2`). */
export function suiviParEvaluateur(
  lignes: readonly LigneSuivi[],
  lanceeLe: string | null,
  clotureLe: string,
  aujourdhui: string,
): GroupeSuivi[] {
  return grouper(
    lignes,
    (ligne) => ({ id: ligne.evaluateurId, nom: ligne.evaluateurNom }),
    lanceeLe,
    clotureLe,
    aujourdhui,
  );
}

/** Le détail par département, sur les mêmes lignes et le même comptage. */
export function suiviParDepartement(
  lignes: readonly LigneSuivi[],
  lanceeLe: string | null,
  clotureLe: string,
  aujourdhui: string,
): GroupeSuivi[] {
  return grouper(
    lignes,
    (ligne) => ({ id: ligne.departementId, nom: ligne.departement }),
    lanceeLe,
    clotureLe,
    aujourdhui,
  );
}

/**
 * La synthèse (`CA-1`, `CA-6`).
 *
 * Le compte par statut part d'une table **totale** — tous les statuts à
 * zéro — et non des seuls statuts rencontrés : une campagne close sans
 * aucune non réalisée doit afficher « 0 non réalisée » et non rien du tout,
 * `CA-6` demandant précisément qu'on les voie.
 */
export function synthetiser(
  lignes: readonly LigneSuivi[],
  campagne: CampagneSuivie,
  aujourdhui: string,
): SyntheseSuivi {
  const parStatut = Object.fromEntries(STATUTS_EVALUATION.map((statut) => [statut, 0])) as Record<
    StatutEvaluation,
    number
  >;
  const delais: number[] = [];
  let rendues = 0;
  let enRetard = 0;

  for (const ligne of lignes) {
    parStatut[ligne.statut] += 1;
    if (evaluationRendue(ligne.statut)) rendues += 1;
    if (evaluationEnRetard(ligne.statut, campagne.clotureLe, aujourdhui)) enRetard += 1;

    const delai = delaiDeSoumission(campagne.lanceeLe, ligne.soumiseLe);
    if (delai !== null) delais.push(delai);
  }

  return {
    progression: progressionDe(lignes.map((ligne) => ({ statut: ligne.statut }))),
    parStatut,
    rendues,
    aRendre: aRendreParmi(lignes.map((ligne) => ligne.statut)),
    enRetard,
    delaiMoyenCentiemes: delaiMoyenCentiemes(delais),
    joursRestants: joursRestants(campagne.statut, campagne.clotureLe, aujourdhui),
  };
}

// ---------------------------------------------------------------------------
// Relance manuelle — CA-3, CA-4
// ---------------------------------------------------------------------------

export const REFUS_RELANCE = {
  /** `CA-4` — ce manager a déjà été relancé aujourd'hui. */
  DEJA_RELANCE: 'relance-deja-envoyee',
  /** Il n'a plus rien à rendre : le relancer serait un reproche sans objet. */
  SANS_OBJET: 'relance-sans-objet',
  /** La campagne n'est pas lancée : il n'y a rien à rendre, ou plus rien. */
  CAMPAGNE_FERMEE: 'relance-campagne-fermee',
  /**
   * L'évaluateur n'a pas de compte : il n'y a personne à joindre.
   *
   * **Refusé et non consigné en silence** : une relance qui ne part nulle
   * part n'est pas une relance, et l'inscrire au journal ferait croire
   * qu'on a prévenu quelqu'un qui n'a rien reçu (`HRP-038`, `HRP-080`,
   * même refus de consigner un geste qui n'a pas eu lieu).
   */
  SANS_DESTINATAIRE: 'relance-sans-destinataire',
} as const;

/**
 * Ce qu'une relance désigne : **un évaluateur**, et rien d'autre.
 *
 * `.strict()` refuse tout autre sélecteur plutôt que de l'ignorer
 * (`HRP-072`, `HRP-081`, même règle) : un `?tous=true` qui passerait
 * inaperçu enverrait quarante courriels que personne n'a demandés.
 */
export const relancerCampagneSchema = z.object({ evaluateurId: z.uuid() }).strict();

export type RelancerCampagneInput = z.infer<typeof relancerCampagneSchema>;

/** Ce que la relance rend : qui a été relancé, sur quoi, et quand. */
export interface RelanceEnvoyee {
  evaluateurId: string;
  nom: string;
  /** Évaluations encore à rendre au moment de l'envoi. */
  aRendre: number;
  /** Dont en retard (`HRP-081`). */
  enRetard: number;
  /** Jour civil de l'envoi : c'est lui qui ferme la journée (`CA-4`). */
  envoyeeLe: string;
}

/**
 * Ce qu'un évaluateur a **encore à rendre** (`CA-3`).
 *
 * `STATUTS_A_RENDRE` est la liste de `HRP-081` — celle qui décide déjà du
 * retard —, et non une seconde définition : relancer quelqu'un sur une copie
 * qu'il a rendue serait exactement le reproche que « soumise n'est jamais en
 * retard » écartait.
 */
export function aRendreParmi(statuts: readonly StatutEvaluation[]): number {
  return statuts.filter((statut) => STATUTS_A_RENDRE.includes(statut)).length;
}

/**
 * Le taux de complétion, en pour cent entiers, pour l'affichage.
 *
 * Dérivé des centièmes de pour cent et jamais recalculé à côté (`HRP-080`,
 * `HRP-084`, même règle) : deux arrondis séparés auraient affiché 82 % dans
 * la synthèse et 83 % sur la ligne qui la compose.
 */
export function pourcentDe(pourcentageCentiemes: number): number {
  return Math.round((pourcentageCentiemes * 100) / PONDERATION_TOTALE);
}
