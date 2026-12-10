/**
 * Mon espace — écran `EMP-ESP-001` (HRP-069, `EXI-ESP-01`, `CA-ESP-01`).
 *
 * C'est l'écran d'accueil de la très grande majorité des utilisateurs, et la
 * principale promesse du produit côté employé : trouver ses réponses sans
 * solliciter les RH. Ce fichier porte son contrat.
 *
 * Trois décisions le structurent.
 *
 *  • **Un agrégat et non six appels.** Six requêtes au chargement, c'est six
 *    occasions d'arriver en retard et un écran qui se construit par morceaux
 *    sous les yeux de l'utilisateur. Le serveur assemble, l'écran peint —
 *    même décision qu'en `HRP-062` pour le contexte d'une décision.
 *  • **Mais chaque carte porte son état.** Un agrégat qui échoue en bloc
 *    serait pire que six appels : une panne du calendrier effacerait le
 *    solde. Chaque section est donc **close** (`Carte<T>`), et une carte en
 *    échec se dit à sa place sans emporter l'écran.
 *  • **Le vide n'est pas l'échec.** Une carte peut répondre « rien à
 *    montrer » — aucun document, aucune demande en cours — et c'est une
 *    information, pas une panne. `Carte` distingue les deux parce que
 *    l'écran doit les dire différemment.
 *
 * Hors de ce fichier : les écrans détaillés que les cartes ouvrent
 * (`HRP-070` à `HRP-073`).
 */

import type { SoldeConge } from '../conges/solde.schema';
import type { DemandeFiche } from '../conges/demande.schema';
import type { EmployeStatut } from '../employes/employe.schema';
import type { ActionSuivie } from '../performance/entretien';

// ---------------------------------------------------------------------------
// L'enveloppe d'une carte
// ---------------------------------------------------------------------------

/** Pourquoi une carte n'a rien à montrer. */
export const ETATS_CARTE = ['ok', 'erreur'] as const;

export type EtatCarte = (typeof ETATS_CARTE)[number];

/**
 * Une carte de l'écran, close sur son état.
 *
 * **L'échec est une valeur, pas une exception** : si la lecture des soldes
 * tombe, l'agrégat répond quand même, et c'est la carte des soldes qui le
 * dit. Laisser remonter l'erreur aurait rendu un 500 pour tout l'écran —
 * l'employé n'aurait plus vu ni ses informations, ni son équipe, ni ses
 * demandes, pour une panne qui n'en concernait aucune.
 */
export type Carte<T> = { etat: 'ok'; valeur: T } | { etat: 'erreur' };

/** Raccourci de lecture : la valeur d'une carte, ou `null` si elle a échoué. */
export function valeurDeLaCarte<T>(carte: Carte<T>): T | null {
  return carte.etat === 'ok' ? carte.valeur : null;
}

// ---------------------------------------------------------------------------
// Les cartes
// ---------------------------------------------------------------------------

/**
 * Mes informations (`CA-ESP-01`).
 *
 * **Un résumé, pas la fiche.** Les coordonnées personnelles n'y figurent
 * pas : elles ont leur propre permission (`HRP-040`) et leur propre écran
 * (`HRP-070`). Un écran d'accueil n'a pas à les étaler.
 */
export interface InformationsCarte {
  employeId: string;
  matricule: string;
  prenom: string;
  nom: string;
  poste: string;
  emailPro: string;
  departement: string | null;
  site: string | null;
  dateEmbauche: string;
  statut: EmployeStatut;
}

/** Un collègue de l'équipe, réduit à ce qu'un trombinoscope affiche. */
export interface CollegueCarte {
  employeId: string;
  nom: string;
  poste: string;
  /** Est-ce le manager de l'équipe ? L'écran le place en tête. */
  estManager: boolean;
}

/**
 * Mon équipe (`CA-1`, `CA-2`).
 *
 * « L'équipe » est l'ensemble des dossiers qui partagent mon manager, le
 * manager compris — la même définition que le calendrier d'équipe de
 * `HRP-060`, et c'est volontaire : deux définitions de « mon équipe »
 * auraient fini par ne pas donner les mêmes gens.
 *
 * **Sans manager, la carte n'est pas vide** (`CA-2`) : elle montre le
 * département, qui est l'autre rattachement de la personne. Une carte vide
 * et muette se lit comme une panne.
 */
export interface EquipeCarte {
  /** `null` quand le dossier n'a pas de manager — un cas normal. */
  manager: CollegueCarte | null;
  collegues: readonly CollegueCarte[];
  /** Nom du département, seul repère quand il n'y a pas de manager. */
  departement: string | null;
}

/** Une absence à moi, telle que la carte calendrier la montre. */
export interface AbsenceCarte {
  demandeId: string;
  typeLibelle: string;
  typeCouleur: string;
  debut: string;
  fin: string;
  statut: DemandeFiche['statut'];
}

/**
 * Mon calendrier du mois (`CA-ESP-01`).
 *
 * **Mes absences et mes jours fériés**, pas ceux de l'équipe : le calendrier
 * d'équipe est un autre écran avec d'autres règles de visibilité
 * (`RG-CON-05`, `HRP-072`). Les confondre ici aurait ouvert une projection
 * que personne n'a demandée.
 */
export interface CalendrierCarte {
  mois: string;
  debut: string;
  fin: string;
  absences: readonly AbsenceCarte[];
  joursFeries: readonly { date: string; libelle: string }[];
}

/**
 * Ce que l'écran permet de faire (`CA-4`).
 *
 * Le serveur dit **si** l'action est ouverte et **pourquoi** elle ne l'est
 * pas. Laisser l'écran en décider aurait fait une seconde règle, et c'est
 * elle qu'aurait lue l'utilisateur au moment d'essayer.
 */
export interface ActionsCarte {
  /** L'employé peut-il déposer une demande de congé ? */
  congePossible: boolean;
  /** Code de l'empêchement, `null` quand l'action est ouverte. */
  raison: RaisonActionFermee | null;
}

/** Pourquoi les actions de congé sont fermées. */
export const RAISONS_ACTION_FERMEE = ['PRE_INTEGRATION', 'PARTI', 'SANS_DROIT'] as const;

export type RaisonActionFermee = (typeof RAISONS_ACTION_FERMEE)[number];

/** Un document à moi, réduit à ce qu'une carte d'accueil montre. */
export interface DocumentCarte {
  id: string;
  titre: string;
  categorie: string;
  /** Jours restants avant échéance, négatif une fois dépassée. */
  joursAvantExpiration: number | null;
}

// ---------------------------------------------------------------------------
// L'agrégat
// ---------------------------------------------------------------------------

/**
 * Ce que `GET /moi/espace` rend (`CA-ESP-01`, `TST-001`).
 *
 * `informations` n'est **pas** une carte close : sans elle il n'y a pas
 * d'écran, et un agrégat qui ne saurait pas dire qui vous êtes n'a rien à
 * rendre du tout. Les autres sections sont closes parce qu'elles sont des
 * compléments — précieux, mais dont l'absence n'empêche pas de lire le
 * reste.
 */
export interface MonEspace {
  informations: InformationsCarte;
  equipe: Carte<EquipeCarte>;
  calendrier: Carte<CalendrierCarte>;
  soldes: Carte<readonly SoldeConge[]>;
  demandes: Carte<readonly DemandeFiche[]>;
  documents: Carte<readonly DocumentCarte[]>;
  /**
   * `HRP-091`, `CA-4` — les actions de développement dont je réponds.
   *
   * Nommée `developpement` et non `actions` : `actions` désigne déjà les
   * **gestes offerts** par l'écran (`HRP-069`), et réutiliser le mot aurait
   * fait du tableau de bord l'endroit où deux choses sans rapport portent
   * le même nom.
   *
   * Une carte **close** comme les autres : un plan de développement
   * indisponible ne doit pas effacer le solde de congés (`HRP-069`).
   */
  developpement: Carte<readonly ActionSuivie[]>;
  actions: ActionsCarte;
}

/**
 * Nombre d'actions de développement montrées sur l'accueil (`HRP-091`).
 *
 * Les **en retard d'abord**, puis les plus proches : au-delà, c'est
 * l'écran de l'entretien qu'on veut, pas un encart.
 */
export const ACTIONS_DEVELOPPEMENT_ACCUEIL_MAX = 5;

/** Nombre de documents récents montrés sur l'accueil. */
export const DOCUMENTS_ACCUEIL_MAX = 5;

/** Nombre de demandes en cours montrées sur l'accueil. */
export const DEMANDES_ACCUEIL_MAX = 5;

/** Nombre de collègues montrés avant de renvoyer vers l'annuaire. */
export const COLLEGUES_ACCUEIL_MAX = 12;
