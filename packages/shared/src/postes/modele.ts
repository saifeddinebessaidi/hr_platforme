/**
 * Modèle de fiche de poste — socle partagé (`HRP-109`, `EXI-POS-02`).
 *
 * **Le modèle est un point de départ rédactionnel, pas une grille de
 * calcul**, et c'est tout l'écart avec `HRP-075`. Un modèle d'évaluation est
 * *l'instrument de mesure* d'une note : le figer dès qu'une campagne s'en
 * sert est ce qui rend la note relisible dans dix-huit mois. Une fiche de
 * poste ne mesure rien — elle décrit des attentes, puis la demande en
 * **copie** le contenu (`CA-1`). Rien ne pend sous elle qu'une modification
 * rendrait faux, et le verrou d'usage de `HRP-075` n'a donc aucun objet ici.
 *
 * Ce qui reste de `HRP-075` : **versionner et dupliquer sont deux gestes**
 * (`CA-2`, `CA-3`). L'un garde la lignée — « Développeur back-end, v4 » —,
 * l'autre en ouvre une neuve ; les confondre ferait de « Chef de projet » la
 * version 7 de « Développeur back-end ».
 */

import { arrondirDivision } from '../calculs/arrondi';

/**
 * Cycle de vie d'un modèle de fiche de poste.
 *
 * **Trois statuts et non deux**, pour la raison de `HRP-075` : un brouillon
 * se construit à plusieurs mains, section par section, et exiger une version
 * à chaque virgule noierait les vraies versions dans le bruit. `PUBLIE` est
 * la frontière : à partir de là on n'écrit plus, on versionne.
 *
 * `ARCHIVE` ne supprime rien (`HRP-033`, `CA-4`) — il retire le modèle des
 * choix offerts, et les demandes qui en sont nées restent exactement ce
 * qu'elles sont, puisqu'elles ont copié.
 */
export const STATUTS_MODELE_POSTE = ['BROUILLON', 'PUBLIE', 'ARCHIVE'] as const;
export type StatutModelePoste = (typeof STATUTS_MODELE_POSTE)[number];

/**
 * Peut-on écrire **dans** ce modèle, ou faut-il en tirer une version ?
 *
 * Une **table indexée par le statut** et non une négation (`HRP-080`,
 * `HRP-088`, `HRP-090`, même forme) : « tout sauf publié » aurait rendu
 * modifiable d'office tout statut ajouté demain, sans que personne ait
 * décidé qu'il le devait.
 */
export const MODELE_POSTE_MODIFIABLE_PAR_STATUT: Readonly<Record<StatutModelePoste, boolean>> = {
  BROUILLON: true,
  PUBLIE: false,
  ARCHIVE: false,
};

/**
 * Un modèle archivé se propose-t-il à la création d'une demande (`CA-4`) ?
 *
 * Déclaré sur la même table, et non déduit de `=== 'PUBLIE'` : « choisissable »
 * et « modifiable » sont deux questions, et un brouillon répond non aux deux
 * pour deux raisons différentes — l'un n'est pas prêt, l'autre est retiré.
 */
export const MODELE_POSTE_CHOISISSABLE_PAR_STATUT: Readonly<Record<StatutModelePoste, boolean>> = {
  BROUILLON: false,
  PUBLIE: true,
  ARCHIVE: false,
};

/** Codes de refus. Une **règle**, jamais une phrase française (`HRP-007`). */
export const REFUS_MODELE_POSTE = {
  /** `CA-2` — on ne réécrit pas un modèle publié, on le versionne. */
  MODELE_FIGE: 'modele-poste-fige',
  /** `CA-4` — un modèle archivé ne se propose plus à une demande. */
  MODELE_INDISPONIBLE: 'modele-poste-indisponible',
  /** `CA-6` — la compétence doit venir du référentiel, vivante. */
  COMPETENCE_INCONNUE: 'modele-poste-competence-inconnue',
  COMPETENCE_EN_DOUBLE: 'modele-poste-competence-en-double',
  /**
   * `CA-6` — le niveau exigé doit exister sur l'échelle de l'entreprise
   * (`HRP-105`). Le schéma borne à 10 pour toutes les entreprises ; c'est le
   * service qui connaît le plafond réel, sans quoi le déclencheur en base
   * était le premier à refuser — en 500.
   */
  NIVEAU_HORS_ECHELLE: 'modele-poste-niveau-hors-echelle',
  /** Publier un modèle sans une seule mission ne décrit rien. */
  MODELE_VIDE: 'modele-poste-vide',
} as const;

export type RefusModelePoste = (typeof REFUS_MODELE_POSTE)[keyof typeof REFUS_MODELE_POSTE];

/**
 * Le motif de la lecture seule (`CA-7`, `HRP-077`, même arbitrage).
 *
 * **Deux causes, un seul rendu, deux messages** : « vous n'avez pas ce
 * droit » n'appelle rien, « ce modèle est publié » propose d'en tirer une
 * version. Les confondre ferait chercher un droit là où il suffit d'un
 * geste — et dire qu'une porte existe quand on ne peut pas l'ouvrir
 * n'aiderait personne (`HRP-070`).
 */
export const MOTIFS_LECTURE_SEULE_MODELE_POSTE = [
  'DROIT_MANQUANT',
  'MODELE_PUBLIE',
  'MODELE_ARCHIVE',
] as const;
export type MotifLectureSeuleModelePoste = (typeof MOTIFS_LECTURE_SEULE_MODELE_POSTE)[number];

/**
 * Pourquoi ce modèle ne se saisit pas, **calculé au serveur** (`HRP-069`).
 *
 * Le droit l'emporte sur le statut : sans `postes.modele.configurer`, un
 * brouillon se lit comme un modèle publié — proposer « créez une version » à
 * qui ne peut rien écrire serait une porte peinte sur un mur.
 */
export function motifLectureSeuleModelePoste(
  statut: StatutModelePoste,
  peutConfigurer: boolean,
): MotifLectureSeuleModelePoste | null {
  if (!peutConfigurer) return 'DROIT_MANQUANT';
  if (statut === 'ARCHIVE') return 'MODELE_ARCHIVE';
  return MODELE_POSTE_MODIFIABLE_PAR_STATUT[statut] ? null : 'MODELE_PUBLIE';
}

/**
 * Le rang de la prochaine version d'une **lignée** (`CA-2`).
 *
 * Le rang suit la lignée et non la version dont on part : versionner la v3
 * donne la v4, jamais une seconde v2 (`HRP-075`, même règle). Une fonction
 * pure, parce que c'est une décision et non une requête — la requête ne fait
 * que lui fournir le maximum.
 */
export function prochaineVersionModele(versionMaxDeLaLignee: number): number {
  return versionMaxDeLaLignee + 1;
}

/**
 * Délai moyen de recrutement, en **centièmes de jour entiers** (`CA-5`).
 *
 * L'unité est celle de `HRP-092` et pour la même raison : `AVG` en SQL rend
 * un `double precision`, et aucun flottant n'entre dans un chiffre que
 * quelqu'un recomptera (ADR 0001, `HRP-083`). L'arithmétique est entière de
 * bout en bout, division finale comprise.
 *
 * **Rien de pourvu n'est pas zéro** (`HRP-083`, `HRP-092`) : sans un seul
 * poste pourvu le délai vaut `null` et s'affiche « — ». Zéro ferait du modèle
 * dont personne n'a encore rien tiré le plus rapide du catalogue.
 */
export function delaiMoyenEnCentiemesDeJour(delaisEnCentiemes: readonly number[]): number | null {
  if (delaisEnCentiemes.length === 0) return null;
  const total = delaisEnCentiemes.reduce((somme, delai) => somme + delai, 0);
  return arrondirDivision(total, delaisEnCentiemes.length);
}

/**
 * Le délai d'un recrutement : de la soumission à la clôture, en centièmes de
 * jour.
 *
 * **De la soumission et non de la création** : un brouillon laissé trois
 * semaines dans un onglet n'est pas un délai de recrutement, c'est une
 * hésitation. Le repère est le moment où la demande cesse d'appartenir à son
 * auteur seul (`HRP-092`, « rendues » et non « finalisées », même soin à ne
 * pas imputer à quelqu'un l'attente d'un autre).
 */
export function delaiRecrutementEnCentiemes(
  soumiseLe: Date | null,
  pourvueLe: Date | null,
): number | null {
  if (soumiseLe === null || pourvueLe === null) return null;
  const millisecondes = pourvueLe.getTime() - soumiseLe.getTime();
  if (millisecondes < 0) return null;
  return arrondirDivision(millisecondes * 100, MS_PAR_JOUR);
}

const MS_PAR_JOUR = 24 * 60 * 60 * 1000;
