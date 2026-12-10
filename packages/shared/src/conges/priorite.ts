/**
 * Quelle règle d'acquisition s'applique à qui (HRP-057, CA-6).
 *
 * **Fonctions pures.** La priorité entre règles qui se chevauchent est une
 * comparaison de spécificité et une comparaison de dates : l'éprouver sur des
 * tableaux littéraux vaut mieux que de monter une entreprise, quatre
 * populations et trois versions pour vérifier un tri. L'aperçu d'impact
 * (`HRP-057`) et le moteur de soldes (`HRP-058`) appellent les mêmes
 * fonctions — deux implémentations finiraient par ne pas désigner la même
 * règle, et c'est l'employé qui verrait la différence sur son solde.
 *
 * **Une règle ciblée vise la population exacte, sans héritage.** Un
 * département parent ne couvre pas ses enfants : rien dans le modèle de
 * `HRP-056` ne porte cette notion, et l'inventer ici obligerait l'écran, la
 * simulation et le calcul des soldes à la réinventer chacun de leur côté. Une
 * entreprise qui veut couvrir une branche pose une règle par département, ou
 * une règle « pour tous » que les exceptions supplantent.
 */

import { versionApplicable, type VersionDatee } from './acquisition';
import { SPECIFICITE_CIBLE, type CibleRegle } from './politique.schema';

/** Ce qu'il faut savoir d'un employé pour dire si une règle le vise. */
export interface PopulationEmploye {
  siteId: string | null;
  departementId: string | null;
  gradeId: string | null;
}

/** Le minimum qu'une règle doit porter pour être arbitrée. */
export interface RegleCiblee extends VersionDatee {
  cible: CibleRegle;
  cibleId: string | null;
}

/** Désigne une population visée, indépendamment de la version. */
export interface CiblePopulation {
  cible: CibleRegle;
  cibleId: string | null;
}

/** Clé de regroupement d'une population visée. */
export function cleDeCible(cible: CiblePopulation): string {
  return `${cible.cible}:${cible.cibleId ?? ''}`;
}

/** La règle vise-t-elle cet employé ? */
export function regleVisePopulation(
  regle: CiblePopulation,
  population: PopulationEmploye,
): boolean {
  switch (regle.cible) {
    case 'TOUS':
      return true;
    case 'SITE':
      return population.siteId !== null && population.siteId === regle.cibleId;
    case 'DEPARTEMENT':
      return population.departementId !== null && population.departementId === regle.cibleId;
    case 'GRADE':
      return population.gradeId !== null && population.gradeId === regle.cibleId;
  }
}

/**
 * La règle qui s'applique à un employé à une date : **la plus spécifique
 * parmi celles qui ont déjà pris effet**.
 *
 * L'ordre des deux filtres n'est pas interchangeable. On choisit d'abord la
 * version en vigueur **dans chaque population**, puis la population la plus
 * spécifique parmi celles qui en ont une : une règle de grade dont la seule
 * version prend effet l'an prochain ne doit pas masquer la règle de site qui,
 * elle, s'applique aujourd'hui. L'inverse — prendre la population la plus
 * spécifique puis y chercher une version — laisserait l'employé sans règle du
 * tout, ce qui se lirait comme une politique absente.
 */
export function regleApplicablePourEmploye<T extends RegleCiblee>(
  regles: readonly T[],
  population: PopulationEmploye,
  ala: string,
): T | null {
  const parCible = new Map<string, T[]>();

  for (const regle of regles) {
    if (!regleVisePopulation(regle, population)) continue;
    const cle = cleDeCible(regle);
    const groupe = parCible.get(cle);
    if (groupe === undefined) parCible.set(cle, [regle]);
    else groupe.push(regle);
  }

  let choisie: T | null = null;

  for (const groupe of parCible.values()) {
    const enVigueur = versionApplicable(groupe, ala);
    if (enVigueur === null) continue;
    if (choisie === null || SPECIFICITE_CIBLE[enVigueur.cible] > SPECIFICITE_CIBLE[choisie.cible]) {
      choisie = enVigueur;
    }
  }

  return choisie;
}

/** Ce que l'arbitrage d'une population dit des autres (`CA-6`). */
export interface Arbitrage {
  /** Populations que celle-ci supplante : plus larges qu'elle. */
  supplante: CiblePopulation[];
  /** Populations qui la supplantent : plus spécifiques qu'elle. */
  supplanteePar: CiblePopulation[];
}

/**
 * Qui l'emporte, entre la population visée et celles déjà réglées (`CA-6`).
 *
 * L'avertissement ne **refuse rien** : un chevauchement est l'usage normal
 * d'une politique — « 22 jours pour tous, 25 pour les cadres » est exactement
 * deux règles qui se chevauchent. Ce qui serait fautif, c'est de l'enregistrer
 * sans savoir laquelle gagne.
 *
 * Deux populations de même spécificité ne se chevauchent pas : un employé n'a
 * qu'un site, qu'un département et qu'un grade. Elles sont donc ignorées.
 */
export function arbitrerLesCibles(
  visee: CiblePopulation,
  autres: readonly CiblePopulation[],
): Arbitrage {
  const rang = SPECIFICITE_CIBLE[visee.cible];
  const vue = new Set<string>([cleDeCible(visee)]);
  const arbitrage: Arbitrage = { supplante: [], supplanteePar: [] };

  for (const autre of autres) {
    const cle = cleDeCible(autre);
    if (vue.has(cle)) continue;
    vue.add(cle);

    const rangAutre = SPECIFICITE_CIBLE[autre.cible];
    if (rangAutre < rang) arbitrage.supplante.push(autre);
    else if (rangAutre > rang) arbitrage.supplanteePar.push(autre);
  }

  return arbitrage;
}
