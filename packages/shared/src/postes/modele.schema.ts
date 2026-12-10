/**
 * Modèles de fiches de poste : entrée et projections (`HRP-109`,
 * `EXI-POS-02`, écran `POS-TPL-001`).
 *
 * Les schémas sont `.strict()` : un champ inconnu est **refusé et non
 * ignoré** (`HRP-072`, `HRP-081`) — le client qui l'envoie croit qu'il sert.
 */

import { z } from 'zod';
import { EXIGENCES_COMPETENCE, type ExigenceCompetence } from '../competences/referentiel';
import { idStructureSchema } from '../organisation/structure.schema';
import {
  STATUTS_MODELE_POSTE,
  type MotifLectureSeuleModelePoste,
  type StatutModelePoste,
} from './modele';

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

/**
 * Une exigence de compétence du modèle (`CA-6`).
 *
 * **La forme est celle de `HRP-106`, délibérément** : la demande copie ces
 * lignes telles quelles, et deux formes voisines auraient fini par ne pas
 * porter les mêmes champs — celle qui en porterait un de trop serait celle
 * que la copie perdrait en silence.
 */
const exigenceModeleSchema = z
  .object({
    competenceId: idStructureSchema,
    exigence: z.enum(EXIGENCES_COMPETENCE),
    niveauMin: z.number().int().min(1).max(10),
  })
  .strict();

const corpsModeleSchema = z
  .object({
    intitule: z.string().trim().min(2).max(160),
    /**
     * Les missions, **un bloc de texte et non une liste de puces**.
     *
     * Le ticket le dit : « une fiche de poste est un point de départ
     * rédactionnel ». Une liste structurée aurait demandé un ordre, une clé
     * et une migration le jour où quelqu'un veut un paragraphe
     * d'introduction, pour une donnée que personne ne requête.
     */
    missions: z.string().trim().max(4000).nullish(),
    experienceMinAnnees: z.number().int().min(0).max(50).nullish(),
    /** Grade de rattachement, facultatif : tous les postes n'en portent pas. */
    gradeId: idStructureSchema.nullish(),
    competences: z.array(exigenceModeleSchema).max(30).default([]),
  })
  .strict();

export const creerModelePosteSchema = corpsModeleSchema;
export type CreerModelePosteInput = z.infer<typeof creerModelePosteSchema>;

/**
 * La modification réécrit le modèle **en entier**, jamais un delta
 * (`HRP-024`, `HRP-098`, `HRP-106`, même engagement) : l'absence d'une
 * compétence aurait été ambiguë — « retirée » ou « pas touchée » — et c'est
 * la lecture indulgente qu'on aurait retenue.
 *
 * Elle n'est acceptée que sur un **brouillon** (`CA-2`) ; sur un modèle
 * publié, le même corps s'envoie à `POST /:id/versions`.
 */
export const modifierModelePosteSchema = corpsModeleSchema;
export type ModifierModelePosteInput = z.infer<typeof modifierModelePosteSchema>;

/**
 * Dupliquer exige un **nom**, versionner n'en demande pas (`CA-2`, `CA-3`).
 *
 * C'est la différence même entre les deux gestes, rendue par le contrat :
 * une version garde l'intitulé de sa lignée, une duplication en ouvre une
 * autre et doit donc pouvoir se nommer (`HRP-075`, `HRP-098`).
 */
export const dupliquerModelePosteSchema = z
  .object({ intitule: z.string().trim().min(2).max(160) })
  .strict();
export type DupliquerModelePosteInput = z.infer<typeof dupliquerModelePosteSchema>;

/** Filtres de la liste. `.strict()` : rien d'autre ne sélectionne la population. */
export const listerModelesPosteSchema = z
  .object({
    statut: z.enum(STATUTS_MODELE_POSTE).optional(),
    /**
     * Par défaut la liste ne rend que **la dernière version de chaque
     * lignée** : montrer les sept versions d'un modèle dans un choix de
     * création reviendrait à demander laquelle est la bonne.
     */
    toutesVersions: z.coerce.boolean().optional(),
  })
  .strict();
export type ListerModelesPosteQuery = z.infer<typeof listerModelesPosteSchema>;

// ---------------------------------------------------------------------------
// Sortie
// ---------------------------------------------------------------------------

export interface ExigenceModelePosteFiche {
  competenceId: string;
  libelle: string;
  exigence: ExigenceCompetence;
  niveauMin: number;
  /**
   * La compétence a-t-elle été archivée **depuis** (`HRP-105`) ?
   *
   * Dit plutôt que filtré : une exigence qui disparaîtrait d'une fiche
   * publiée réécrirait le passé, et le lecteur chercherait une ligne qu'il
   * se souvient d'avoir saisie.
   */
  competenceArchivee: boolean;
}

/**
 * L'usage d'un modèle (`CA-5`), **compté et jamais stocké**.
 *
 * `HRP-075` l'avait posé pour les grilles d'évaluation : un compteur dérive
 * au premier bug et ne sait pas dire pourquoi il vaut ce qu'il vaut. Le
 * comptage porte sur la **lignée** et non sur la seule version ouverte :
 * « combien de recrutements ce modèle a-t-il servis » est une question de
 * métier, et la découper par version répondrait à une autre.
 */
export interface UsageModelePoste {
  /** Demandes nées de ce modèle, toutes versions de la lignée confondues. */
  demandesCount: number;
  /** Celles qui ont abouti — le dénominateur du délai moyen. */
  pourvuesCount: number;
  /**
   * Délai moyen entre soumission et clôture, en **centièmes de jour
   * entiers**, ou `null` si rien n'a encore été pourvu (`HRP-092`).
   */
  delaiMoyenCentiemesDeJour: number | null;
}

/** Un modèle de fiche de poste, tel que l'écran le reçoit. */
export interface ModelePosteFiche {
  id: string;
  intitule: string;
  missions: string | null;
  experienceMinAnnees: number | null;
  grade: { id: string; libelle: string } | null;
  statut: StatutModelePoste;
  version: number;
  /** La racine de la lignée : l'identifiant sous lequel l'usage se compte. */
  ligneeId: string;
  competences: readonly ExigenceModelePosteFiche[];
  usage: UsageModelePoste;
  /** Décidé au serveur (`HRP-069`) : un bouton grisé muet se lit comme une panne. */
  modifiable: boolean;
  motifLectureSeule: MotifLectureSeuleModelePoste | null;
  creeLe: string;
  majLe: string;
}

/** Un modèle, tel que la liste le reçoit — sans ses compétences. */
export type ModelePosteLigne = Omit<ModelePosteFiche, 'competences' | 'missions'> & {
  competencesCount: number;
};

/**
 * Le pré-remplissage d'une demande (`CA-1`), **dans la forme du formulaire
 * de `HRP-107`** et non dans celle du modèle.
 *
 * Promesse tenue une sixième fois (`HRP-077`, `HRP-082`, `HRP-089`,
 * `HRP-091`) : ce que le serveur rend ici *est* ce que l'écran affiche, si
 * bien qu'il n'existe aucune traduction intermédiaire où un champ se perd.
 */
export interface PreRemplissageDemandePoste {
  modeleId: string;
  modeleVersion: number;
  intitule: string;
  missions: string | null;
  experienceMinAnnees: number | null;
  competences: readonly ExigenceModelePosteFiche[];
}
