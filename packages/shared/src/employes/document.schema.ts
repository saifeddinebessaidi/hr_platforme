/**
 * Documents de l'employé (HRP-045, écran `EMP-DOC-001`).
 *
 * Ce qui distingue un dossier RH d'un partage de fichiers tient en deux
 * choses, et toutes deux sont ici :
 *
 *  • **qui voit quoi** ne dépend pas d'un dossier ni d'un partage, mais d'une
 *    règle écrite : la relation à l'employé, la sensibilité du document, et un
 *    partage explicite avec la hiérarchie ;
 *  • **qui a ouvert quoi** se conserve. Un contrat téléchargé laisse une
 *    trace nominative, parce que la question « qui a lu mon contrat ? » doit
 *    pouvoir trouver une réponse.
 */

import { z } from 'zod';
import { dateCivileSchema } from './employe.schema';

// ---------------------------------------------------------------------------
// Catégories et sensibilité
// ---------------------------------------------------------------------------

export const CATEGORIES_DOCUMENT = [
  'CONTRAT',
  'AVENANT',
  'ATTESTATION',
  'DIPLOME',
  'AUTRE',
] as const;

export type CategorieDocument = (typeof CATEGORIES_DOCUMENT)[number];

export const categorieDocumentSchema = z.enum(CATEGORIES_DOCUMENT);

/**
 * Niveaux de sensibilité, **du moins au plus fermé**.
 *
 * L'ordre n'est pas décoratif : `CONFIDENTIEL_RH` est le seul que la règle
 * traite à part — il n'est jamais visible d'un manager, quelle que soit la
 * catégorie et quel que soit le partage consenti.
 */
export const SENSIBILITES_DOCUMENT = ['NORMAL', 'SENSIBLE', 'CONFIDENTIEL_RH'] as const;

export type SensibiliteDocument = (typeof SENSIBILITES_DOCUMENT)[number];

export const sensibiliteDocumentSchema = z.enum(SENSIBILITES_DOCUMENT);

/**
 * La consultation de ce document se conserve-t-elle ?
 *
 * Tout ce qui n'est pas `NORMAL`. Tracer **toutes** les ouvertures noierait
 * les consultations qui comptent dans le bruit d'une attestation de travail
 * téléchargée deux fois par semaine.
 */
export function exigeUnHistorique(sensibilite: SensibiliteDocument): boolean {
  return sensibilite !== 'NORMAL';
}

/**
 * Partage avec la hiérarchie proposé **par défaut**, selon la catégorie.
 *
 * Un diplôme ou une attestation concernent l'exercice du poste ; un contrat et
 * ses avenants portent la rémunération et les clauses, qui ne regardent pas la
 * ligne hiérarchique. Ce n'est qu'un défaut : le déposant décide, document par
 * document — « explicitement partagé » veut dire que quelqu'un l'a voulu.
 */
export const PARTAGE_MANAGER_PAR_DEFAUT: Readonly<Record<CategorieDocument, boolean>> = {
  CONTRAT: false,
  AVENANT: false,
  ATTESTATION: true,
  DIPLOME: true,
  AUTRE: false,
};

// ---------------------------------------------------------------------------
// La règle de visibilité — CA-1, CA-2, CA-5
// ---------------------------------------------------------------------------

/** Lien entre l'appelant et le dossier, tel que la garde l'établit. */
export type RelationAuDossier = 'propre' | 'equipe' | 'tous' | 'aucune';

/** Ce qu'il faut savoir d'un document pour décider s'il est visible. */
export interface DocumentVisible {
  sensibilite: SensibiliteDocument;
  /** L'employé lui-même peut-il le voir ? Un document RH interne ne l'est pas. */
  visibleParEmploye: boolean;
  /** Partagé avec la ligne hiérarchique, explicitement (`CA-2`). */
  partageAvecLeManager: boolean;
}

/**
 * Qui voit quoi (`CA-1`, `CA-2`).
 *
 * Fonction **pure** : la matrice relation × sensibilité × partage doit se lire
 * et s'éprouver d'un coup d'œil, cas par cas, sans base — c'est elle qui
 * décide de la confidentialité d'un contrat de travail.
 *
 * Trois règles, et la deuxième est celle que le ticket écrit en toutes
 * lettres :
 *
 *  • **l'employé** voit ce qui lui est destiné, et rien d'autre : un document
 *    déposé pour les RH sur son dossier ne lui est pas montré ;
 *  • **le manager** ne voit que ce qui lui est explicitement partagé, et
 *    **jamais** un `CONFIDENTIEL_RH` — le partage ne l'ouvre pas, aucune
 *    catégorie ne l'ouvre ;
 *  • **les RH** voient tout : c'est leur dossier.
 */
export function peutVoirLeDocument(
  document: DocumentVisible,
  relation: RelationAuDossier,
): boolean {
  switch (relation) {
    case 'tous':
      return true;
    case 'equipe':
      return document.sensibilite !== 'CONFIDENTIEL_RH' && document.partageAvecLeManager;
    case 'propre':
      return document.visibleParEmploye;
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Contrats
// ---------------------------------------------------------------------------

export const NOM_DOCUMENT_MAX = 200;

/** Codes de refus, portés par `details[].rule`. */
export const REFUS_DOCUMENT = {
  /** Le dossier visé n'existe pas, ou l'appelant n'y a pas accès (`CA-5`). */
  INTROUVABLE: 'document-introuvable',
} as const;

/**
 * Dépôt d'un document.
 *
 * Le contenu voyage en **base64 dans le corps JSON**, et non en `multipart`.
 * C'est un choix assumé : le téléversement par formulaire demanderait une
 * dépendance supplémentaire, et le poste travaille hors ligne. Le surcoût est
 * d'un tiers de la taille, borné par le plafond de `HRP-044`.
 */
export const deposerDocumentSchema = z.object({
  employeId: z.uuid(),
  categorie: categorieDocumentSchema,
  sensibilite: sensibiliteDocumentSchema.default('NORMAL'),
  /** Nom tel qu'il s'affichera. Par défaut, celui du fichier déposé. */
  titre: z.string().trim().min(1).max(NOM_DOCUMENT_MAX).optional(),
  nomFichier: z.string().trim().min(1).max(255),
  contenuBase64: z.string().min(1),
  /** Par défaut `true` : un document déposé sur un dossier est pour son titulaire. */
  visibleParEmploye: z.boolean().optional(),
  /** Par défaut, celui de la catégorie (`PARTAGE_MANAGER_PAR_DEFAUT`). */
  partageAvecLeManager: z.boolean().optional(),
  /** Échéance, pour les rappels de `HRP-046`. */
  dateExpiration: dateCivileSchema.nullish(),
});

export type DeposerDocumentInput = z.infer<typeof deposerDocumentSchema>;

export interface DocumentFiche {
  id: string;
  employeId: string;
  titre: string;
  categorie: CategorieDocument;
  sensibilite: SensibiliteDocument;
  visibleParEmploye: boolean;
  partageAvecLeManager: boolean;
  dateExpiration: string | null;
  /**
   * Jours restants avant l'échéance, **négatif** une fois dépassée (`HRP-046`,
   * CA-3). `null` quand le document n'expire pas.
   *
   * Calculé au serveur plutôt que dans le navigateur : l'horloge d'un poste
   * mal réglé ferait afficher « expiré » à un document valide, ou l'inverse.
   */
  joursAvantExpiration: number | null;
  nomFichier: string;
  taille: number;
  deposeLe: string;
  deposantUserId: string | null;
}

/** Une ouverture de document, telle que l'historique la conserve (`CA-3`). */
export interface ConsultationDocument {
  id: string;
  documentId: string;
  acteurUserId: string | null;
  /** Adresse IP de l'appelant, telle que la requête la porte. */
  adresseIp: string | null;
  consulteLe: string;
}

// ---------------------------------------------------------------------------
// Présentation — HRP-073, CA-1 et CA-6
// ---------------------------------------------------------------------------

/** Une catégorie et les documents qu'elle porte, pour l'écran de l'employé. */
export interface GroupeDocuments {
  categorie: CategorieDocument;
  documents: readonly DocumentFiche[];
}

/**
 * Range les documents par catégorie, **dans l'ordre du catalogue** (`CA-1`).
 *
 * L'ordre vient de `CATEGORIES_DOCUMENT` et non d'un tri alphabétique : il
 * va du plus structurant au plus accessoire — contrat, avenant, attestation,
 * diplôme, le reste —, et c'est l'ordre dans lequel on cherche un document
 * quand on en cherche un. Un ordre alphabétique aurait mis « Attestation »
 * avant « Contrat » parce que la langue le veut, pas parce que l'usage le
 * demande.
 *
 * Une catégorie **vide ne figure pas** : elle se lirait comme un document
 * manquant plutôt que comme une catégorie que l'entreprise n'utilise pas.
 *
 * À l'intérieur, les plus récents d'abord : le document qu'on vient de
 * recevoir est celui qu'on vient chercher.
 */
export function grouperParCategorie(
  documents: readonly DocumentFiche[],
): readonly GroupeDocuments[] {
  return CATEGORIES_DOCUMENT.map((categorie) => ({
    categorie,
    documents: documents
      .filter((document) => document.categorie === categorie)
      .sort((a, b) => b.deposeLe.localeCompare(a.deposeLe)),
  })).filter((groupe) => groupe.documents.length > 0);
}

/**
 * Le document a-t-il dépassé son échéance (`CA-6`) ?
 *
 * Posé ici plutôt qu'à l'écran pour que l'affichage et les tests disent la
 * même chose — et pour rappeler que le compte est **signé et calculé au
 * serveur** (`HRP-046`) : l'horloge d'un poste mal réglé ne décide de rien.
 *
 * Un document expiré est **signalé, jamais masqué** : une attestation périmée
 * reste la preuve de ce qu'elle atteste, et la faire disparaître laisserait
 * croire qu'elle n'a jamais existé.
 */
export function estExpire(document: Pick<DocumentFiche, 'joursAvantExpiration'>): boolean {
  return document.joursAvantExpiration !== null && document.joursAvantExpiration < 0;
}
