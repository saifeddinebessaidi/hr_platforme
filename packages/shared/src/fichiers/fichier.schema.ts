/**
 * Socle de stockage de fichiers (HRP-044).
 *
 * Trois règles, et chacune répond à une façon précise dont un document
 * personnel finit par fuir :
 *
 *  • **chiffré au repos** — une sauvegarde de disque emportée ne doit pas être
 *    un contrat de travail lisible ;
 *  • **cloisonné par entreprise dans la clé elle-même** — un chemin qui porte
 *    le `tenant_id` rend la confusion visible, là où un identifiant opaque la
 *    rendrait silencieuse ;
 *  • **jamais d'URL publique permanente** — un lien copié dans un courriel
 *    survit des années à l'autorisation qui l'a produit.
 *
 * Le type est vérifié **par le contenu**, jamais par l'extension : renommer un
 * exécutable en `.pdf` prend une seconde.
 */

import { z } from 'zod';
import { PERMISSIONS, type Permission } from '../auth/permissions';

// ---------------------------------------------------------------------------
// Types autorisés — CA-5 et CA-6
// ---------------------------------------------------------------------------

export const TYPES_FICHIER = ['PDF', 'PNG', 'JPEG', 'DOCX', 'XLSX', 'CSV', 'JSON'] as const;

export type TypeFichier = (typeof TYPES_FICHIER)[number];

export const typeFichierSchema = z.enum(TYPES_FICHIER);

/** Type MIME servi au téléchargement, par type reconnu. */
export const MIME_PAR_TYPE: Readonly<Record<TypeFichier, string>> = {
  PDF: 'application/pdf',
  PNG: 'image/png',
  JPEG: 'image/jpeg',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  CSV: 'text/csv',
  JSON: 'application/json',
};

/** Taille maximale par défaut : 10 Mo, paramétrable par entreprise. */
export const TAILLE_FICHIER_MAX = 10 * 1024 * 1024;

/** Codes de refus, portés par `details[].rule` (`HRP-007`). */
export const REFUS_FICHIER = {
  /** Le contenu ne correspond à aucun type autorisé (`CA-5`, `CA-6`). */
  TYPE_NON_AUTORISE: 'fichier-type-non-autorise',
  /** Au-delà de la taille admise par l'entreprise (`CA-5`). */
  TROP_VOLUMINEUX: 'fichier-trop-volumineux',
  /** Fichier vide : rien à stocker, et presque toujours une erreur de dépôt. */
  VIDE: 'fichier-vide',
  /** Le lien est expiré ou altéré (`CA-2`). */
  LIEN_INVALIDE: 'fichier-lien-invalide',
} as const;

// ---------------------------------------------------------------------------
// Détection par nombre magique — CA-6
// ---------------------------------------------------------------------------

/** Signature en tête de fichier, et le type qu'elle désigne. */
interface Signature {
  type: TypeFichier;
  octets: readonly number[];
}

const SIGNATURES: readonly Signature[] = [
  // `%PDF-`
  { type: 'PDF', octets: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { type: 'PNG', octets: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  // `FF D8 FF` : début de tout JPEG, quelle que soit sa variante.
  { type: 'JPEG', octets: [0xff, 0xd8, 0xff] },
];

/** En-tête d'archive ZIP, commun à `DOCX` et `XLSX`. */
const ZIP = [0x50, 0x4b, 0x03, 0x04];

function commencePar(octets: Uint8Array, signature: readonly number[]): boolean {
  if (octets.length < signature.length) return false;
  return signature.every((valeur, index) => octets[index] === valeur);
}

/**
 * Les deux formats OOXML partagent l'en-tête ZIP : seul leur contenu les
 * sépare.
 *
 * On cherche le nom du premier dossier de l'archive — `word/` pour un document,
 * `xl/` pour un classeur — dans les premiers kilo-octets, là où se trouvent les
 * en-têtes locaux. C'est une **heuristique**, et elle est assumée : lire
 * l'archive pour de bon demanderait un décompresseur dans une fonction pure, et
 * les deux formats ne se distinguent de toute façon que par leur contenu.
 */
function typeOoxml(octets: Uint8Array): TypeFichier | null {
  const tete = new TextDecoder('latin1').decode(octets.subarray(0, 4096));
  if (tete.includes('word/')) return 'DOCX';
  if (tete.includes('xl/')) return 'XLSX';
  return null;
}

/**
 * Le CSV n'a **pas** de signature.
 *
 * C'est une limite réelle du format, pas un oubli : un fichier CSV est du
 * texte, et rien ne le distingue d'un autre texte. Ce qui est vérifié est donc
 * ce qui peut l'être — que le contenu est bien du texte, sans octet nul, et
 * décodable en UTF-8. Un fichier binaire renommé en `.csv` échoue ici.
 */
function estDuTexte(octets: Uint8Array): boolean {
  if (octets.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(octets);
    return true;
  } catch {
    return false;
  }
}

/**
 * Le JSON n'a pas de signature non plus, mais il se **vérifie** (`HRP-099`).
 *
 * À la différence du CSV, dont on ne peut dire que « c'est du texte », un
 * JSON se parse : un contenu annoncé `.json` qui n'en est pas est refusé. Le
 * contrôle est donc plus strict que celui du CSV, pas plus lâche — ce qui
 * importe, puisque ce type existe pour l'export de données personnelles
 * (`HRP-099`) et qu'il devient du même coup déposable partout où un document
 * l'est.
 */
function estDuJson(octets: Uint8Array): boolean {
  if (!estDuTexte(octets)) return false;
  try {
    JSON.parse(new TextDecoder('utf-8').decode(octets));
    return true;
  } catch {
    return false;
  }
}

/**
 * Type réel d'un contenu, **déduit de ses octets** (`CA-6`).
 *
 * `null` quand rien ne correspond : le dépôt est alors refusé. L'extension du
 * nom d'origine n'entre jamais dans cette décision — elle est déclarative, et
 * renommer un exécutable en `.pdf` prend une seconde.
 *
 * `extensionAnnoncee` ne sert qu'au seul cas que les octets ne tranchent
 * pas : du texte, qui n'est un CSV que si c'est ainsi qu'il est annoncé. Un
 * texte annoncé `.pdf` reste refusé.
 */
export function detecterLeType(octets: Uint8Array, extensionAnnoncee?: string): TypeFichier | null {
  if (octets.length === 0) return null;

  for (const signature of SIGNATURES) {
    if (commencePar(octets, signature.octets)) return signature.type;
  }

  if (commencePar(octets, ZIP)) return typeOoxml(octets);

  const extension = (extensionAnnoncee ?? '').toLowerCase().replace(/^\./, '');
  if (extension === 'csv' && estDuTexte(octets)) return 'CSV';
  if (extension === 'json' && estDuJson(octets)) return 'JSON';

  return null;
}

/** Extension du nom d'origine, sans le point. Vide s'il n'y en a pas. */
export function extensionDe(nom: string): string {
  const point = nom.lastIndexOf('.');
  return point <= 0 ? '' : nom.slice(point + 1).toLowerCase();
}

// ---------------------------------------------------------------------------
// Clé de stockage — CA-1
// ---------------------------------------------------------------------------

/**
 * Domaines qui déposent des fichiers.
 *
 * Liste close : elle entre dans le chemin de stockage, et un domaine libre y
 * ferait entrer une chaîne venue d'une requête.
 */
export const DOMAINES_FICHIER = [
  'employe_document',
  'conge_justificatif',
  'import',
  /**
   * Export des données personnelles d'une personne (`HRP-099`, `CA-2`).
   *
   * Un domaine à lui, et non `employe_document` : un export n'est pas une
   * pièce du dossier — il n'a ni catégorie, ni visibilité, ni date
   * d'expiration, et surtout il ne doit pas apparaître dans « mes documents ».
   * Le ranger là l'aurait aussi fait ouvrir par `employes.document.consulter`,
   * c'est-à-dire par une permission qui n'a pas décidé de le produire.
   */
  'export_personnel',
] as const;

export type DomaineFichier = (typeof DOMAINES_FICHIER)[number];

export const domaineFichierSchema = z.enum(DOMAINES_FICHIER);

/**
 * Clé de stockage : `tenant/<tenant_id>/<domaine>/<annee>/<uuid>`.
 *
 * Le `tenant_id` est **dans le chemin** et non seulement dans une colonne
 * (`CA-1`). Deux raisons : une inspection du stockage montre immédiatement à
 * qui appartient quoi, et une erreur d'isolation se voit — un fichier de A
 * sous le préfixe de B saute aux yeux, là où un identifiant opaque n'aurait
 * rien dit.
 *
 * Fonction pure : la construction du chemin se vérifie sans écrire un octet.
 */
export function cleDeStockage(entree: {
  tenantId: string;
  domaine: DomaineFichier;
  annee: number;
  identifiant: string;
}): string {
  return `tenant/${entree.tenantId}/${entree.domaine}/${String(entree.annee)}/${entree.identifiant}`;
}

/** Le `tenant_id` porté par une clé, ou `null` si la forme n'est pas la bonne. */
export function tenantDeLaCle(cle: string): string | null {
  const morceaux = cle.split('/');
  return morceaux[0] === 'tenant' && morceaux.length === 5 ? (morceaux[1] ?? null) : null;
}

// ---------------------------------------------------------------------------
// Liens signés — CA-2
// ---------------------------------------------------------------------------

/**
 * Permission exigée pour **obtenir un lien**, par domaine.
 *
 * Le socle ne connaît aucun métier, mais il sait à quelle porte frapper : le
 * domaine est inscrit sur le fichier au dépôt, et c'est lui qui désigne le
 * droit. Écrire la table ici plutôt que dans chaque contrôleur évite qu'un
 * domaine ajouté demain reste sans contrôle — un `Record` complet ne compile
 * pas s'il en manque un.
 */
export const PERMISSION_LECTURE_PAR_DOMAINE: Readonly<Record<DomaineFichier, Permission>> = {
  employe_document: PERMISSIONS.EMPLOYES_DOCUMENT_CONSULTER,
  conge_justificatif: PERMISSIONS.CONGES_DEMANDE_CONSULTER,
  import: PERMISSIONS.EMPLOYES_FICHE_CREER,
  // Le relire, c'est le produire à nouveau : même porte (`HRP-099`).
  export_personnel: PERMISSIONS.EMPLOYES_DONNEES_EXPORTER,
};

/** Permission exigée pour **supprimer**, par domaine. */
export const PERMISSION_SUPPRESSION_PAR_DOMAINE: Readonly<Record<DomaineFichier, Permission>> = {
  employe_document: PERMISSIONS.EMPLOYES_DOCUMENT_SUPPRIMER,
  conge_justificatif: PERMISSIONS.CONGES_DEMANDE_VALIDER,
  import: PERMISSIONS.EMPLOYES_FICHE_CREER,
  export_personnel: PERMISSIONS.EMPLOYES_DONNEES_EXPORTER,
};

/**
 * Durée de validité d'un lien : **cinq minutes**.
 *
 * Assez pour cliquer, trop peu pour partager. Un lien recopié dans un courriel
 * ou un fil de discussion est périmé avant d'avoir été relu — c'est le partage
 * involontaire que cette durée vise, pas l'attaquant.
 */
export const DUREE_LIEN_SECONDES = 5 * 60;

/** Segment de la route de téléchargement. Écrit une fois, lu des deux côtés. */
export const NOM_FICHIER_LIEN = 'telecharger';

export interface FichierFiche {
  id: string;
  nomOrigine: string;
  type: TypeFichier;
  taille: number;
  domaine: DomaineFichier;
  /** Empreinte SHA-256, en hexadécimal. Elle permet de détecter un doublon. */
  empreinte: string;
  deposeLe: string;
}

/** Lien signé, tel que l'API le rend. */
export interface LienSigne {
  /** Chemin relatif à l'API, jeton compris. */
  url: string;
  /** Instant d'expiration, en ISO 8601. */
  expireLe: string;
}
