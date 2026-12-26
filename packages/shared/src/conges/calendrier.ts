/**
 * Tableau de bord des congés — écran `LEA-DSH-001` (HRP-065).
 *
 * L'écran a trois zones et une seule question : **qui manque, quand, et
 * qu'est-ce qui attend une décision ?** Tout ce qui s'y répond sans la base
 * se répond ici, en fonctions pures — même partage qu'en `HRP-061` et
 * `HRP-064` : une grille de jours s'éprouve sur un tableau de cas, pas à
 * travers une transaction.
 *
 * Trois décisions tiennent ce fichier.
 *
 *  • **La grille est construite au serveur, jour par jour.** L'écran reçoit
 *    des jours et non des intervalles : découper une absence du 3 au 9 en
 *    cases de calendrier est un calcul de dates, et le navigateur l'aurait
 *    refait dans sa propre convention de fuseau — celle qui fait basculer un
 *    congé d'un jour selon l'endroit où l'on regarde.
 *  • **Le seuil de tension est une constante, pas un réglage.** Aucun critère
 *    ne demandait de le paramétrer par entreprise, et une table sans écran
 *    est une promesse vide (`HRP-046`, même arbitrage). Il vaut 30 % parce
 *    que `CA-4` le dit.
 *  • **Le retard se déduit, il ne se stocke pas.** « Cette demande attend
 *    depuis quatre jours » est une soustraction de dates : la stocker ferait
 *    une colonne à rafraîchir chaque nuit, qui mentirait entre deux passes.
 *
 * Hors de ce fichier : la projection par portée, qui est une condition de
 * requête (`HRP-017`), et le calendrier **du collègue**, qui ne montre ni
 * type ni motif (`RG-CON-05`, `HRP-072`).
 */

import { z } from 'zod';
import { idStructureSchema } from '../organisation/structure.schema';
import type { StatutDemande } from './demande.schema';

// ---------------------------------------------------------------------------
// Les seuils
// ---------------------------------------------------------------------------

/**
 * Part de l'équipe absente au-delà de laquelle un jour est signalé (`CA-4`).
 *
 * En **pourcentage entier** : la comparaison se fait par produit en croix,
 * jamais par division — un `absents / effectif > 0.3` en flottant tranche mal
 * le cas de trois absents sur dix, qui est exactement le seuil.
 */
export const SEUIL_TENSION_POURCENT = 30;

/**
 * Jours d'attente au-delà desquels une demande est **en retard** (`CA-1`).
 *
 * Deux jours, soit les 48 h après lesquelles `HRP-066` relancera le valideur :
 * le tableau de bord et la relance doivent dire la même chose, sans quoi
 * l'écran afficherait « à l'heure » le matin où le courriel part.
 */
export const DELAI_TRAITEMENT_JOURS = 2;

/**
 * Jours d'attente au-delà desquels la demande **remonte aux RH**.
 *
 * Cinq jours, le seuil d'escalade de `HRP-066` (`CA-4`), qui demande que la
 * demande soit « signalée sur leur tableau de bord » — c'est ici que ce
 * signalement se calcule, et nulle part ailleurs.
 */
export const DELAI_ESCALADE_JOURS = 5;

/** L'urgence d'une demande en attente, du plus calme au plus pressant. */
export const RETARDS_DEMANDE = ['AUCUN', 'RELANCE', 'ESCALADE'] as const;

export type RetardDemande = (typeof RETARDS_DEMANDE)[number];

// ---------------------------------------------------------------------------
// Dates civiles
// ---------------------------------------------------------------------------

/**
 * Une date civile en millisecondes UTC.
 *
 * Même convention que le décompte (`HRP-059`) : une date est un **jour** et
 * non un instant, et passer par l'heure locale la ferait basculer d'un jour
 * selon le fuseau de la machine qui calcule.
 */
function versUtc(date: string): number {
  const [annee, mois, jour] = date.split('-').map(Number);
  return Date.UTC(annee ?? 0, (mois ?? 1) - 1, jour ?? 1);
}

const MS_PAR_JOUR = 24 * 60 * 60 * 1000;

function depuisUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Nombre de jours civils écoulés entre deux dates, bornes comprises. */
export function joursEcoules(depuis: string, jusqua: string): number {
  return Math.round((versUtc(jusqua) - versUtc(depuis)) / MS_PAR_JOUR);
}

/** Les jours d'un intervalle, bornes comprises, dans l'ordre. */
export function joursDeLaPeriode(debut: string, fin: string): string[] {
  const jours: string[] = [];
  for (let ms = versUtc(debut); ms <= versUtc(fin); ms += MS_PAR_JOUR) {
    jours.push(depuisUtc(ms));
  }
  return jours;
}

/**
 * Les bornes d'un mois `AAAA-MM`.
 *
 * Le dernier jour se trouve en reculant d'un jour depuis le premier du mois
 * suivant : compter 28, 30 ou 31 demande de connaître les années bissextiles,
 * que `Date.UTC` connaît déjà.
 */
export function bornesDuMois(mois: string): { debut: string; fin: string } {
  const [annee, numero] = mois.split('-').map(Number);
  const debut = Date.UTC(annee ?? 0, (numero ?? 1) - 1, 1);
  const finExclue = Date.UTC(annee ?? 0, numero ?? 1, 1);
  return { debut: depuisUtc(debut), fin: depuisUtc(finExclue - MS_PAR_JOUR) };
}

// ---------------------------------------------------------------------------
// Les règles
// ---------------------------------------------------------------------------

/**
 * Ce jour met-il l'équipe en tension (`CA-4`) ?
 *
 * **Produit en croix et non division** : `absents / effectif` en flottant
 * répond mal sur trois absents de dix, qui vaut exactement le seuil. La
 * comparaison est **stricte** — le seuil est atteint, pas dépassé, et `CA-4`
 * parle de « plus de 30 % ».
 *
 * Un effectif nul ne met rien en tension : personne ne manque là où personne
 * ne travaille, et diviser par zéro aurait signalé tous les jours.
 */
export function estJourTendu(absents: number, effectif: number): boolean {
  if (effectif <= 0) return false;
  return absents * 100 > SEUIL_TENSION_POURCENT * effectif;
}

/**
 * Depuis combien de temps cette demande attend, et avec quelle urgence.
 *
 * Le compte est **signé et calculé au serveur** (`HRP-046`, même raison) :
 * une seule valeur ne peut pas se contredire, et l'horloge d'un poste mal
 * réglé ne décide de rien.
 */
export function retardDeLaDemande(soumiseLe: string, aujourdhui: string): RetardDemande {
  const jours = joursEcoules(soumiseLe.slice(0, 10), aujourdhui);
  if (jours >= DELAI_ESCALADE_JOURS) return 'ESCALADE';
  if (jours >= DELAI_TRAITEMENT_JOURS) return 'RELANCE';
  return 'AUCUN';
}

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

/**
 * Ce que l'écran demande : un mois, et de quoi resserrer la population.
 *
 * `departementId` et `siteId` **resserrent une portée, ils ne l'élargissent
 * jamais** (`CA-3`, `CA-5`) : la population vient de l'attribution de
 * l'appelant (`HRP-017`), et un identifiant hors de celle-ci ne désigne rien.
 * La spécification parle d'un couple `debut` / `fin` ; c'est un **mois** qui
 * voyage, parce qu'un calendrier mensuel dont les bornes sont libres permet
 * de demander trois ans en une requête.
 */
/** Départements qu'un calendrier d'équipe peut réunir en une requête. */
export const DEPARTEMENTS_PAR_CALENDRIER = 20;

export const calendrierQuerySchema = z.object({
  /** Mois affiché, `AAAA-MM`. Le mois courant à défaut. */
  mois: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Le mois attendu est au format AAAA-MM.')
    .optional(),
  /**
   * Un ou plusieurs départements, en paramètre répété
   * (`?departementId=a&departementId=b`). Toujours rendu en **liste** : le
   * service n'a qu'une forme à lire. Plafonné à `DEPARTEMENTS_PAR_CALENDRIER`
   * — au-delà, c'est l'entreprise qu'on regarde, et un `IN` sans borne est ce
   * que `HRP-036` refuse.
   */
  departementId: z
    .union([idStructureSchema, z.array(idStructureSchema).min(1).max(DEPARTEMENTS_PAR_CALENDRIER)])
    .optional()
    .transform((valeur) =>
      valeur === undefined ? undefined : [...new Set(Array.isArray(valeur) ? valeur : [valeur])],
    ),
  siteId: idStructureSchema.optional(),
});

export type CalendrierQuery = z.infer<typeof calendrierQuerySchema>;

/** Une absence, telle que la grille la reçoit. */
export interface AbsenceAPlacer {
  employeId: string;
  debut: string;
  fin: string;
}

/** Un jour férié, tel que la grille le reçoit. */
export interface FerieAPlacer {
  date: string;
  libelle: string;
}

// ---------------------------------------------------------------------------
// Sortie
// ---------------------------------------------------------------------------

/**
 * Une absence du calendrier du manager (`CA-2`, `EXI-CON-05`).
 *
 * **Le type y est**, à la différence du calendrier des collègues
 * (`RG-CON-05`, `HRP-072`) : ce sont deux projections de la même donnée, et
 * la règle qui les sépare est la raison d'être de deux endpoints distincts.
 * Le **motif n'y est jamais**, pour personne : il n'entre dans aucun
 * calendrier, et le manager qui en a besoin ouvre la demande.
 */
export interface AbsenceCalendrier {
  demandeId: string;
  employeId: string;
  nom: string;
  typeCode: string;
  typeLibelle: string;
  /** Couleur du type (`HRP-056`) : elle sert au repérage, jamais au sens. */
  typeCouleur: string;
  debut: string;
  fin: string;
  statut: StatutDemande;
}

/** Un jour de la grille, avec ce qu'il faut pour le colorer et le lire. */
export interface JourCalendrier {
  date: string;
  /** Dossiers absents ce jour-là. L'ordre est celui des absences reçues. */
  absents: readonly string[];
  /** Libellé du jour férié, ou `null`. Distinct d'une absence (`CA-7`). */
  ferie: string | null;
  /** Plus de `SEUIL_TENSION_POURCENT` % de l'effectif absent (`CA-4`). */
  tendu: boolean;
}

/** Ce que l'écran `LEA-DSH-001` reçoit pour sa zone calendrier. */
/**
 * Une absence vue par l'administration (`conges.calendrier.superviser`).
 *
 * **Une forme et non un filtre** (`HRP-072`) : ce type n'a aucun champ où un
 * type de congé, un statut ou l'identifiant de la demande pourrait entrer.
 * Seules les absences **accordées** y figurent — une demande encore
 * refusable n'est pas une absence.
 */
export interface AbsencePresence {
  employeId: string;
  nom: string;
  debut: string;
  fin: string;
}

/** Le calendrier d'un périmètre en lecture seule, sans la demande. */
export interface CalendrierPresences {
  mois: string;
  debut: string;
  fin: string;
  effectif: number;
  absences: readonly AbsencePresence[];
  jours: readonly JourCalendrier[];
}

export interface CalendrierEquipe {
  mois: string;
  debut: string;
  fin: string;
  /** Effectif de la population visible : le dénominateur de `CA-4`. */
  effectif: number;
  absences: readonly AbsenceCalendrier[];
  jours: readonly JourCalendrier[];
}

/** Une demande de la file, avec son ancienneté (`CA-1`). */
export interface DemandeEnAttente {
  id: string;
  employeId: string;
  nom: string;
  typeCode: string;
  typeLibelle: string;
  typeCouleur: string;
  debut: string;
  fin: string;
  demiJournees: number;
  /** Durée d'une autorisation ; `demiJournees` vaut alors zéro. */
  dureeMinutes: number | null;
  soumiseLe: string;
  /** Jours civils écoulés depuis la soumission. Dérivé, jamais stocké. */
  joursDAttente: number;
  retard: RetardDemande;
}

// ---------------------------------------------------------------------------
// La grille
// ---------------------------------------------------------------------------

/**
 * La grille du mois, jour par jour (`CA-4`, `CA-7`).
 *
 * **Une absence devient des jours**, et c'est tout le travail : l'écran reçoit
 * des cases prêtes à peindre plutôt que des intervalles à découper. Lui
 * laisser le découpage aurait mis un calcul de dates dans le navigateur, avec
 * sa convention de fuseau — celle qui fait basculer un congé d'un jour selon
 * l'endroit d'où l'on regarde.
 *
 * Un dossier **ne compte qu'une fois par jour**, même s'il porte deux
 * absences qui se touchent : le dénominateur de `CA-4` est un nombre de
 * personnes, pas un nombre de lignes.
 *
 * Le jour férié **n'empêche pas de compter les absents** : il est rendu à
 * côté, pour que l'écran le distingue (`CA-7`), et c'est l'écran qui décide
 * de le peindre par-dessus. Le retirer ici aurait fait disparaître du
 * calendrier une absence pourtant posée.
 */
export function construireLaGrille(entree: {
  debut: string;
  fin: string;
  absences: readonly AbsenceAPlacer[];
  feries: readonly FerieAPlacer[];
  effectif: number;
}): JourCalendrier[] {
  const feries = new Map(entree.feries.map((ferie) => [ferie.date, ferie.libelle]));

  return joursDeLaPeriode(entree.debut, entree.fin).map((date) => {
    const absents: string[] = [];
    for (const absence of entree.absences) {
      if (absence.debut <= date && date <= absence.fin && !absents.includes(absence.employeId)) {
        absents.push(absence.employeId);
      }
    }

    return {
      date,
      absents,
      ferie: feries.get(date) ?? null,
      tendu: estJourTendu(absents.length, entree.effectif),
    };
  });
}

/**
 * Les jours où deux absences au moins se chevauchent (`CA-4`).
 *
 * Dérivé de la grille plutôt que recalculé : « se chevauchent » est
 * exactement « deux dossiers absents le même jour », et le redemander aux
 * intervalles aurait été une seconde définition du même mot.
 */
export function joursDeChevauchement(jours: readonly JourCalendrier[]): string[] {
  return jours.filter((jour) => jour.absents.length > 1).map((jour) => jour.date);
}

/**
 * La file du valideur, datée et triée (`CA-1`).
 *
 * **Par ancienneté, la plus ancienne en tête** : une file de validation se
 * dépile par le bas, et trier par date de début aurait mis en avant le congé
 * imminent d'une demande posée hier, au détriment de celle qui attend depuis
 * une semaine — exactement ce que `CA-1` demande d'éviter.
 *
 * L'ancienneté est **dérivée, jamais stockée** : une colonne « jours
 * d'attente » serait à rafraîchir chaque nuit, et mentirait entre deux
 * passes. Même arbitrage que le retard d'une tâche de checklist (`HRP-055`)
 * et que le rapport de départ (`HRP-038`).
 *
 * Le départage par identifiant rend l'ordre **total** : deux demandes
 * soumises dans la même seconde ne doivent pas changer de place d'un
 * rafraîchissement à l'autre.
 */
export function fileTriee<T extends { id: string; soumiseLe: string }>(
  demandes: readonly T[],
  aujourdhui: string,
): (T & { joursDAttente: number; retard: RetardDemande })[] {
  return demandes
    .map((demande) => ({
      ...demande,
      joursDAttente: joursEcoules(demande.soumiseLe.slice(0, 10), aujourdhui),
      retard: retardDeLaDemande(demande.soumiseLe, aujourdhui),
    }))
    .sort((a, b) =>
      a.soumiseLe === b.soumiseLe ? a.id.localeCompare(b.id) : a.soumiseLe < b.soumiseLe ? -1 : 1,
    );
}
