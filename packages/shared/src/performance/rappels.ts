/**
 * Rappels automatiques aux évaluateurs en retard (HRP-093, `EXI-PER-08`).
 *
 * Six décisions portent ce fichier.
 *
 * **Un rappel par manager et par jour, et un seul.** `HRP-092` avait posé la
 * règle pour la relance manuelle : la clé d'idempotence est
 * `(entreprise, campagne, évaluateur, jour)`, sans le type. **Écart assumé**
 * avec la spécification du ticket, qui voulait la clé
 * `(campagne, manager, type, date)` — celle-ci est **plus stricte**, `CA-4`
 * est donc tenu a fortiori, et l'autre aurait autorisé trois courriels le
 * même matin, c'est-à-dire exactement l'outil qu'on filtre dans sa boîte de
 * réception.
 *
 * **La nature du rappel est enregistrée sans entrer dans la clé.** Elle sert
 * à relire ce qui est parti, et à savoir quand la relance d'échéance a eu
 * lieu pour la reprendre trois jours plus tard.
 *
 * **Quand plusieurs rappels tombent le même jour, le plus urgent
 * l'emporte**, et l'ordre est une **liste déclarée** et non une suite de
 * `if` (`HRP-080`, `HRP-088`, même règle).
 *
 * **Un seuil est un jour franchi, pas un jour atteint exactement.** Un
 * serveur arrêté une semaine doit rattraper, et « exactement J-7 » aurait
 * manqué le rappel sans que rien ne le dise (`HRP-038`, `HRP-046`, même
 * sélection : « échue et pas encore envoyée »). Un seuil déjà franchi et
 * déjà envoyé ne repart pas ; et quand deux seuils ont été franchis pendant
 * l'arrêt, c'est **le plus urgent** qui part — relancer à J-7 le jour de
 * l'échéance décrirait une urgence passée.
 *
 * **Le rappel est agrégé par manager.** Il n'existe aucune fonction qui
 * prenne une évaluation : l'entrée est une **charge** — un évaluateur, son
 * compte de copies en attente — et l'agrégation est donc une impossibilité
 * de structure plutôt qu'une consigne (`HRP-066`, `HRP-072`, `HRP-090`,
 * même technique).
 *
 * **Aucune donnée d'évaluation ne peut entrer dans un courriel** (`CA-7`) :
 * le gabarit unique de `HRP-066` n'a que trois textes fixes et un lien, et
 * les variables du type ne portent qu'un **nombre** et une **échéance**.
 */

import { joursEcoules } from '../conges/calendrier';

// ---------------------------------------------------------------------------
// Les natures de rappel
// ---------------------------------------------------------------------------

/**
 * Les natures de rappel, de la moins urgente à la plus urgente.
 *
 * `MANUELLE` est celle de `HRP-092` : elle n'est jamais produite par la
 * tâche, mais elle occupe la journée comme les autres — c'est tout l'objet
 * d'une clé qui ignore le type.
 */
export const NATURES_RAPPEL = [
  'MANUELLE',
  'OUVERTURE',
  'ECHEANCE_PROCHE',
  'ECHEANCE_DEPASSEE',
] as const;

export type NatureRappel = (typeof NATURES_RAPPEL)[number];

/**
 * Les natures que la **tâche** produit, du plus urgent au moins urgent.
 *
 * Une liste déclarée et non « tout sauf `MANUELLE` » (`HRP-080`) : une
 * négation aurait fait produire d'office toute nature ajoutée demain.
 */
export const NATURES_AUTOMATIQUES: readonly NatureRappel[] = [
  'ECHEANCE_DEPASSEE',
  'ECHEANCE_PROCHE',
  'OUVERTURE',
];

// ---------------------------------------------------------------------------
// Les seuils
// ---------------------------------------------------------------------------

/**
 * Les seuils par défaut, en jours **avant** la clôture des saisies.
 *
 * `7` et `0` : une semaine avant, puis le jour même. `CA-6` les configure à
 * `[14, 3]` et la tâche les respecte sans qu'une ligne change.
 */
export const SEUILS_RAPPEL_DEFAUT: readonly number[] = [7, 0];

/** Un seuil ne se place pas à plus d'un trimestre de l'échéance. */
export const SEUIL_RAPPEL_MAX = 90;

/** Au plus quatre seuils : au-delà, ce n'est plus un rappel, c'est du bruit. */
export const SEUILS_RAPPEL_MAX = 4;

/**
 * La cadence de reprise une fois l'échéance dépassée, en jours.
 *
 * **Une constante et non un réglage** : aucun critère n'en demandait un, et
 * une table sans écran est une promesse vide (`HRP-046`, `HRP-066`,
 * `HRP-079`, même arbitrage). Les seuils, eux, sont configurables parce que
 * `CA-6` l'exige nommément.
 */
export const CADENCE_RELANCE_JOURS = 3;

/**
 * Normalise une liste de seuils : entiers, décroissants, sans doublon.
 *
 * L'ordre décroissant est celui de l'urgence croissante, et c'est celui dans
 * lequel on les lit — « J-14 puis J-3 ».
 */
export function seuilsNormalises(seuils: readonly number[]): number[] {
  return [...new Set(seuils)].sort((a, b) => b - a);
}

// ---------------------------------------------------------------------------
// Ce que la tâche regarde
// ---------------------------------------------------------------------------

/**
 * La charge d'un évaluateur dans une campagne, telle que la tâche la lit.
 *
 * **Un évaluateur et un compte, jamais une liste d'évaluations** : c'est ce
 * qui rend l'agrégation de `CA-2` structurelle. Un manager avec huit copies
 * en retard est ici une ligne portant huit, et il n'existe aucun chemin par
 * lequel huit messages partiraient.
 */
export interface ChargeEvaluateur {
  evaluateurId: string;
  /** Copies encore à rendre — `A_FAIRE` et `BROUILLON` (`HRP-081`). */
  aRendre: number;
  /** Natures déjà envoyées à cet évaluateur pour cette campagne. */
  dejaEnvoyees: readonly NatureRappel[];
  /** Seuils déjà couverts par un rappel `ECHEANCE_PROCHE`. */
  seuilsCouverts: readonly number[];
  /** Jour du dernier rappel, toutes natures confondues. `null` si aucun. */
  dernierRappelLe: string | null;
  /** Jour du dernier `ECHEANCE_DEPASSEE`. `null` si aucun. */
  derniereRelanceLe: string | null;
}

/** La campagne, réduite à ce qui déclenche un rappel. */
export interface CampagneARappeler {
  ouvertureLe: string;
  clotureLe: string;
  seuils: readonly number[];
}

/** Ce qu'un rappel dû porte : sa nature, et le seuil qu'il couvre. */
export interface RappelDu {
  nature: NatureRappel;
  /** Seuil franchi, pour `ECHEANCE_PROCHE`. `null` pour les autres. */
  seuil: number | null;
}

// ---------------------------------------------------------------------------
// La règle
// ---------------------------------------------------------------------------

/**
 * Le rappel dû **aujourd'hui** à cet évaluateur, ou `null`.
 *
 * Rend **un** rappel et non une liste, à l'inverse de `rappelsDus` pour les
 * congés (`HRP-066`) : là-bas une demande en souffrance pouvait appeler la
 * relance *et* l'urgence *et* l'escalade, et chacune s'adressait à des gens
 * différents. Ici tout part vers le même manager, et lui envoyer trois
 * messages le même matin le ferait créer une règle de boîte de réception.
 *
 * `CA-5` est tenu d'entrée : un manager qui a tout rendu n'a plus de charge,
 * et il n'y a donc rien à lui rappeler.
 */
export function rappelDu(
  campagne: CampagneARappeler,
  charge: ChargeEvaluateur,
  aujourdhui: string,
): RappelDu | null {
  // `CA-5` — plus rien à rendre, plus rien à rappeler. Posé **en premier**
  // pour qu'aucune branche ci-dessous ne puisse l'oublier.
  if (charge.aRendre === 0) return null;

  // Un rappel par jour, d'où qu'il vienne (`HRP-092`) : une relance manuelle
  // envoyée ce matin ferme la journée pour la tâche aussi.
  if (charge.dernierRappelLe === aujourdhui) return null;

  // La saisie n'est pas ouverte : rien à demander à personne.
  if (aujourdhui < campagne.ouvertureLe) return null;

  const restants = joursEcoules(aujourdhui, campagne.clotureLe);

  // `CA-3` — l'échéance est dépassée. Reprise tous les `CADENCE` jours, et
  // le compte part du **dernier envoi**, jamais d'un compteur : un serveur
  // arrêté une semaine ne doit pas rattraper trois relances d'un coup.
  if (restants < 0) {
    const depuis =
      charge.derniereRelanceLe === null ? null : joursEcoules(charge.derniereRelanceLe, aujourdhui);
    if (depuis === null || depuis >= CADENCE_RELANCE_JOURS) {
      return { nature: 'ECHEANCE_DEPASSEE', seuil: null };
    }
    // L'échéance est passée : aucun seuil antérieur ne se rattrape, et
    // l'ouverture encore moins. On attend la prochaine reprise.
    return null;
  }

  // `CA-2`, `CA-6` — un seuil **franchi** et non couvert. Le plus urgent
  // d'abord : après un arrêt, relancer à J-7 le jour de l'échéance
  // décrirait une urgence passée.
  const couverts = new Set(charge.seuilsCouverts);
  const franchis = seuilsNormalises(campagne.seuils)
    .filter((seuil) => restants <= seuil && !couverts.has(seuil))
    .sort((a, b) => a - b);
  const seuil = franchis[0];
  if (seuil !== undefined) return { nature: 'ECHEANCE_PROCHE', seuil };

  // `CA-1` — l'ouverture, en dernier : c'est une information, et toute
  // urgence la précède.
  if (!charge.dejaEnvoyees.includes('OUVERTURE')) {
    return { nature: 'OUVERTURE', seuil: null };
  }

  return null;
}

/**
 * Le rappel met-il les RH en copie (`CA-3`) ?
 *
 * Une **table** et non une condition sur la nature : le jour où un
 * quatrième rappel s'ajoute, il dit lui-même à qui il s'adresse
 * (`HRP-066`, même arbitrage).
 */
export const RAPPEL_VERS_RH: Readonly<Record<NatureRappel, boolean>> = {
  MANUELLE: false,
  OUVERTURE: false,
  ECHEANCE_PROCHE: false,
  // Passé l'échéance, les RH doivent savoir qui n'a pas rendu : c'est à eux
  // qu'on demandera des comptes sur la campagne.
  ECHEANCE_DEPASSEE: true,
};
