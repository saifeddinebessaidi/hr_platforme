import { z } from 'zod';

/**
 * Registre des demandes des personnes (`HRP-099`, `CA-6`, `CFG-PRV-001`).
 *
 * Cinq décisions portent ce fichier.
 *
 * **Le registre est une table, pas une vue du journal d'audit.** Les deux se
 * ressemblent et répondent à deux questions (`HRP-043`, même partage) : le
 * journal dit « qui a fait quoi », le registre dit « quelqu'un a demandé
 * quelque chose, l'a-t-on traité, et quand ». Une demande reçue et **jamais**
 * traitée est précisément ce qu'un contrôle vient chercher — et elle
 * n'existerait dans aucun journal, puisqu'aucun geste ne l'aurait produite.
 *
 * **Le demandeur est une personne et non un compte.** Une demande d'accès
 * arrive souvent d'un ancien salarié dont le compte est coupé, parfois par
 * courrier ; exiger un compte aurait fermé le registre aux cas pour lesquels
 * il existe. Le dossier employé, lui, est obligatoire : c'est lui qui donne
 * le périmètre de l'export (`CA-8`).
 *
 * **Le délai de réponse se dérive, il ne se stocke pas** (`HRP-038`,
 * `HRP-055`, `HRP-091`, même arbitrage) : deux dates suffisent, et un
 * compteur stocké se périmerait dès la première reprise.
 *
 * **Les statuts sont une liste et jamais une négation** (`HRP-080`) : « tout
 * ce qui n'est pas traité est en cours » aurait rangé d'office tout statut
 * ajouté demain parmi les dossiers en souffrance.
 *
 * **Le traitement se raconte, il ne se coche pas.** `CA-6` demande « son
 * traitement » : un drapeau n'aurait pas su dire ce qu'on a répondu à une
 * demande de suppression refusée pour obligation légale de conservation.
 */

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/**
 * Les droits que la documentation reconnaît aux personnes : accès,
 * rectification, suppression, limitation.
 *
 * Quatre types et non un champ libre : le registre se compte par type —
 * « combien de demandes d'accès ce trimestre » est la question d'un rapport
 * de conformité —, et un texte libre ne se compte pas.
 */
export const TYPES_DEMANDE_ACCES = ['ACCES', 'RECTIFICATION', 'SUPPRESSION', 'LIMITATION'] as const;

export type TypeDemandeAcces = (typeof TYPES_DEMANDE_ACCES)[number];

export const typeDemandeAccesSchema = z.enum(TYPES_DEMANDE_ACCES);

/**
 * Statuts d'une demande, du plus ouvert au plus fermé.
 *
 * `REFUSEE` existe parce qu'un refus est une réponse : une demande de
 * suppression peut buter sur une obligation de conservation, et la trace de
 * ce refus motivé est exactement ce qu'on produit en cas de contrôle. La
 * confondre avec « traitée » aurait fait croire que la donnée a été effacée.
 */
export const STATUTS_DEMANDE_ACCES = ['RECUE', 'EN_COURS', 'TRAITEE', 'REFUSEE'] as const;

export type StatutDemandeAcces = (typeof STATUTS_DEMANDE_ACCES)[number];

export const statutDemandeAccesSchema = z.enum(STATUTS_DEMANDE_ACCES);

/**
 * Statuts **clos** : ceux qui posent une date de réponse.
 *
 * Liste déclarée, dont `STATUTS_OUVERTS` est **dérivée** et jamais écrite à
 * côté (`HRP-088`, même technique) — deux listes auraient fini par ne pas
 * partager la même frontière.
 */
export const STATUTS_DEMANDE_CLOS: readonly StatutDemandeAcces[] = ['TRAITEE', 'REFUSEE'];

export const STATUTS_DEMANDE_OUVERTS: readonly StatutDemandeAcces[] = STATUTS_DEMANDE_ACCES.filter(
  (statut) => !STATUTS_DEMANDE_CLOS.includes(statut),
);

export function demandeClose(statut: StatutDemandeAcces): boolean {
  return STATUTS_DEMANDE_CLOS.includes(statut);
}

/**
 * Délai de réponse visé, en jours civils.
 *
 * Une **constante** et non un réglage par entreprise (`HRP-046`, `HRP-066`,
 * même arbitrage) : aucun critère n'en demande le réglage, et une table sans
 * écran est une promesse vide. Un mois est le délai que retiennent les textes
 * dont la documentation s'inspire ; il est **indicatif**, comme les durées de
 * rétention, et le ticket ne prétend pas trancher pour un pays donné.
 */
export const DELAI_REPONSE_JOURS = 30;

// ---------------------------------------------------------------------------
// Le contrat
// ---------------------------------------------------------------------------

/** Une demande telle que le registre la montre (`CA-6`). */
export interface DemandeAcces {
  id: string;
  employeId: string;
  /** Nom du dossier concerné — absent quand il a été anonymisé depuis. */
  employeNom: string | null;
  type: TypeDemandeAcces;
  statut: StatutDemandeAcces;
  /** Qui a demandé : un nom, pas un compte — la personne peut n'en avoir plus. */
  demandeur: string;
  recueLe: string;
  repondueLe: string | null;
  /** Ce qu'on a fait, en toutes lettres. Vide tant que rien n'a été fait. */
  traitement: string | null;
  /** Jours civils écoulés, ou mis pour répondre. **Dérivé** (`CA-6`). */
  delaiJours: number;
  /** Au-delà du délai visé et toujours ouverte. Dérivé, dit par un mot. */
  enRetard: boolean;
}

export const creationDemandeSchema = z
  .object({
    employeId: z.uuid(),
    type: typeDemandeAccesSchema,
    demandeur: z.string().trim().min(2).max(120),
    /**
     * Date de réception, **fournie** : une demande arrive par courrier et se
     * saisit le lendemain ; l'horodater à la saisie aurait fait courir le
     * délai depuis le mauvais jour, et c'est ce délai qu'un contrôle regarde.
     */
    recueLe: z.iso.date(),
  })
  .strict();

export type CreationDemande = z.infer<typeof creationDemandeSchema>;

export const majDemandeSchema = z
  .object({
    statut: statutDemandeAccesSchema,
    /**
     * Exigé par la fonction pure et non par le schéma : l'obligation dépend
     * du statut d'arrivée, que le schéma ne met pas en relation avec le texte
     * (`HRP-064`, même arbitrage).
     */
    traitement: z.string().trim().min(10).max(2000).optional(),
  })
  .strict();

export type MajDemande = z.infer<typeof majDemandeSchema>;

/** Fermer une demande sans dire ce qu'on a répondu ne documente rien. */
export const REFUS_TRAITEMENT_MANQUANT = 'demande-traitement-manquant';

/**
 * Le traitement est-il exigé pour ce statut ? (`CA-6`)
 *
 * Dix caractères au moins, comme un motif de refus de congé (`HRP-062`) : la
 * question n'est pas la longueur mais qu'une phrase ait été écrite plutôt
 * qu'un point.
 */
export function traitementExige(statut: StatutDemandeAcces): boolean {
  return demandeClose(statut);
}

// ---------------------------------------------------------------------------
// Le délai — dérivé
// ---------------------------------------------------------------------------

const MS_PAR_JOUR = 24 * 60 * 60 * 1000;

/**
 * Jours civils entre la réception et la réponse — ou aujourd'hui.
 *
 * **Calculé au serveur** : l'horloge d'un poste mal réglé ne décide de rien
 * (`HRP-046`, `HRP-091`). Les deux bornes sont ramenées à des jours civils,
 * parce qu'une demande reçue le 1er à 23 h et traitée le 2 à 1 h a mis un
 * jour, pas deux heures.
 */
export function delaiEnJours(recueLe: Date, repondueLe: Date | null, maintenant: Date): number {
  const fin = repondueLe ?? maintenant;
  const depart = Date.UTC(recueLe.getUTCFullYear(), recueLe.getUTCMonth(), recueLe.getUTCDate());
  const arrivee = Date.UTC(fin.getUTCFullYear(), fin.getUTCMonth(), fin.getUTCDate());
  return Math.max(0, Math.round((arrivee - depart) / MS_PAR_JOUR));
}

/**
 * En retard : **ouverte** et au-delà du délai visé.
 *
 * Une demande close n'est jamais en retard, même traitée tardivement — le
 * travail est fait, et c'est le `delaiJours` qui porte alors l'information
 * (`HRP-081`, « soumise n'est jamais en retard », même arbitrage).
 */
export function demandeEnRetard(statut: StatutDemandeAcces, delaiJours: number): boolean {
  return !demandeClose(statut) && delaiJours > DELAI_REPONSE_JOURS;
}
