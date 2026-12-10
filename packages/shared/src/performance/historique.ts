/**
 * Historique de performance (HRP-094, `PERF-HIS-001`, `EXI-PER-09`).
 *
 * Comparer deux évaluations d'une même personne, c'est presque toujours
 * comparer deux grilles. Six décisions portent ce fichier.
 *
 * **Le contenu utile n'est pas la courbe des scores globaux, c'est
 * l'évolution par critère** : « où a-t-il progressé, où stagne-t-il » ne se
 * lit pas sur un chiffre unique. La comparaison est donc une fonction à part
 * entière, et non une soustraction faite à l'écran.
 *
 * **Deux scores de grilles différentes ne sont pas directement
 * comparables**, et l'écran doit le dire plutôt que tracer une courbe
 * trompeuse (`HRP-084`, la base de calcul qui voyage ; `HRP-071`, le repli
 * qui voyage — même règle : ce qui nuance un chiffre voyage **avec** lui).
 * L'avertissement est donc une **donnée de la comparaison**, pas une mention
 * que l'interface déciderait d'afficher.
 *
 * **Les critères s'apparient par leur libellé normalisé, jamais par leur
 * identifiant.** Versionner une grille duplique ses critères (`HRP-075`) :
 * « Qualité du travail » version 2 et version 3 sont deux lignes d'`id`
 * différents. Un appariement par `id` n'aurait donc **jamais** rien trouvé
 * en commun, ce qui est exactement le contraire de `CA-3`. La normalisation
 * est celle de l'annuaire (`normaliserPourRecherche`) et non une seconde :
 * deux normalisations finissent par ne pas rapprocher les mêmes mots.
 *
 * **Un libellé ambigu n'est pas apparié.** Si un même libellé normalisé
 * apparaît deux fois dans une grille, l'appariement ne sait pas quelle note
 * répond à quelle note — et comparer la mauvaise serait pire que ne rien
 * comparer : le critère part dans les non communs.
 *
 * **Deux notes sur deux échelles ne se soustraient pas.** Un écart par
 * critère n'a de sens qu'à échelle égale ; sur des échelles différentes il
 * vaut `null` et non zéro. Le **pourcentage**, lui, se compare toujours : il
 * est déduit du score publié (`HRP-083`) et rapporté à l'échelle de sa
 * propre grille, donc sans unité.
 *
 * **Aucun commentaire, pour personne** (`CA-5`). Ni points forts, ni axes
 * d'amélioration, ni note complémentaire, ni compte rendu d'entretien :
 * `PeriodeEvaluee` n'a aucun champ où ils entreraient. « Sans les
 * commentaires internes RH » cesse d'être une consigne de relecture pour
 * devenir une impossibilité de structure (`HRP-072`, `HRP-090`, `HRP-091`,
 * même technique) — et le risque qu'un champ optionnel finisse rempli
 * « parce qu'il est là » disparaît avec le champ.
 */

import { z } from 'zod';
import { normaliserPourRecherche } from '../employes/annuaire.schema';

// ---------------------------------------------------------------------------
// Ce qu'une période porte
// ---------------------------------------------------------------------------

/** Au-delà, ce n'est plus un parcours, c'est une archive. */
export const PERIODES_HISTORIQUE_MAX = 20;

/**
 * Un critère tel que l'évaluation l'a figé (`HRP-083`).
 *
 * Libellé et pondération sont **recopiés** du détail conservé, jamais relus
 * depuis la grille : un critère renommé ne doit pas réécrire le passé
 * (`HRP-043`, même règle).
 */
export interface CritereEvalue {
  libelle: string;
  ponderationCentiemes: number;
  /** Note en centièmes de point. `null` : non notée, ou critère écarté. */
  noteCentiemes: number | null;
  /** `HRP-084`, `CA-6` — le critère était **sans objet** pour cette personne. */
  nonApplicable: boolean;
}

/**
 * Une évaluation arrêtée, telle que l'historique la lit.
 *
 * **Finalisées seulement** : un score provisoire changerait entre deux
 * lectures, et `RG-EVA-08` ne rend lisible que ce qui est arrêté
 * (`HRP-089`, même borne).
 */
export interface PeriodeEvaluee {
  evaluationId: string;
  campagneId: string;
  campagne: string;
  /** La période **évaluée**, celle dont on parle — pas la fenêtre de saisie. */
  periodeDebut: string;
  periodeFin: string;
  /** La **version** de grille figée sur l'évaluation (`HRP-078`). */
  modeleId: string;
  modele: string;
  modeleVersion: number;
  echelleMaximum: number;
  scoreCentiemes: number;
  pourcentageDixiemes: number;
  /** `RG-EVA-09` — toujours rendu ; `null` seulement s'il n'y a personne. */
  evaluateur: string | null;
  finaliseeLe: string;
  /** `HRP-084`, `CA-6` — des critères ont été écartés : la base n'est pas 100 %. */
  redistribue: boolean;
  criteres: readonly CritereEvalue[];
}

/**
 * L'historique complet d'un dossier.
 *
 * **Ordre chronologique croissant** : un parcours se lit de gauche à droite,
 * à l'inverse des « scores antérieurs » de `PERF-REV-002` (`HRP-089`) qui
 * regardent en arrière depuis une évaluation en cours.
 */
export interface HistoriquePerformance {
  employeId: string;
  periodes: readonly PeriodeEvaluee[];
  /**
   * Les périodes dont la grille diffère de la précédente (`CA-3`).
   *
   * **Calculées au serveur et transportées**, parce que la rupture visuelle
   * du graphique et l'avertissement de la comparaison doivent dire la même
   * chose : deux détections séparées auraient fini par ne pas tomber au même
   * endroit (`HRP-080`, `HRP-084`, même règle).
   */
  ruptures: readonly string[];
}

// ---------------------------------------------------------------------------
// Relire le détail figé — HRP-083
// ---------------------------------------------------------------------------

const critereFigeSchema = z.object({
  libelle: z.string(),
  ponderationCentiemes: z.number().int(),
  noteCentiemes: z.number().int().optional(),
});

/**
 * Le détail conservé sur l'évaluation, relu **en repassant par un schéma**.
 *
 * Une colonne JSON n'a pas de forme garantie (`HRP-078`, même précaution
 * sur les critères d'éligibilité) : une évaluation figée avant l'ajout d'un
 * champ en porterait un de moins, et l'historique lirait `undefined` là où
 * il attend une liste. Ce qui ne se relit pas n'est pas inventé — la période
 * garde son score et n'offre simplement aucun critère à comparer.
 */
export const scoreFigeSchema = z.object({
  redistribue: z.boolean().optional(),
  contributions: z.array(critereFigeSchema).optional(),
  criteresExclus: z.array(critereFigeSchema).optional(),
  criteresManquants: z.array(critereFigeSchema.partial({ ponderationCentiemes: true })).optional(),
});

export type ScoreFige = z.infer<typeof scoreFigeSchema>;

/**
 * Les critères d'une période, depuis le détail figé.
 *
 * **Triés par pondération décroissante puis par libellé** : les trois listes
 * du détail (notés, écartés, manquants) ne portent pas d'ordre commun, et le
 * critère qui pèse le plus est celui qu'on lit d'abord. Un ordre stable est
 * ce qui permet de poser deux périodes côte à côte.
 */
export function criteresDepuisLeDetail(detail: unknown): CritereEvalue[] {
  const lu = scoreFigeSchema.safeParse(detail ?? {});
  if (!lu.success) return [];

  const criteres: CritereEvalue[] = [
    ...(lu.data.contributions ?? []).map((critere) => ({
      libelle: critere.libelle,
      ponderationCentiemes: critere.ponderationCentiemes,
      noteCentiemes: critere.noteCentiemes ?? null,
      nonApplicable: false,
    })),
    // Écarté : il **perd sa note** (`HRP-084`), et la rendre ici laisserait
    // croire à un jugement sans effet.
    ...(lu.data.criteresExclus ?? []).map((critere) => ({
      libelle: critere.libelle,
      ponderationCentiemes: critere.ponderationCentiemes,
      noteCentiemes: null,
      nonApplicable: true,
    })),
    ...(lu.data.criteresManquants ?? []).map((critere) => ({
      libelle: critere.libelle,
      ponderationCentiemes: critere.ponderationCentiemes ?? 0,
      noteCentiemes: null,
      nonApplicable: false,
    })),
  ];

  return criteres.sort(
    (a, b) =>
      b.ponderationCentiemes - a.ponderationCentiemes || a.libelle.localeCompare(b.libelle, 'fr'),
  );
}

/** `CA-6` — l'évaluation a-t-elle écarté des critères ? */
export function aDesCriteresEcartes(detail: unknown): boolean {
  const lu = scoreFigeSchema.safeParse(detail ?? {});
  if (!lu.success) return false;
  return lu.data.redistribue === true || (lu.data.criteresExclus ?? []).length > 0;
}

// ---------------------------------------------------------------------------
// Les ruptures de grille — CA-3
// ---------------------------------------------------------------------------

/**
 * Les périodes dont la grille diffère de la précédente.
 *
 * La **première n'est jamais une rupture** : il n'y a rien avant elle, et la
 * marquer ferait commencer toute courbe par un avertissement.
 */
export function rupturesDeModele(periodes: readonly PeriodeEvaluee[]): string[] {
  const ruptures: string[] = [];
  for (let index = 1; index < periodes.length; index += 1) {
    const precedente = periodes[index - 1];
    const courante = periodes[index];
    if (precedente && courante && precedente.modeleId !== courante.modeleId) {
      ruptures.push(courante.evaluationId);
    }
  }
  return ruptures;
}

// ---------------------------------------------------------------------------
// La comparaison — CA-2, CA-3
// ---------------------------------------------------------------------------

/**
 * Ce qui rend une comparaison fragile.
 *
 * Une **liste déclarée** et non un booléen « comparable » (`HRP-080`,
 * `HRP-088`, même règle) : « la grille a changé » et « l'échelle a changé »
 * n'appellent pas la même précaution de lecture, et une seule mention pour
 * les deux aurait caché la plus grave.
 */
export const AVERTISSEMENTS_COMPARAISON = ['MODELE_DIFFERENT', 'ECHELLE_DIFFERENTE'] as const;

export type AvertissementComparaison = (typeof AVERTISSEMENTS_COMPARAISON)[number];

/** Ce qu'une comparaison dit d'un critère commun. */
export const ETATS_EVOLUTION = ['COMPARABLE', 'NON_NOTE', 'NON_APPLICABLE'] as const;

export type EtatEvolution = (typeof ETATS_EVOLUTION)[number];

export interface EvolutionCritere {
  libelle: string;
  avantCentiemes: number | null;
  apresCentiemes: number | null;
  /** `null` quand les deux notes ne se soustraient pas. */
  ecartCentiemes: number | null;
  etat: EtatEvolution;
}

export interface ComparaisonPeriodes {
  avantId: string;
  apresId: string;
  /** Les deux périodes portent-elles la **même version** de grille ? */
  memeModele: boolean;
  avertissements: readonly AvertissementComparaison[];
  /**
   * L'écart de pourcentage, en dixièmes de point de pourcentage.
   *
   * **Toujours calculé, même d'une grille à l'autre** : c'est la seule
   * grandeur sans unité des deux côtés, puisque chaque score est rapporté à
   * sa propre échelle. Il voyage avec ses avertissements, qui disent de quoi
   * il faut se méfier — le taire aurait laissé l'écran sans rien à montrer
   * là où `CA-3` demande une mise en garde, pas un vide.
   */
  ecartPourcentageDixiemes: number;
  /** Les critères **communs**, appariés par libellé (`CA-2`, `CA-3`). */
  criteres: readonly EvolutionCritere[];
  /** Libellés présents d'un seul côté : ils ne se comparent pas. */
  seulementAvant: readonly string[];
  seulementApres: readonly string[];
}

/**
 * Indexe les critères par libellé normalisé, en **écartant les ambiguïtés**.
 *
 * Un libellé présent deux fois ne peut pas être apparié : on ne saurait pas
 * quelle note répond à quelle note.
 */
function parLibelle(criteres: readonly CritereEvalue[]): Map<string, CritereEvalue | null> {
  const index = new Map<string, CritereEvalue | null>();
  for (const critere of criteres) {
    const cle = normaliserPourRecherche(critere.libelle);
    // `null` marque l'ambiguïté : vu deux fois, donc inutilisable.
    index.set(cle, index.has(cle) ? null : critere);
  }
  return index;
}

function etatDe(avant: CritereEvalue, apres: CritereEvalue): EtatEvolution {
  if (avant.nonApplicable || apres.nonApplicable) return 'NON_APPLICABLE';
  if (avant.noteCentiemes === null || apres.noteCentiemes === null) return 'NON_NOTE';
  return 'COMPARABLE';
}

/**
 * Compare deux périodes (`CA-2`, `CA-3`).
 *
 * L'ordre des arguments est celui du temps : `avant` précède `apres`, et
 * l'écart est `apres − avant` — un progrès est positif.
 */
export function comparerPeriodes(
  avant: PeriodeEvaluee,
  apres: PeriodeEvaluee,
): ComparaisonPeriodes {
  const memeModele = avant.modeleId === apres.modeleId;
  const memeEchelle = avant.echelleMaximum === apres.echelleMaximum;

  const avertissements: AvertissementComparaison[] = [];
  if (!memeModele) avertissements.push('MODELE_DIFFERENT');
  if (!memeEchelle) avertissements.push('ECHELLE_DIFFERENTE');

  const indexAvant = parLibelle(avant.criteres);
  const indexApres = parLibelle(apres.criteres);

  const criteres: EvolutionCritere[] = [];
  const seulementAvant: string[] = [];
  const seulementApres: string[] = [];

  for (const critere of avant.criteres) {
    const cle = normaliserPourRecherche(critere.libelle);
    const visAVis = indexApres.get(cle);
    // Ambigu d'un côté ou de l'autre : il ne se compare pas.
    if (!visAVis || indexAvant.get(cle) === null) {
      seulementAvant.push(critere.libelle);
      continue;
    }

    const etat = etatDe(critere, visAVis);
    criteres.push({
      // Le libellé **de la période récente** : c'est le nom d'aujourd'hui.
      libelle: visAVis.libelle,
      avantCentiemes: critere.noteCentiemes,
      apresCentiemes: visAVis.noteCentiemes,
      ecartCentiemes:
        etat === 'COMPARABLE' && memeEchelle
          ? (visAVis.noteCentiemes as number) - (critere.noteCentiemes as number)
          : null,
      etat,
    });
  }

  for (const critere of apres.criteres) {
    const cle = normaliserPourRecherche(critere.libelle);
    const visAVis = indexAvant.get(cle);
    if (!visAVis || indexApres.get(cle) === null) seulementApres.push(critere.libelle);
  }

  return {
    avantId: avant.evaluationId,
    apresId: apres.evaluationId,
    memeModele,
    avertissements,
    ecartPourcentageDixiemes: apres.pourcentageDixiemes - avant.pourcentageDixiemes,
    criteres,
    seulementAvant,
    seulementApres,
  };
}
