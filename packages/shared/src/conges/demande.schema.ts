/**
 * Demande de congé (HRP-060, écran `LEA-REQ-001`).
 *
 * Le ticket est un écran, mais sa valeur tient dans l'**aperçu** : l'employé
 * doit savoir, avant d'envoyer, combien de jours lui seront décomptés et ce
 * qu'il lui restera. Trois décisions en découlent.
 *
 *  • **L'aperçu est un endpoint, pas un calcul du navigateur.** Le décompte a
 *    un seul auteur (`HRP-059`) et le solde un seul (`HRP-058`) ; le refaire
 *    à l'écran ferait une deuxième vérité, et c'est elle que l'employé
 *    verrait au moment de décider. L'aperçu rend donc exactement ce que
 *    l'envoi fera.
 *  • **L'aperçu n'engage rien.** Il ne réserve pas, n'écrit pas, et le solde
 *    peut avoir bougé entre l'aperçu et l'envoi : c'est pourquoi l'envoi
 *    revérifie sous verrou (`HRP-058`) plutôt que de faire confiance au
 *    chiffre affiché. Un aperçu qui réserverait transformerait une hésitation
 *    en consommation.
 *  • **La période est celle de `HRP-059`.** Mêmes bornes, mêmes
 *    demi-journées, mêmes refus — l'écran de demande n'a pas sa propre idée
 *    de ce qu'est une période.
 *
 * Hors de ce fichier : les quatre contrôles de `HRP-061` (chevauchement,
 * préavis, période passée, justificatif exigé), la validation (`HRP-062`) et
 * l'annulation (`HRP-064`).
 */

import { z } from 'zod';
import { motifSchema } from '../console/abonnement.schema';
import { idStructureSchema } from '../organisation/structure.schema';
import type { RefusControle } from './controles';
import { periodeAbsenceSchema, type Decompte } from './decompte';
import { PLAFOND_JOURNALIER_MAX_MINUTES, type NatureConge } from './politique.schema';
import type { SourceValideur } from './valideur';

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/**
 * Cycle de vie d'une demande. Miroir de l'énumération PostgreSQL.
 *
 * `BROUILLON` est **dans l'énumération et pas dans ce ticket** : l'écran
 * `LEA-REQ-001` le prévoit, aucun critère d'acceptation ne le demande, et un
 * brouillon qu'aucun écran ne sait reprendre serait une donnée morte. La
 * valeur existe pour que l'ajouter plus tard ne soit pas une migration de
 * l'énumération.
 */
export const STATUTS_DEMANDE = [
  'BROUILLON',
  'EN_ATTENTE',
  'VALIDEE',
  'REFUSEE',
  'ANNULEE',
] as const;

export type StatutDemande = (typeof STATUTS_DEMANDE)[number];

export const statutDemandeSchema = z.enum(STATUTS_DEMANDE);

/** Statuts qui retiennent du solde : ils seuls comptent dans `RG-CON-01`. */
export const STATUTS_DEMANDE_ACTIFS: readonly StatutDemande[] = ['EN_ATTENTE', 'VALIDEE'];

export const MOTIF_DEMANDE_MAX = 500;
export const TITRE_DEMANDE_MAX = 120;

/** Codes de refus, portés par `details[].rule`. */
export const REFUS_DEMANDE = {
  /** Le type de congé est archivé : on ne demande pas un congé supprimé. */
  TYPE_INACTIF: 'demande-type-inactif',
  /** Le compte en session n'a pas de dossier employé. */
  SANS_DOSSIER: 'demande-sans-dossier',
  /** Le justificatif désigné n'existe pas, ou n'est pas un justificatif. */
  JUSTIFICATIF_INTROUVABLE: 'demande-justificatif-introuvable',
  /** Le type exige une pièce justificative et aucune n'a été jointe. */
  JUSTIFICATIF_REQUIS: 'demande-justificatif-requis',
} as const;

// ---------------------------------------------------------------------------
// Entrée
// ---------------------------------------------------------------------------

const FORME_DEMANDE = {
  typeCongeId: idStructureSchema,
  /** Titre court. Exigé par une autorisation d'absence. */
  titre: z.string().trim().min(1).max(TITRE_DEMANDE_MAX).nullish(),
  /** Autorisation : début, en minutes depuis minuit. */
  heureDebutMinutes: z.int().min(0).max(1439).nullish(),
  /** Autorisation : durée, multiple du créneau du type. */
  dureeMinutes: z.int().min(1).max(PLAFOND_JOURNALIER_MAX_MINUTES).nullish(),
  /** Motif libre, **facultatif**. Une absence n'a pas à se justifier. */
  motif: z.string().trim().max(MOTIF_DEMANDE_MAX).nullish(),
  /**
   * Motif de dérogation au préavis (`HRP-061`, `CA-3`).
   *
   * Dix caractères au moins, comme tout motif qui lève une règle sur cette
   * plateforme (`HRP-021`) : « urgent » n'est pas une justification. Présent
   * dès l'aperçu, pour que l'écran puisse montrer que la dérogation passe
   * **avant** d'envoyer.
   */
  motifDerogation: motifSchema.max(MOTIF_DEMANDE_MAX).nullish(),
};

/**
 * Aperçu : la même période, sans justificatif.
 *
 * Un endpoint à part et non un drapeau `simulation`, comme l'analyse d'import
 * (`HRP-047`) et la simulation de règle (`HRP-057`) : un booléen qu'on
 * inverse un jour transforme un aperçu en écriture.
 */
export const simulerDemandeSchema = periodeAbsenceSchema.safeExtend(FORME_DEMANDE);

export type SimulerDemandeInput = z.infer<typeof simulerDemandeSchema>;

/**
 * Envoi.
 *
 * L'employé **n'est pas dans le corps** (`RG-SEC-02`) : il se déduit de la
 * session. L'accepter en paramètre offrirait, à qui sait écrire une requête,
 * de poser des congés au nom d'un collègue — et l'écran n'étant pas le seul
 * chemin, le refuser au formulaire n'aurait rien protégé.
 */
export const creerDemandeSchema = simulerDemandeSchema.safeExtend({
  /** Pièce déposée au préalable (`HRP-044`), dans le domaine justificatif. */
  justificatifId: idStructureSchema.nullish(),
});

export type CreerDemandeInput = z.infer<typeof creerDemandeSchema>;

/** Dépôt d'une pièce justificative, avant l'envoi de la demande. */
export const deposerJustificatifSchema = z.object({
  nomFichier: z.string().trim().min(1).max(255),
  contenuBase64: z.string().min(1),
});

export type DeposerJustificatifInput = z.infer<typeof deposerJustificatifSchema>;

// ---------------------------------------------------------------------------
// Sortie
// ---------------------------------------------------------------------------

/**
 * Une absence de collègue, telle que `RG-CON-05` permet de la montrer.
 *
 * **Une seule définition pour tout le produit** — l'aperçu d'une demande
 * (`HRP-060`), le contexte d'une décision (`HRP-062`) et le calendrier de
 * Mon espace (`HRP-072`) montrent la même chose, et deux formes auraient fini
 * par ne pas porter les mêmes champs : celle qui en porterait un de trop
 * serait la fuite.
 */
export interface AbsenceCollegue {
  /**
   * Dossier absent. L'identifiant et rien de plus : il sert à regrouper les
   * jours d'une grille, et il n'apprend rien que l'annuaire ne dise déjà.
   */
  employeId: string;
  /** Nom affichable. Le **type et le motif n'y sont jamais** (`RG-CON-05`). */
  nom: string;
  debut: string;
  fin: string;
}

/**
 * Ce que l'aperçu rend (`CA-1`, `CA-3`, `CA-6`).
 *
 * `suffisant` est calculé au serveur et non déduit à l'écran d'une
 * comparaison de deux nombres : c'est la même question que l'envoi posera, et
 * deux formulations de la même question finissent par différer sur l'égalité.
 */
export interface ApercuDemande {
  decompte: Decompte;
  /** Durée d'une autorisation. `null` pour une absence en jours. */
  dureeMinutes: number | null;
  /** Solde disponible **avant** la demande, en demi-journées. */
  soldeAvantDemiJournees: number;
  /** Ce qu'il resterait si la demande était acceptée. Peut être négatif. */
  soldeApresDemiJournees: number;
  /** Le type retranche-t-il un solde ? Faux pour un congé sans solde. */
  decompteDuSolde: boolean;
  /** Le solde permet-il la demande ? Toujours vrai sans décompte de solde. */
  suffisant: boolean;
  /** Le type exige-t-il une pièce justificative (`CA-2`) ? */
  justificatifRequis: boolean;
  /** Absences validées de l'équipe sur la période (`CA-6`). */
  absencesEquipe: readonly AbsenceCollegue[];
  /**
   * Ce que le serveur refuserait (`HRP-061`).
   *
   * **Tous** les refus, et non le premier : l'aperçu sert à corriger en une
   * fois, là où l'envoi s'arrête au premier. Les deux listes viennent de la
   * même fonction (`controler`), si bien qu'un refus montré est un refus
   * opposé — et réciproquement.
   */
  refus: readonly RefusControle[];
}

export interface DemandeFiche {
  id: string;
  employeId: string;
  typeCongeId: string;
  typeCode: string;
  typeLibelle: string;
  typeCouleur: string;
  typeNature: NatureConge;
  titre: string | null;
  heureDebutMinutes: number | null;
  /** Durée d'une autorisation ; `demiJournees` vaut alors zéro. */
  dureeMinutes: number | null;
  debut: string;
  fin: string;
  debutDemiJournee: 'MATIN' | 'APRES_MIDI';
  finDemiJournee: 'MATIN' | 'APRES_MIDI';
  /** Décompte **figé à la soumission**, en demi-journées. */
  demiJournees: number;
  statut: StatutDemande;
  motif: string | null;
  justificatifId: string | null;
  /** `null` quand la demande revient aux RH : c'est une population. */
  valideurId: string | null;
  /** D'où vient le valideur (`HRP-063`), figé à la soumission. */
  valideurSource: SourceValideur;
  soumiseLe: string;
  /** Instant de la décision, ou `null` tant que la demande est en attente. */
  decideLe: string | null;
  /** Motif de la dérogation au préavis, s'il en a été invoqué une. */
  motifDerogation: string | null;
  /**
   * Circuit suivi, **figé à la soumission** (`HRP-067`, `CA-5`).
   *
   * `null` : aucun circuit configuré, et la cascade de `HRP-063` s'applique.
   * L'absence de configuration n'est pas une absence de circuit, c'est le
   * circuit par défaut.
   */
  workflowId: string | null;
  /** Position de l'étape en cours. Nulle en même temps que `workflowId`. */
  etapeCircuit: number | null;
}
