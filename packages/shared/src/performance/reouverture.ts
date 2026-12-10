/**
 * Réouverture d'une évaluation arrêtée (HRP-087, `RG-EVA-06`, `CA-EVA-04`,
 * `TST-016`).
 *
 * Cinq décisions portent ce fichier.
 *
 * **Rouvrir est un pas en arrière, déclaré comme une table.** `REOUVERTURES`
 * nomme, pour chaque statut, celui d'où il vient — et rien d'autre. Une
 * destination choisie au cas par cas aurait fini par autoriser
 * `FINALISEE → BROUILLON` d'un côté et `NON_REALISEE → SOUMISE` de l'autre,
 * c'est-à-dire par inventer des états qu'aucun geste n'a produits. La table
 * est le miroir exact de la machine à états qui avance : `HRP-036` avait
 * posé que les pas en avant sont un **ordre** et non des couples ; ici les
 * pas en arrière sont des **couples**, parce que revenir en arrière n'est
 * jamais ordinaire et que chacun doit être décidé.
 *
 * **Une réouverture défait exactement ce que le geste qu'elle annule avait
 * écrit.** Finaliser pose un horodatage ; rouvrir l'efface. Soumettre pose
 * une date de soumission et fige un score ; rouvrir les efface. La clôture
 * n'a posé qu'un statut ; rouvrir ne rend que le statut. Laisser une date de
 * finalisation sur une évaluation rouverte aurait fait coexister « finalisée
 * le 3 mars » et « en cours de saisie », et c'est la première qu'un rapport
 * aurait lue.
 *
 * **Le motif est le geste.** Vingt caractères au moins — le double de ce
 * qu'exige un refus de congé (`HRP-062`), et pour la même raison portée plus
 * loin : rouvrir défait une décision déjà notifiée à l'évalué, sur laquelle
 * une recommandation de prime peut s'être fondée. « erreur » n'explique
 * rien ; c'est ce texte-là qu'on relira des mois plus tard.
 *
 * **L'historique se compose, il ne se stocke pas.** Les cycles successifs se
 * lisent dans le journal d'audit, qui est en ajout seul (`HRP-026`) et qui
 * porte déjà les deux faits — la finalisation avec son score, la réouverture
 * avec son motif. Une seconde table « cycles » aurait fini par ne pas dire
 * la même chose que le journal, et c'est le journal qu'une contestation vient
 * relire (`HRP-038`, `HRP-043` : le rapport est dérivé, jamais stocké).
 *
 * **La visibilité de l'évalué est une forme, pas un drapeau** (`CA-3`,
 * `HRP-072`, même arbitrage) : elle se déduit du statut et de la politique de
 * campagne. Il n'existe donc aucune colonne « visible » à remettre à faux en
 * rouvrant, ni aucun chemin par lequel on oublierait de le faire.
 */

import { z } from 'zod';
import type { StatutEvaluation } from './campagne.schema';

// ---------------------------------------------------------------------------
// Le motif — CA-2
// ---------------------------------------------------------------------------

/**
 * `CA-2` — vingt caractères au moins.
 *
 * **Le double d'un motif de refus de congé** (`HRP-062`, `JUSTIFICATION_MIN`),
 * et ce n'est pas une surenchère : refuser un congé se justifie devant une
 * personne, rouvrir une évaluation finalisée défait un acte de gestion déjà
 * notifié à l'évalué, sur lequel une recommandation de prime a pu se fonder
 * (`CA-7`). « erreur » n'explique rien, et c'est ce texte-là qu'on relira.
 */
export const MOTIF_REOUVERTURE_MIN = 20;
export const MOTIF_REOUVERTURE_MAX = 2_000;

/**
 * Le corps de la réouverture (`CA-2`, `CA-7`).
 *
 * `.strict()` : aucun autre champ, et surtout aucun statut d'arrivée choisi
 * par l'appelant — la destination est une **table** (`REOUVERTURES`), pas un
 * paramètre. Un client qui enverrait `statut` croirait qu'il sert, et le
 * refuser vaut mieux que l'ignorer (`HRP-068`, `HRP-072`, même règle).
 */
export const reouvertureSchema = z
  .object({
    motif: z.string().trim().min(MOTIF_REOUVERTURE_MIN).max(MOTIF_REOUVERTURE_MAX),
    /**
     * `CA-7` — l'impact a été lu et assumé.
     *
     * Exigé **seulement** quand il y en a un : demander une confirmation à
     * chaque réouverture en aurait fait une case qu'on coche sans lire, et
     * vidé l'avertissement de son sens (`HRP-079`, même arbitrage sur les
     * anomalies bloquantes).
     */
    confirmeImpact: z.boolean().optional(),
  })
  .strict();

export type ReouvertureInput = z.infer<typeof reouvertureSchema>;

// ---------------------------------------------------------------------------
// Le pas en arrière — CA-3, spécification technique
// ---------------------------------------------------------------------------

/**
 * D'où vient chaque statut (`CA-3`).
 *
 * Trois couples et trois seulement :
 *
 * - `FINALISEE → SOUMISE` est le cas du ticket. Les RH défont **leur** acte ;
 *   la copie du manager, elle, reste rendue — la défaire aussi serait un
 *   second geste, et confondre les deux aurait renvoyé au manager une
 *   évaluation qu'on voulait seulement relire ;
 * - `SOUMISE → BROUILLON` est la suite promise par `HRP-082`, dont le message
 *   de lecture seule dit déjà « demandez une réouverture » devant une
 *   évaluation soumise. Sans ce couple, cette phrase ne menait nulle part ;
 * - `NON_REALISEE → A_FAIRE` est la suite promise par `HRP-086`, qui range
 *   `NON_REALISEE` parmi les statuts verrouillés en notant que rouvrir la
 *   saisie d'une évaluation jamais rendue « demande la même décision qu'une
 *   réouverture ».
 *
 * `A_FAIRE` et `BROUILLON` ne mènent nulle part : rien n'a été arrêté, il n'y
 * a rien à défaire.
 */
export const REOUVERTURES: Readonly<Record<StatutEvaluation, StatutEvaluation | null>> = {
  A_FAIRE: null,
  BROUILLON: null,
  SOUMISE: 'BROUILLON',
  FINALISEE: 'SOUMISE',
  /**
   * La clôture a confondu `A_FAIRE` et `BROUILLON` (`marquageCloture`), et
   * rouvrir ne peut donc pas restituer celui des deux qui était vrai.
   * `A_FAIRE` est le seul des deux qu'on puisse affirmer : il décrit un
   * travail attendu, ce que la réouverture rétablit précisément. Les réponses
   * déjà saisies ne sont pas perdues pour autant — elles sont toujours là, et
   * le premier enregistrement remettra l'évaluation en `BROUILLON`.
   */
  NON_REALISEE: 'A_FAIRE',
  /**
   * `HRP-088`, `CA-7` — une évaluation annulée ne se rouvre pas.
   *
   * Les trois autres couples défont une **décision** — finaliser, soumettre,
   * clôturer. L'annulation, elle, ne défait rien : elle constate que
   * l'évalué a quitté l'entreprise, et rouvrir la saisie renverrait évaluer
   * quelqu'un qui n'est plus là. Une réembauche est un **nouveau dossier**
   * (`HRP-036`), donc une nouvelle évaluation.
   */
  ANNULEE: null,
};

/** `CA-3` — le statut après réouverture, ou `null` s'il n'y a rien à rouvrir. */
export function statutApresReouverture(statut: StatutEvaluation): StatutEvaluation | null {
  return REOUVERTURES[statut];
}

/**
 * Ce que la réouverture **défait**, selon le geste qu'elle annule.
 *
 * Fonction pure et non une suite de `if` dans le service : c'est une règle
 * métier — « rouvrir efface ce que le geste annulé avait écrit » — et elle
 * s'éprouve sur un tableau de cas, sans base.
 */
export interface DefaitsParReouverture {
  /** Efface l'horodatage de finalisation (`evaluation_finalisee_datee_check`). */
  finalisation: boolean;
  /** Efface la date de soumission et le score figé : plus rien n'est rendu. */
  soumission: boolean;
}

export function defaitsParReouverture(statut: StatutEvaluation): DefaitsParReouverture {
  return {
    finalisation: statut === 'FINALISEE',
    // Une évaluation jamais rendue n'a ni date de soumission ni score figé :
    // il n'y a rien à effacer, et l'écrire quand même aurait fait croire à un
    // geste (`HRP-039`, même règle sur l'audit).
    soumission: statut === 'SOUMISE',
  };
}

// ---------------------------------------------------------------------------
// Le verdict — CA-1, CA-2
// ---------------------------------------------------------------------------

/**
 * Ce que la réouverture répond, et **deux verdicts plutôt qu'un booléen**
 * (`HRP-085`, `HRP-086`, même forme) : le refus doit se corriger.
 */
export const VERDICTS_REOUVERTURE = ['REOUVRABLE', 'RIEN_A_ROUVRIR'] as const;

export type VerdictReouverture = (typeof VERDICTS_REOUVERTURE)[number];

export function verdictReouverture(statut: StatutEvaluation): VerdictReouverture {
  return REOUVERTURES[statut] === null ? 'RIEN_A_ROUVRIR' : 'REOUVRABLE';
}

// ---------------------------------------------------------------------------
// La visibilité de l'évalué — CA-3, RG-EVA-08
// ---------------------------------------------------------------------------

/**
 * L'évalué peut-il lire son évaluation (`CA-3`, `RG-EVA-08`) ?
 *
 * **Une forme, pas un drapeau.** `CA-3` demande qu'une évaluation rouverte
 * cesse d'être visible « jusqu'à nouvelle finalisation » : en faire une
 * colonne aurait créé l'endroit où l'on oublie de la remettre à faux, et deux
 * vérités sur ce que l'évalué voit. Ici il n'y a qu'une vérité — une
 * évaluation est visible parce qu'elle est **finalisée**, et rouvrir la rend
 * invisible sans que personne y touche.
 *
 * La politique de campagne (`HRP-086`) reste la seconde condition : une
 * entreprise peut arrêter les évaluations sans les partager.
 */
export function evaluationVisibleParEvalue(
  statut: StatutEvaluation,
  campagne: { visibleParEmploye: boolean },
): boolean {
  return statut === 'FINALISEE' && campagne.visibleParEmploye;
}

// ---------------------------------------------------------------------------
// L'impact — CA-7
// ---------------------------------------------------------------------------

/**
 * Ce qu'une réouverture va défaire, annoncé **avant** d'être fait (`CA-7`).
 *
 * L'aperçu est un **endpoint** et non un calcul du navigateur (`HRP-057`,
 * `HRP-060`, même arbitrage) : les recommandations de prime liées se comptent
 * en base, et la confirmation est exigée **au serveur**. Un avertissement qui
 * ne vit qu'à l'écran n'est pas un avertissement — il disparaît au premier
 * appel direct à l'API, qui est précisément le chemin qu'on prend quand on
 * est pressé.
 */
export interface ImpactReouverture {
  statut: StatutEvaluation;
  /** `null` quand il n'y a rien à rouvrir : l'écran n'offre alors pas le geste. */
  statutApres: StatutEvaluation | null;
  /** Le score figé qu'on s'apprête à défaire, en centièmes de point. */
  scoreCentiemes: number | null;
  /** L'évalué cesse-t-il de voir son évaluation ? */
  visibiliteRetiree: boolean;
  /**
   * `CA-7` — recommandations de prime fondées sur cette évaluation (R2).
   *
   * Comptées, jamais recalculées : le recalcul des primes dépendantes est
   * **hors périmètre** et reste à `HRP-120`. Zéro tant que la table n'existe
   * pas, et le comptage la décrit déjà (`HRP-075`, même technique).
   */
  recommandationsPrime: number;
  /** Forme courte du même fait, calculée **avec** le compte et jamais à côté. */
  confirmationRequise: boolean;
}

// ---------------------------------------------------------------------------
// L'historique des cycles — CA-4, CA-5
// ---------------------------------------------------------------------------

/**
 * Un cycle : une finalisation, et la réouverture qui l'a défaite.
 *
 * Les deux moitiés peuvent manquer, et cela se lit :
 *
 * - **sans finalisation** — la réouverture portait sur une évaluation soumise
 *   ou non réalisée, qu'aucun acte des RH n'avait arrêtée ;
 * - **sans réouverture** — c'est le cycle courant, celui qui tient encore.
 */
export interface CycleEvaluation {
  /** `CA-5` — le rang, à partir de 1 : l'ordre est le fait qu'on vient lire. */
  rang: number;
  finaliseeLe: string | null;
  finaliseePar: string | null;
  /** Le score arrêté sur ce cycle, en centièmes de point (`HRP-083`). */
  scoreCentiemes: number | null;
  rouverteLe: string | null;
  rouvertePar: string | null;
  /** `CA-1`, `CA-2` — le motif, tel qu'il a été écrit. */
  motif: string | null;
  statutApres: StatutEvaluation | null;
}

export interface HistoriqueEvaluation {
  id: string;
  statut: StatutEvaluation;
  cycles: readonly CycleEvaluation[];
}

/** Les deux faits que le journal d'audit porte, réduits à ce qu'un cycle lit. */
export interface EvenementCycle {
  type: 'FINALISATION' | 'REOUVERTURE';
  le: string;
  acteurUserId: string | null;
  scoreCentiemes: number | null;
  motif: string | null;
  statutApres: StatutEvaluation | null;
}

/**
 * Compose les cycles depuis les faits du journal (`CA-4`, `CA-5`).
 *
 * **Fonction pure**, éprouvée sans base : « dans quel ordre tout cela
 * s'est-il passé ? » est une question de lecture, pas de requête. Les
 * événements arrivent **triés par date croissante** — c'est le journal qui
 * trie, une seconde fois ici aurait fini par trier différemment (`HRP-065`,
 * même règle).
 *
 * Une finalisation sur un cycle déjà finalisé — ce que rien ne produit
 * aujourd'hui — ouvre un cycle de plus plutôt que d'écraser le précédent :
 * perdre un fait serait pire que d'en montrer un de trop.
 */
export function composerCycles(evenements: readonly EvenementCycle[]): CycleEvaluation[] {
  const cycles: CycleEvaluation[] = [];
  let courant: CycleEvaluation | null = null;

  const ouvrir = (): CycleEvaluation => {
    const cycle: CycleEvaluation = {
      rang: cycles.length + 1,
      finaliseeLe: null,
      finaliseePar: null,
      scoreCentiemes: null,
      rouverteLe: null,
      rouvertePar: null,
      motif: null,
      statutApres: null,
    };
    cycles.push(cycle);
    return cycle;
  };

  for (const evenement of evenements) {
    if (evenement.type === 'FINALISATION') {
      if (courant === null || courant.finaliseeLe !== null) courant = ouvrir();
      courant.finaliseeLe = evenement.le;
      courant.finaliseePar = evenement.acteurUserId;
      courant.scoreCentiemes = evenement.scoreCentiemes;
      continue;
    }

    if (courant === null) courant = ouvrir();
    courant.rouverteLe = evenement.le;
    courant.rouvertePar = evenement.acteurUserId;
    courant.motif = evenement.motif;
    courant.statutApres = evenement.statutApres;
    // Le score du cycle est celui qu'on vient de défaire : la finalisation
    // l'a posé, mais une réouverture d'évaluation soumise n'en a pas eu.
    courant.scoreCentiemes ??= evenement.scoreCentiemes;
    courant = null;
  }

  return cycles;
}
