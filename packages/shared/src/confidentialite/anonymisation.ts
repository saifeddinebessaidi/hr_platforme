import { z } from 'zod';

/**
 * Anonymisation d'un dossier parti (`HRP-099`, `CA-3`, `CA-4`, `CA-7`).
 *
 * Six décisions portent ce fichier.
 *
 * **On anonymise un dossier, on ne le supprime pas.** `CA-3` demande que les
 * évaluations et les congés passés existent encore et que les agrégats soient
 * inchangés : supprimer la ligne les aurait emportés par `Restrict` ou par
 * cascade, et un rapport d'effectif de 2024 aurait perdu des gens qui y
 * étaient. La clé reste donc, et c'est ce qui rend l'opération possible.
 *
 * **Ce qui est remplacé est une liste déclarée, jamais « tout sauf ».**
 * `CHAMPS_ANONYMISES` nomme les colonnes identifiantes une par une
 * (`HRP-080`, même règle) : une négation aurait anonymisé d'office toute
 * colonne ajoutée demain — y compris le rattachement ou la date d'embauche,
 * c'est-à-dire exactement les agrégats qu'on préserve.
 *
 * **Les valeurs de remplacement sont une fonction pure du seul identifiant.**
 * Deux conséquences voulues : le résultat est reproductible, donc éprouvable
 * sans base ; et il reste **unique** par dossier, ce qui laisse tenir les deux
 * contraintes d'unicité de la table — matricule et adresse professionnelle —
 * que des valeurs constantes auraient fait tomber au deuxième dossier
 * anonymisé.
 *
 * **Le suffixe n'est pas un pseudonyme réversible.** C'est la tête de
 * l'identifiant technique, qui ne portait déjà aucune donnée personnelle ; il
 * sert à distinguer deux lignes dans une liste, pas à retrouver qui elles
 * étaient. Aucune table de correspondance n'est conservée : `CA-4` dit
 * irréversible, et une table de correspondance aurait fait exactement
 * l'inverse.
 *
 * **Le compte applicatif suit le dossier.** Laisser l'adresse de connexion en
 * clair aurait rendu la personne identifiable d'un `SELECT` sur `app_user`,
 * et l'anonymisation n'aurait été qu'un rideau tiré devant une table.
 *
 * **Le refus se lit sur le dossier, pas sur l'appelant** : `CA-7` ferme
 * l'anonymisation d'une personne encore là, et c'est un fait du dossier —
 * aucun droit ne l'ouvre, pas même celui de l'administrateur.
 */

// ---------------------------------------------------------------------------
// Ce qui se refuse
// ---------------------------------------------------------------------------

/** Le dossier n'est pas parti : on n'anonymise pas quelqu'un qui travaille (`CA-7`). */
export const REFUS_DOSSIER_NON_PARTI = 'anonymisation-dossier-non-parti';
/** Déjà anonymisé : il n'y a plus rien à remplacer, et le redire mentirait. */
export const REFUS_DEJA_ANONYMISE = 'anonymisation-deja-faite';
/** La confirmation reçue ne nomme pas le dossier visé (`CA-4`). */
export const REFUS_CONFIRMATION = 'anonymisation-confirmation-invalide';

export type RefusAnonymisation =
  typeof REFUS_DOSSIER_NON_PARTI | typeof REFUS_DEJA_ANONYMISE | typeof REFUS_CONFIRMATION;

/** Le statut d'un dossier qui a quitté l'entreprise (`HRP-036`). */
const STATUT_PARTI = 'LEFT';

/** Ce qu'il faut savoir d'un dossier pour décider — rien d'autre. */
export interface DossierAAnonymiser {
  id: string;
  employeeNumber: string;
  status: string;
  anonymizedAt: Date | string | null;
}

/**
 * Peut-on anonymiser ce dossier, et sinon pourquoi ? (`CA-7`)
 *
 * Rend le **code de refus** et non un booléen (`HRP-085`, même forme) : « il
 * travaille encore » et « c'est déjà fait » n'appellent ni la même correction
 * ni le même message, et les confondre ferait chercher un droit manquant
 * devant une situation qui n'en demande aucun.
 *
 * L'ordre n'est pas indifférent : un dossier déjà anonymisé est forcément
 * parti, et répondre « il n'est pas parti » serait faux.
 */
export function refusAnonymisation(dossier: DossierAAnonymiser): RefusAnonymisation | null {
  if (dossier.anonymizedAt !== null) return REFUS_DEJA_ANONYMISE;
  if (dossier.status !== STATUT_PARTI) return REFUS_DOSSIER_NON_PARTI;
  return null;
}

/**
 * La confirmation attendue est le **matricule** du dossier (`CA-4`).
 *
 * Nommer ce qu'on détruit, et non cocher une case : une case se coche sans
 * lire (`HRP-079`, `HRP-098`), là où recopier un matricule oblige à regarder
 * de quel dossier il s'agit. C'est aussi le dernier moment où ce matricule
 * existe — l'anonymisation le remplace —, ce qui fait de la confirmation la
 * preuve qu'on a bien eu le bon dossier sous les yeux.
 *
 * **Exigée au serveur** : une confirmation d'écran disparaît au premier appel
 * direct à l'API (`HRP-087`, même arbitrage).
 */
export function confirmationValide(dossier: DossierAAnonymiser, confirmation: string): boolean {
  return confirmation.trim().toUpperCase() === dossier.employeeNumber.trim().toUpperCase();
}

// ---------------------------------------------------------------------------
// Ce qui est remplacé
// ---------------------------------------------------------------------------

/**
 * Les colonnes identifiantes du dossier, nommées une par une.
 *
 * Ce qui **n'y figure pas** est aussi une décision : le rattachement
 * (département, site, grade, manager), les dates d'embauche et de départ, le
 * statut, le rythme de travail et l'intitulé de poste restent — ce sont eux
 * les agrégats de `CA-3`, et les effacer aurait vidé tout rapport portant sur
 * une période passée (`HRP-095`).
 */
export const CHAMPS_ANONYMISES = [
  'employeeNumber',
  'firstName',
  'lastName',
  'workEmail',
  'phone',
  'personalPhone',
  'personalEmail',
  'address',
  'postalCode',
  'city',
  'country',
  'emergencyContactName',
  'emergencyContactRelation',
  'emergencyContactPhone',
  'gender',
  'birthDate',
  'pendingManagerRef',
  'customFields',
] as const;

export type ChampAnonymise = (typeof CHAMPS_ANONYMISES)[number];

/** Les valeurs neutres posées sur le dossier. */
export interface RemplacementDossier {
  employeeNumber: string;
  firstName: string;
  lastName: string;
  workEmail: string;
  phone: null;
  personalPhone: null;
  personalEmail: null;
  address: null;
  postalCode: null;
  city: null;
  country: null;
  emergencyContactName: null;
  emergencyContactRelation: null;
  emergencyContactPhone: null;
  gender: null;
  birthDate: null;
  pendingManagerRef: null;
  customFields: Record<string, never>;
}

/** Préfixe des valeurs neutres, reconnaissable à l'œil dans une liste. */
export const PREFIXE_ANONYME = 'ANON';

/**
 * Domaine réservé par la RFC 2606 : aucune adresse n'y est délivrable.
 *
 * Choisi plutôt qu'un domaine de l'entreprise : une adresse neutre ne doit
 * surtout pas pouvoir recevoir du courrier, sans quoi un rappel automatique
 * partirait un jour vers une boîte réelle appartenant à quelqu'un d'autre.
 */
export const DOMAINE_ANONYME = 'anonyme.invalid';

/**
 * Suffixe distinctif, tiré de l'identifiant technique.
 *
 * **La queue de l'identifiant et non sa tête.** Les dossiers sont des UUID v7,
 * dont les premiers caractères sont un horodatage de création : deux dossiers
 * créés dans la même minute — c'est-à-dire tout un import CSV (`HRP-047`) —
 * les auraient partagés, et le matricule anonyme du second aurait buté sur
 * l'unicité du premier. La queue, elle, est tirée au hasard.
 *
 * Douze caractères : assez pour que la collision ne se produise pas dans une
 * entreprise, trop peu pour ressembler à une clé. Ce qui reste ne porte
 * aucune donnée personnelle, et surtout pas l'instant de l'embauche.
 */
export const LONGUEUR_SUFFIXE_ANONYME = 12;

export function suffixeAnonyme(id: string): string {
  return id.replace(/-/g, '').slice(-LONGUEUR_SUFFIXE_ANONYME).toUpperCase();
}

/**
 * Les valeurs neutres d'un dossier (`CA-3`).
 *
 * Pure, et fonction du seul identifiant : c'est ce qui la rend éprouvable
 * sans base et ce qui garantit l'unicité du matricule et de l'adresse, que
 * deux dossiers anonymisés auraient sinon partagée.
 */
export function anonymiserDossier(id: string): RemplacementDossier {
  const suffixe = suffixeAnonyme(id);

  return {
    employeeNumber: `${PREFIXE_ANONYME}-${suffixe}`,
    firstName: 'Dossier',
    lastName: `anonymisé ${suffixe}`,
    workEmail: `${PREFIXE_ANONYME.toLowerCase()}-${suffixe.toLowerCase()}@${DOMAINE_ANONYME}`,
    phone: null,
    personalPhone: null,
    personalEmail: null,
    address: null,
    postalCode: null,
    city: null,
    country: null,
    emergencyContactName: null,
    emergencyContactRelation: null,
    emergencyContactPhone: null,
    gender: null,
    birthDate: null,
    // Peut porter l'adresse d'un tiers.
    pendingManagerRef: null,
    // Un champ personnalisé peut tout porter (`HRP-035`) : on ne trie pas,
    // on vide. Trier aurait demandé de décider, champ par champ et entreprise
    // par entreprise, ce qui est identifiant — personne ne peut le savoir.
    customFields: {},
  };
}

/** Adresse neutre du **compte** rattaché, s'il en existe un. */
export function anonymiserCompte(employeId: string): { email: string } {
  return { email: anonymiserDossier(employeId).workEmail };
}

// ---------------------------------------------------------------------------
// Le contrat de l'endpoint
// ---------------------------------------------------------------------------

export const anonymisationSchema = z
  .object({
    /** Le matricule du dossier, recopié (`CA-4`). */
    confirmation: z.string().trim().min(1).max(32),
  })
  .strict();

export type DemandeAnonymisation = z.infer<typeof anonymisationSchema>;

/**
 * Ce que l'écran annonce **avant** de demander la confirmation (`CA-4`).
 *
 * Rendu par le serveur et non recomposé à l'écran (`HRP-069`, `HRP-089`) :
 * l'inventaire de ce qui va être remplacé et de ce qui reste est précisément
 * ce qu'on relit pour décider, et une liste écrite dans le composant aurait
 * cessé de correspondre au premier champ ajouté.
 */
export interface ApercuAnonymisation {
  employeId: string;
  /** Le matricule à recopier. Dernier instant où il existe. */
  matricule: string;
  /** Vide quand le geste est ouvert ; sinon, pourquoi il ne l'est pas. */
  refus: RefusAnonymisation | null;
  /** Les colonnes qui seront remplacées, pour que « quoi ? » ait une réponse. */
  champsRemplaces: readonly ChampAnonymise[];
  /** Ce qui subsiste, et qui est l'objet même de `CA-3`. */
  conserve: ApercuConserve;
  /** Toujours vrai : c'est une annonce, pas une option (`CA-4`). */
  irreversible: true;
}

/** Ce qui survit à l'anonymisation, compté. */
export interface ApercuConserve {
  demandesConge: number;
  evaluations: number;
  entreesHistorique: number;
  entreesAudit: number;
}
