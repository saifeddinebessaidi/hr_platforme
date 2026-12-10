/**
 * Choix de la version d'une règle, et barème d'ancienneté (HRP-056).
 *
 * **Fonctions pures**, sans base ni requête : ce sont elles que `CA-2` et
 * `CA-5` décrivent, et les éprouver sur des tableaux littéraux vaut mieux que
 * de monter une entreprise, un employé et trois versions de règle pour
 * vérifier une comparaison de dates. Le moteur de soldes (`HRP-058`) et
 * l'aperçu d'impact de l'écran (`HRP-057`) les appelleront toutes deux —
 * deux implémentations finiraient par ne plus répondre la même chose à la
 * même question, ce qu'un employé verrait avant nous.
 */

import type { ModeAcquisition, PalierAnciennete } from './politique.schema';

/** Le minimum qu'une version doit porter pour être choisie. */
export interface VersionDatee {
  version: number;
  dateEffet: string;
}

/**
 * La version applicable à une date : la plus récente **déjà prise d'effet**.
 *
 * Les dates civiles se comparent comme des chaînes — `YYYY-MM-DD` est
 * ordonné lexicographiquement — ce qui évite de construire des `Date` pour
 * une comparaison de jours et, avec elles, la question du fuseau.
 *
 * À date d'effet égale, le numéro de version tranche : deux versions peuvent
 * légitimement prendre effet le même jour (une correction immédiate d'une
 * politique saisie de travers), et la dernière enregistrée est celle qui
 * s'applique.
 *
 * Rend `null` quand aucune version n'a encore pris effet : c'est un état
 * normal — une politique votée en novembre pour janvier — et non une
 * anomalie.
 */
export function versionApplicable<T extends VersionDatee>(
  versions: readonly T[],
  ala: string,
): T | null {
  let choisie: T | null = null;

  for (const candidate of versions) {
    if (candidate.dateEffet > ala) continue;
    if (
      choisie === null ||
      candidate.dateEffet > choisie.dateEffet ||
      (candidate.dateEffet === choisie.dateEffet && candidate.version > choisie.version)
    ) {
      choisie = candidate;
    }
  }

  return choisie;
}

/**
 * Ancienneté en **années révolues**, à une date donnée.
 *
 * Comptée en jours civils UTC comme partout ailleurs dans le produit : une
 * date d'embauche est un jour, pas un instant, et passer par l'heure locale
 * du serveur ferait basculer un anniversaire d'un jour selon le fuseau de qui
 * l'a saisi. Le 29 février suit la règle du moteur : un embauché un
 * 29 février a trois ans le 1er mars d'une année non bissextile, jamais la
 * veille.
 *
 * Négatif impossible : avant son embauche, une personne a zéro année
 * d'ancienneté, pas moins que rien.
 */
export function anneesDAnciennete(dateEmbauche: string, ala: string): number {
  const embauche = jourUtc(dateEmbauche);
  const date = jourUtc(ala);

  let annees = date.getUTCFullYear() - embauche.getUTCFullYear();

  const anniversaire = Date.UTC(
    date.getUTCFullYear(),
    embauche.getUTCMonth(),
    embauche.getUTCDate(),
  );
  if (date.getTime() < anniversaire) annees -= 1;

  return annees < 0 ? 0 : annees;
}

/**
 * Le palier qui s'applique à une ancienneté : le dernier dont `ansMin` est
 * atteint.
 *
 * Le barème est lu sans supposer qu'il est trié — il l'est à l'écriture
 * (`incoherencesDeRegle`), mais une fonction pure qui ne tient que par une
 * promesse faite ailleurs se casse le jour où l'on importe un barème.
 */
export function palierPourAnciennete(
  bareme: readonly PalierAnciennete[],
  annees: number,
): PalierAnciennete | null {
  let choisi: PalierAnciennete | null = null;

  for (const palier of bareme) {
    if (palier.ansMin > annees) continue;
    if (choisi === null || palier.ansMin > choisi.ansMin) choisi = palier;
  }

  return choisi;
}

/** Ce qu'il faut connaître de l'employé pour appliquer une règle. */
export interface ContexteAcquisition {
  /** Date d'embauche du dossier, d'où se compte l'ancienneté (`CA-5`). */
  dateEmbauche: string;
  /** Date à laquelle on se place. */
  ala: string;
}

/** La part de règle que le calcul lit. */
export interface RegleApplicable {
  mode: ModeAcquisition;
  valeurDemiJournees: number;
  bareme: readonly PalierAnciennete[];
}

/**
 * Le droit **sur une année pleine**, en demi-journées (`CA-5`).
 *
 * Trois modes, une seule sortie : c'est ce qui permet à l'écran d'afficher
 * « 22 jours » quelle que soit la façon dont l'entreprise l'a exprimé.
 *
 *  • `FORFAIT_ANNUEL` rend la valeur telle quelle ;
 *  • `MENSUEL` la multiplie par douze — l'**étalement** mois par mois et son
 *    idempotence sont la tâche mensuelle de `HRP-058`, pas celle-ci ;
 *  • `ANCIENNETE` lit le barème à l'ancienneté de la personne à la date
 *    considérée, et rend zéro si aucun palier ne la couvre — refuser serait
 *    bloquer une paie de congés sur une politique incomplète, alors que zéro
 *    se voit à l'écran et se corrige.
 *
 * La **proratisation** d'une entrée ou d'une sortie en cours d'année
 * n'apparaît pas ici : elle dépend de la période de référence de l'entreprise,
 * que `HRP-058` porte avec les mouvements.
 */
export function droitAnnuelDemiJournees(
  regle: RegleApplicable,
  contexte: ContexteAcquisition,
): number {
  switch (regle.mode) {
    case 'FORFAIT_ANNUEL':
      return regle.valeurDemiJournees;
    case 'MENSUEL':
      return regle.valeurDemiJournees * 12;
    case 'ANCIENNETE': {
      const annees = anneesDAnciennete(contexte.dateEmbauche, contexte.ala);
      return palierPourAnciennete(regle.bareme, annees)?.demiJournees ?? 0;
    }
  }
}

function jourUtc(date: string): Date {
  const [annee, mois, jour] = date.split('-').map(Number);
  return new Date(Date.UTC(annee ?? 0, (mois ?? 1) - 1, jour ?? 1));
}
