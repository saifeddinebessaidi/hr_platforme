/**
 * Mon calendrier — zone calendrier de Mon espace (HRP-072, `EXI-ESP-04`,
 * `CA-ESP-03`, `RG-CON-05`, `TST-004`).
 *
 * Tout ce fichier existe pour une seule règle, et elle est stricte : **un
 * collègue voit « Absent(e) », jamais le type ni le motif.**
 *
 * Ce qui décide, ici, n'est pas un affichage mais une **forme**. Le type de
 * congé d'autrui n'est pas masqué à l'écran : il n'existe pas dans la
 * projection qu'on lui envoie — `AbsenceCollegue` n'a pas de champ où le
 * mettre. Un champ optionnel qu'on aurait pris soin de ne pas remplir aurait
 * attendu la première refonte pour être rempli « parce qu'il est là », et
 * `RG-CON-05` serait redevenue une consigne de relecture. C'est le même
 * raisonnement que le gabarit unique des courriels (`HRP-066`) : rendre la
 * fuite impossible plutôt que la défendre.
 *
 * **Deux projections, deux fonctions, un test qui les tient face à face.**
 * `projeterAbsenceCollegue` reçoit une ligne complète — type compris — et
 * n'en recopie rien : c'est la seule manière d'éprouver la règle sans base,
 * et de s'apercevoir qu'on l'a cassée le jour où quelqu'un ajoutera un champ.
 *
 * **Mes propres congés gardent leur type et leur statut** (`CA-3`) : ce sont
 * les miens, y compris ceux qui attendent encore une décision. Ceux des
 * autres n'apparaissent qu'**accordés** (`CA-4`) — une demande encore
 * refusable n'est pas une absence, et l'annoncer ferait du calendrier un
 * registre des intentions de chacun.
 */

import { z } from 'zod';
import { joursDeLaPeriode } from '../conges/calendrier';
import type { AbsenceCollegue, StatutDemande } from '../conges/demande.schema';

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

/**
 * Ce que l'endpoint accepte, et rien d'autre.
 *
 * **Un mois, pas un couple de bornes libres.** La spécification du ticket
 * parle de `debut` et `fin` ; `HRP-065` avait déjà tranché l'inverse pour le
 * calendrier du manager, et pour une raison qui vaut ici mot pour mot — des
 * bornes libres permettent de demander trois ans en une requête. Deux
 * calendriers qui ne se demandent pas de la même façon auraient de toute
 * façon fini par ne pas se comporter pareil.
 *
 * **`.strict()`** : aucune autre clé n'est acceptée. Le périmètre se déduit
 * de la session (`RG-SEC-02`), et un `departementId` silencieusement ignoré
 * laisserait croire à son auteur qu'il a changé de population.
 */
export const monCalendrierQuerySchema = z
  .object({
    /** Mois affiché, `AAAA-MM`. Le mois courant à défaut. */
    mois: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Le mois attendu est au format AAAA-MM.')
      .optional(),
  })
  .strict();

export type MonCalendrierQuery = z.infer<typeof monCalendrierQuerySchema>;

// ---------------------------------------------------------------------------
// Les deux projections
// ---------------------------------------------------------------------------

/*
 * L'absence d'un collègue est définie **une seule fois**, dans
 * `demande.schema.ts` : quatre champs, dont aucun n'est un type. Le libellé
 * affiché — « Absent(e) » — ne voyage pas non plus : c'est un texte
 * d'interface, il se traduit à l'écran (`HRP-006`), et le faire voyager
 * aurait mis une phrase française dans une charge utile.
 */
export type { AbsenceCollegue };

/**
 * Une de mes absences (`CA-3`).
 *
 * Le type, le statut et le décompte y sont : ce sont les miens, et cet écran
 * est le seul endroit où je les relis sans ouvrir chaque demande.
 */
export interface MonAbsence {
  demandeId: string;
  typeCode: string;
  typeLibelle: string;
  /** Couleur du type (`HRP-056`) : elle sert au repérage, jamais au sens. */
  typeCouleur: string;
  debut: string;
  fin: string;
  statut: StatutDemande;
  demiJournees: number;
}

/**
 * Une ligne de demande, telle que les projections la reçoivent.
 *
 * Chacune n'en déclare que la **part qu'elle a le droit de lire** : celle du
 * collègue ne connaît même pas le nom des champs de type, si bien qu'une
 * étourderie au point d'appel ne compile pas. Le type entier reste décrit
 * ici pour que le test puisse le leur donner en entier — c'est la seule
 * façon de vérifier que la projection n'en recopie rien.
 */
export interface LigneAbsence {
  demandeId: string;
  employeId: string;
  nom: string;
  typeCode: string;
  typeLibelle: string;
  typeCouleur: string;
  debut: string;
  fin: string;
  statut: StatutDemande;
  demiJournees: number;
}

/**
 * Projette l'absence d'un collègue, **en n'en gardant presque rien**.
 *
 * Elle reçoit la ligne entière à dessein : la règle n'est pas « ne pas aller
 * chercher le type », c'est « ne pas le rendre, même quand on l'a sous la
 * main ». Un test lui donne une ligne complète et vérifie que la sortie n'a
 * aucune clé de type — ce qui restera vrai le jour où la ligne en gagnera
 * d'autres.
 */
export function projeterAbsenceCollegue(
  ligne: Pick<LigneAbsence, 'employeId' | 'nom' | 'debut' | 'fin'>,
): AbsenceCollegue {
  return {
    employeId: ligne.employeId,
    nom: ligne.nom,
    debut: ligne.debut,
    fin: ligne.fin,
  };
}

/**
 * Projette une de mes absences : tout ce qui me concerne (`CA-3`).
 *
 * Ni `employeId` ni `nom` : c'est mon calendrier, la question de savoir de
 * qui il s'agit ne s'y pose pas.
 */
export function projeterMonAbsence(ligne: Omit<LigneAbsence, 'employeId' | 'nom'>): MonAbsence {
  return {
    demandeId: ligne.demandeId,
    typeCode: ligne.typeCode,
    typeLibelle: ligne.typeLibelle,
    typeCouleur: ligne.typeCouleur,
    debut: ligne.debut,
    fin: ligne.fin,
    statut: ligne.statut,
    demiJournees: ligne.demiJournees,
  };
}

// ---------------------------------------------------------------------------
// La grille
// ---------------------------------------------------------------------------

/** Un jour de mon calendrier. */
export interface JourMonCalendrier {
  date: string;
  /** Mes demandes couvrant ce jour, par identifiant. */
  miennes: readonly string[];
  /** Collègues absents ce jour-là, par dossier. Jamais de type (`CA-1`). */
  collegues: readonly string[];
  /** Libellé du jour férié, ou `null`. **À côté** des absences (`CA-5`). */
  ferie: string | null;
}

export interface MonCalendrier {
  mois: string;
  debut: string;
  fin: string;
  miennes: readonly MonAbsence[];
  collegues: readonly AbsenceCollegue[];
  joursFeries: readonly { date: string; libelle: string }[];
  /** Le mois jour par jour, prêt à peindre (`CA-6`). */
  jours: readonly JourMonCalendrier[];
}

/**
 * Découpe les absences en jours (`CA-5`, `CA-6`).
 *
 * **Au serveur, comme pour le manager** (`HRP-065`) : découper un intervalle
 * en cases est un calcul de dates, et le navigateur l'aurait refait dans sa
 * convention de fuseau — celle qui fait basculer un congé d'un jour selon
 * l'endroit d'où l'on regarde.
 *
 * Le **férié est rendu à côté** et non à la place : un jour férié pendant
 * lequel un congé est posé reste un congé posé, et l'effacer de la grille
 * ferait disparaître une absence que quelqu'un a bel et bien demandée.
 */
export function construireMonMois(entree: {
  debut: string;
  fin: string;
  miennes: readonly MonAbsence[];
  collegues: readonly AbsenceCollegue[];
  feries: readonly { date: string; libelle: string }[];
}): JourMonCalendrier[] {
  const feries = new Map(entree.feries.map((ferie) => [ferie.date, ferie.libelle]));

  return joursDeLaPeriode(entree.debut, entree.fin).map((date) => ({
    date,
    miennes: entree.miennes
      .filter((absence) => absence.debut <= date && date <= absence.fin)
      .map((absence) => absence.demandeId),
    collegues: [
      ...new Set(
        entree.collegues
          .filter((absence) => absence.debut <= date && date <= absence.fin)
          .map((absence) => absence.employeId),
      ),
    ],
    ferie: feries.get(date) ?? null,
  }));
}
