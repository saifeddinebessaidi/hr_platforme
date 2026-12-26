import { z } from 'zod';

/**
 * Export des données personnelles d'une personne (`HRP-099`, `CA-2`, `CA-8`).
 *
 * Six décisions portent ce fichier.
 *
 * **`CA-8` est une forme, jamais un filtre** (`HRP-072`, `HRP-090`, `HRP-091`,
 * `HRP-094`, même technique). « Exclut les données d'autres personnes » ne se
 * tient pas en prenant soin de ne pas remplir un champ : il n'existe, dans
 * tout ce fichier, **aucun champ où le nom d'un tiers pourrait entrer** — ni
 * valideur de congé, ni évaluateur, ni déposant de document, ni responsable
 * hiérarchique. Un champ optionnel qu'on aurait eu soin de laisser vide
 * aurait fini rempli, parce qu'il est là.
 *
 * **Le manager n'y figure pas, et c'est délibéré.** « X est rattaché à Y »
 * est autant la donnée de Y que celle de X : l'export est un fichier qui sort
 * de la plateforme et qu'on remet en main propre, là où l'organigramme reste
 * derrière une permission. Le rattachement **organisationnel** — département,
 * site, grade — reste, parce qu'il ne nomme personne.
 *
 * **Une évaluation n'entre que si elle est publiable.** `RG-EVA-08` dit ce que
 * l'évalué peut lire, et un export ne peut pas être plus ouvert que l'écran
 * sur la même donnée (`HRP-041`, `HRP-073`, même règle) : une évaluation
 * encore en brouillon, ou d'une campagne qui ne publie pas, n'y est pas.
 *
 * **Le contenu des documents n'est pas dans le fichier** (écart assumé) :
 * l'archive ZIP demanderait une bibliothèque qu'on ne peut pas installer hors
 * ligne, et un second chemin de téléchargement aurait créé l'endroit où l'une
 * des deux copies oublie de consigner la consultation (`HRP-073`, même
 * arbitrage). Chaque document y est **désigné**, et s'ouvre par le lien signé
 * qui existe déjà.
 *
 * **Les sections sont déclarées une fois**, pour le fichier et pour l'écran :
 * `CA-8` les énumère, et un test tient la liste face au contenu produit — une
 * section ajoutée sans être rangée n'apparaîtrait nulle part (`HRP-096`, même
 * garde-fou).
 *
 * **Le fichier est du JSON et il est lisible** : `CA-2` demande « un format
 * lisible », pas un format bureautique. Le JSON indenté se lit dans un
 * navigateur, se relit par un outil, et ne demande aucune bibliothèque — un
 * CSV aurait dû aplatir cinq sections de formes différentes en un tableau.
 */

// ---------------------------------------------------------------------------
// Les sections — CA-8
// ---------------------------------------------------------------------------

/** Les cinq sections que `CA-8` énumère, dans l'ordre où le fichier les range. */
export const SECTIONS_EXPORT = [
  'informations',
  'conges',
  'evaluations',
  'documents',
  'acces',
] as const;

export type SectionExport = (typeof SECTIONS_EXPORT)[number];

// ---------------------------------------------------------------------------
// Ce que chaque section porte
// ---------------------------------------------------------------------------

/**
 * Le dossier, tel que son titulaire le lit (`HRP-070`).
 *
 * Les rattachements sont des **libellés** et non des identifiants : le fichier
 * se relit des années plus tard, hors de la plateforme, où aucun identifiant
 * ne se résout (`HRP-043`, même raison).
 */
export interface InformationsExportees {
  matricule: string;
  prenom: string;
  nom: string;
  adresseProfessionnelle: string;
  poste: string;
  departement: string;
  site: string;
  grade: string | null;
  statut: string;
  dateEmbauche: string;
  dateDepart: string | null;
  /** Demi-journées travaillées, du lundi au dimanche (`HRP-059`). */
  rythmeTravail: readonly number[];
  equipe: string | null;
  genre: string | null;
  dateNaissance: string | null;
  regimeHeures: number | null;
  telephoneProfessionnel: string | null;
  telephonePersonnel: string | null;
  courrielPersonnel: string | null;
  adressePersonnelle: string | null;
  codePostal: string | null;
  ville: string | null;
  pays: string | null;
  contactUrgenceNom: string | null;
  contactUrgenceLien: string | null;
  contactUrgenceTelephone: string | null;
  /** Les champs déclarés par l'entreprise, valeurs comprises (`HRP-035`). */
  champsPersonnalises: Readonly<Record<string, unknown>>;
}

/**
 * Une absence. **Aucun valideur** : qui a tranché est la donnée d'un tiers,
 * et le fait qui concerne la personne est la décision, pas son auteur.
 */
export interface AbsenceExportee {
  type: string;
  debut: string;
  fin: string;
  demiJournees: number;
  /** Autorisation d'absence : sa durée, quand elle se compte en minutes. */
  dureeMinutes: number | null;
  statut: string;
  demandeeLe: string;
  decideeLe: string | null;
  /** Le motif qu'**elle** a écrit en demandant. Jamais celui d'un refus reçu. */
  motif: string | null;
}

/** Un mouvement de solde, pour que « pourquoi ai-je ce solde ? » ait sa réponse. */
export interface MouvementExporte {
  type: string;
  nature: string;
  demiJournees: number;
  dateEffet: string;
  motif: string | null;
}

export interface CongesExportes {
  absences: readonly AbsenceExportee[];
  mouvementsDeSolde: readonly MouvementExporte[];
}

/** Un critère noté, recopié du détail figé (`HRP-083`). */
export interface CritereExporte {
  libelle: string;
  note: number | null;
  noteMax: number;
  ponderationCentiemes: number;
  /** Le commentaire porté **sur ce critère**. Il décrit son travail à elle. */
  commentaire: string | null;
}

/**
 * Une évaluation finalisée et publiable (`RG-EVA-08`).
 *
 * **Sans aucun nom** : ni l'évaluateur, ni le conducteur de l'entretien. Son
 * identité est lisible sur l'écran de l'évalué (`RG-EVA-09`, `HRP-089`), où
 * elle reste derrière une session ; un fichier remis en main propre n'a pas à
 * la porter.
 */
export interface EvaluationExportee {
  campagne: string;
  periode: string;
  statut: string;
  /** Score publié, en centièmes de point (`HRP-083`). `null` : rien de noté. */
  scoreCentiemes: number | null;
  noteMax: number;
  criteres: readonly CritereExporte[];
  pointsForts: string | null;
  axesProgres: string | null;
  /** Ce qu'**elle** a écrit en prenant connaissance (`HRP-090`). */
  sonCommentaire: string | null;
  finaliseeLe: string | null;
}

/** Un document de son dossier. Le contenu s'obtient par son lien signé. */
export interface DocumentExporte {
  documentId: string;
  titre: string;
  categorie: string;
  deposeLe: string;
  expireLe: string | null;
}

/**
 * Le compte applicatif et **ses** accès à elle.
 *
 * Ce qui n'y est **pas** : les consultations de son dossier par les RH. Elles
 * nomment des tiers, c'est-à-dire exactement ce que `CA-8` exclut ; elles
 * vivent au journal d'audit, qui a son écran et sa permission (`HRP-027`).
 */
export interface AccesExportes {
  /** `null` : aucun compte n'a jamais été ouvert pour cette personne. */
  adresseDeConnexion: string | null;
  statutDuCompte: string | null;
  doubleAuthentification: boolean;
  /** Libellés des rôles détenus. Un rôle n'est pas une personne. */
  roles: readonly string[];
  derniereConnexion: string | null;
  connexions: number;
}

// ---------------------------------------------------------------------------
// Le fichier
// ---------------------------------------------------------------------------

/**
 * Le fichier produit (`CA-2`).
 *
 * `genereLe` et `entreprise` en tête : un fichier remis six mois plus tard
 * doit dire de quand il date et de qui il vient, sans quoi il ne prouve rien.
 */
export interface ExportPersonnel {
  genereLe: string;
  entreprise: string;
  employeId: string;
  informations: InformationsExportees;
  conges: CongesExportes;
  evaluations: readonly EvaluationExportee[];
  documents: readonly DocumentExporte[];
  acces: AccesExportes;
}

/** Version du format, pour que deux fichiers de deux années se distinguent. */
export const VERSION_EXPORT = 1;

/**
 * Nom du fichier remis.
 *
 * Le **matricule** et non le nom : un fichier qui porte le nom d'une personne
 * la désigne dans la liste des téléchargements de qui l'a produit, et dans
 * tout dossier partagé où il atterrira ensuite.
 */
export function nomFichierExportPersonnel(matricule: string, jour: string): string {
  const matriculeNettoye = matricule.replace(/[^A-Za-z0-9_-]/g, '-');
  return `donnees-personnelles-${matriculeNettoye}-${jour}.json`;
}

/** Ce que l'écran reçoit une fois l'export produit : de quoi le télécharger. */
export interface ResumeExportPersonnel {
  fichierId: string;
  nomFichier: string;
  tailleOctets: number;
  genereLe: string;
  /** Le registre reste la source : l'export répond à une demande (`CA-6`). */
  demandeId: string;
}

/**
 * Le corps de la demande d'export.
 *
 * `.strict()` et **sans identifiant d'employé** : le dossier vient de la
 * demande enregistrée, jamais du client — c'est elle qui fixe le périmètre, et
 * accepter un identifiant aurait ouvert l'export de n'importe qui depuis
 * n'importe quelle demande (`HRP-060`, même forme).
 */
export const executionExportSchema = z.object({}).strict();
