/**
 * Soldes de congés : mouvements, agrégation, ajustements (HRP-058).
 *
 * **Un solde se calcule, il ne se stocke pas.** `RG-CON-02` donne la
 * formule — disponible = acquis − pris − en attente — et la seule façon de la
 * tenir juste à tout instant est de la dériver d'une table de mouvements. Un
 * compteur incrémenté dérive au premier bug et ne sait pas dire *pourquoi* il
 * vaut ce qu'il vaut ; un journal de mouvements est reconstructible, et il
 * répond à la question que les employés posent systématiquement : « d'où
 * sort ce chiffre ? »
 *
 * **Les quantités sont signées.** Une acquisition est positive, une prise
 * négative, et le disponible est la **somme de tout** — ce qui fait de la
 * formule de `RG-CON-02` une partition du même total plutôt qu'un calcul
 * séparé qui pourrait s'en écarter. En demi-journées entières, jamais en
 * jours fractionnaires : la règle du projet interdit le flottant.
 */

import { z } from 'zod';
import { motifSchema } from '../console/abonnement.schema';
import { dateCivileSchema } from '../employes/employe.schema';

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/**
 * Nature d'un mouvement. Miroir de l'énumération PostgreSQL.
 *
 * Sept natures et non trois : « d'où sort ce chiffre ? » se répond en
 * nommant ce qui l'a fait bouger. Une réservation et une prise ne disent pas
 * la même chose, et les confondre rendrait `RG-CON-02` inapplicable — les
 * jours en attente doivent se distinguer des jours consommés.
 */
export const NATURES_MOUVEMENT = [
  /** Droit acquis, d'une règle d'acquisition (`HRP-056`). Positif. */
  'ACQUISITION',
  /** Solde initial repris : import d'un historique, reliquat d'avant la plateforme. Positif. */
  'REPORT',
  /** Jours consommés par une demande approuvée. Négatif. */
  'PRISE',
  /** Jours retenus par une demande en attente (`RG-CON-02`). Négatif. */
  'RESERVATION',
  /** Jours rendus : refus, annulation, ou approbation qui solde la réservation. Positif. */
  'LIBERATION',
  /** Jours perdus : reliquat au-delà du plafond de report (`CA-6`). Négatif. */
  'PERTE',
  /** Correction manuelle, motivée et tracée. Signe libre. */
  'AJUSTEMENT',
] as const;

export type NatureMouvement = (typeof NATURES_MOUVEMENT)[number];

export const natureMouvementSchema = z.enum(NATURES_MOUVEMENT);

/** Natures dont la quantité doit être positive. */
export const NATURES_POSITIVES: readonly NatureMouvement[] = [
  'ACQUISITION',
  'REPORT',
  'LIBERATION',
];

/** Natures dont la quantité doit être négative. */
export const NATURES_NEGATIVES: readonly NatureMouvement[] = ['PRISE', 'RESERVATION', 'PERTE'];

/**
 * Le signe attendu d'une nature, ou `null` quand il est libre.
 *
 * Vérifié par le service **et** par une contrainte `CHECK` : une acquisition
 * négative passerait inaperçue dans un total et rendrait le solde faux sans
 * qu'aucune ligne n'ait l'air fautive.
 */
export function signeAttendu(nature: NatureMouvement): 1 | -1 | null {
  if (NATURES_POSITIVES.includes(nature)) return 1;
  if (NATURES_NEGATIVES.includes(nature)) return -1;
  return null;
}

// ---------------------------------------------------------------------------
// Contrats
// ---------------------------------------------------------------------------

export interface MouvementFiche {
  id: string;
  typeCongeId: string;
  nature: NatureMouvement;
  /** Quantité **signée**, en demi-journées. */
  quantiteDemiJournees: number;
  dateEffet: string;
  /** Période d'idempotence (`2026-03`, `2026`), quand le mouvement en a une. */
  periode: string | null;
  motif: string | null;
  /** Demande de congé à l'origine du mouvement (`HRP-061`). */
  demandeId: string | null;
  /** Compte à l'origine, quand c'est un geste humain. Nul pour une tâche. */
  acteurId: string | null;
  creeLe: string;
}

/**
 * Les quatre valeurs de `RG-CON-02`, pour un employé et un type.
 *
 * Toutes en demi-journées entières, et toutes dérivées de la **même** somme :
 * `disponible` n'est pas recalculé à part, c'est le total signé des
 * mouvements, et `acquis − pris − enAttente` lui est égal par construction.
 */
export interface SoldeConge {
  typeCongeId: string;
  typeCongeCode: string;
  typeCongeLibelle: string;
  acquisDemiJournees: number;
  prisDemiJournees: number;
  enAttenteDemiJournees: number;
  disponibleDemiJournees: number;
  /**
   * Date à laquelle le solde est arrêté.
   *
   * Aujourd'hui pour un dossier en poste, la **date de départ** pour un
   * dossier parti (`CA-8`) : un solde qui continuerait de courir après la
   * sortie dirait un droit que personne n'a.
   */
  arreteAu: string;
  /** Le solde est figé : le dossier est parti. */
  fige: boolean;
}

/** Un ajustement manuel : motivé, sinon il n'est pas défendable (`CA-4`). */
export const ajustementSoldeSchema = z.object({
  typeCongeId: z.uuid(),
  /**
   * Quantité **signée**, en demi-journées. Zéro est refusé : un mouvement
   * qui ne bouge rien n'est pas une correction, c'est une ligne de bruit
   * dans l'explication du solde.
   */
  quantiteDemiJournees: z
    .int()
    .min(-2000)
    .max(2000)
    .refine((valeur) => valeur !== 0, { message: 'un ajustement nul ne corrige rien' }),
  /**
   * Motif obligatoire, dix caractères au moins — le même `motifSchema` que
   * les changements d'offre (`HRP-021`). Une correction de solde sans motif
   * n'est pas défendable six mois plus tard.
   */
  motif: motifSchema,
  /** Date d'effet. Par défaut, aujourd'hui. */
  dateEffet: dateCivileSchema.optional(),
});

export type AjustementSoldeInput = z.infer<typeof ajustementSoldeSchema>;

/** Filtre de lecture des mouvements. */
export const mouvementsQuerySchema = z.object({
  typeCongeId: z.uuid().optional(),
  depuis: dateCivileSchema.optional(),
});

export type MouvementsQuery = z.infer<typeof mouvementsQuerySchema>;

/** Codes de refus propres aux soldes. */
export const REFUS_SOLDE = {
  /** Le solde disponible ne couvre pas la demande (`CA-3`, `CA-CON-01`). */
  SOLDE_INSUFFISANT: 'solde-insuffisant',
  /** Le dossier est parti : son solde est figé (`CA-8`). */
  SOLDE_FIGE: 'solde-fige',
  /** Le type de congé ne décompte aucun solde : rien à réserver. */
  TYPE_SANS_SOLDE: 'type-sans-solde',
} as const;

// ---------------------------------------------------------------------------
// Agrégation — fonction pure
// ---------------------------------------------------------------------------

/** Le minimum qu'un mouvement doit porter pour entrer dans un total. */
export interface MouvementAgregeable {
  nature: NatureMouvement;
  quantiteDemiJournees: number;
}

export interface Totaux {
  acquisDemiJournees: number;
  prisDemiJournees: number;
  enAttenteDemiJournees: number;
  disponibleDemiJournees: number;
}

/**
 * Les quatre valeurs de `RG-CON-02`, à partir des mouvements.
 *
 * **Une seule somme, partitionnée.** `disponible` est le total signé de
 * tout ; `acquis`, `pris` et `enAttente` en sont trois parts disjointes, ce
 * qui garantit l'égalité `disponible = acquis − pris − enAttente` sans avoir
 * à la vérifier. Une implémentation qui calculerait `disponible` de son côté
 * finirait par s'en écarter d'une ligne, et c'est l'employé qui le verrait.
 *
 * `pris` et `enAttente` sont rendus **positifs** : ce sont des quantités que
 * l'on retranche, et un « 5 jours pris » affiché « −5 » se lit comme une
 * erreur.
 */
export function agregerLesMouvements(mouvements: readonly MouvementAgregeable[]): Totaux {
  let acquis = 0;
  let pris = 0;
  let enAttente = 0;

  for (const mouvement of mouvements) {
    switch (mouvement.nature) {
      case 'PRISE':
        pris -= mouvement.quantiteDemiJournees;
        break;
      case 'RESERVATION':
      case 'LIBERATION':
        enAttente -= mouvement.quantiteDemiJournees;
        break;
      default:
        acquis += mouvement.quantiteDemiJournees;
    }
  }

  return {
    acquisDemiJournees: acquis,
    prisDemiJournees: pris,
    enAttenteDemiJournees: enAttente,
    disponibleDemiJournees: acquis - pris - enAttente,
  };
}

// ---------------------------------------------------------------------------
// Périodes et proratisation — fonctions pures
// ---------------------------------------------------------------------------

/**
 * Période d'idempotence d'une acquisition mensuelle : `2026-03`.
 *
 * C'est la **clé unique en base** qui rend la tâche idempotente, pas un
 * drapeau applicatif (`HRP-046`) : deux exécutions simultanées passeraient
 * entre les mailles d'un drapeau, jamais d'un index unique.
 */
export function periodeMensuelle(date: string): string {
  return date.slice(0, 7);
}

/** Période d'idempotence d'une acquisition annuelle : `2026`. */
export function periodeAnnuelle(date: string): string {
  return date.slice(0, 4);
}

/**
 * Mois de l'année civile couverts par la présence d'un employé (`CA-7`).
 *
 * Le mois d'arrivée **compte en entier** : proratiser au jour près supposerait
 * de décider ce que vaut une demi-journée d'un mois de 28 jours, et aucune
 * convention collective du périmètre ne le demande. Le mois de départ compte
 * de même, et pour la même raison.
 *
 * L'année civile sert de période de référence, faute de critère qui en
 * demande une autre : une période configurable sans écran pour la régler
 * serait une promesse vide (`HRP-046`).
 */
export function moisCouverts(
  annee: number,
  dateEmbauche: string,
  dateSortie: string | null,
): number {
  const debut = dateEmbauche.slice(0, 4) === String(annee) ? Number(dateEmbauche.slice(5, 7)) : 1;
  if (dateEmbauche.slice(0, 4) > String(annee)) return 0;

  let fin = 12;
  if (dateSortie !== null) {
    if (dateSortie.slice(0, 4) < String(annee)) return 0;
    if (dateSortie.slice(0, 4) === String(annee)) fin = Number(dateSortie.slice(5, 7));
  }

  return Math.max(0, fin - debut + 1);
}

/**
 * Proratise un droit annuel sur les mois de présence (`CA-7`).
 *
 * Arrondi **au plus proche** en demi-journées : tronquer retirerait
 * systématiquement du droit à l'employé, arrondir au supérieur en donnerait
 * systématiquement. Le reste est entier, donc il n'y a pas de flottant qui
 * traîne.
 */
export function proratiser(droitAnnuelDemiJournees: number, mois: number): number {
  if (mois >= 12) return droitAnnuelDemiJournees;
  if (mois <= 0) return 0;
  return Math.round((droitAnnuelDemiJournees * mois) / 12);
}

/**
 * La date à laquelle un solde s'arrête (`CA-8`).
 *
 * Pour un dossier parti, la date de départ : ce qui a été acquis l'a été,
 * mais rien ne court après la sortie. Pour les autres, aujourd'hui. Fonction
 * pure plutôt qu'un `if` dans le service, parce que l'écran (`HRP-069`) et la
 * tâche d'acquisition posent la même question.
 */
export function dateDArret(
  statut: string,
  dateSortie: string | null,
  aujourdhui: string,
): { arreteAu: string; fige: boolean } {
  if (statut === 'LEFT' && dateSortie !== null && dateSortie < aujourdhui) {
    return { arreteAu: dateSortie, fige: true };
  }
  return { arreteAu: aujourdhui, fige: false };
}
