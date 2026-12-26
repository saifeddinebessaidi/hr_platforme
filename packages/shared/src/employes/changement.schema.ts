import { z } from 'zod';

/**
 * Changements de dossier soumis à validation — le principe des « quatre
 * yeux » sur les champs structurants.
 *
 * Qui modifie le poste, le département, le site, le grade ou le manager d'un
 * dossier ne l'applique pas lui-même : la modification devient une
 * **demande**, et une autre personne détenant `employes.changement.approuver`
 * l'applique en l'approuvant. Les autres champs — coordonnées, rythme,
 * champs personnalisés — continuent de s'enregistrer directement : une
 * coquille dans un numéro de téléphone n'appelle pas un second regard.
 *
 * **Les champs structurants sont ceux de l'historique professionnel**
 * (`HRP-043`) et de l'effet différé : une seule liste, parce que « ce qui
 * fait carrière » et « ce qui se valide à deux » sont la même question — une
 * seconde liste aurait fini par ne pas contenir les mêmes champs.
 *
 * **Nul n'approuve sa propre demande** : posé ici en fonction pure, au
 * service en 403, et en base par un `CHECK` — l'écran n'est pas le seul
 * chemin d'écriture (`HRP-035`, `HRP-063`, `HRP-106`).
 */

export const CHAMPS_SOUS_VALIDATION = [
  'poste',
  'departementId',
  'equipeId',
  'roleId',
  'siteId',
  'gradeId',
  'managerId',
] as const;

export type ChampSousValidation = (typeof CHAMPS_SOUS_VALIDATION)[number];

/** Les valeurs structurantes d'un dossier, telles qu'une demande les porte. */
export interface ValeursStructurelles {
  poste?: string;
  departementId?: string;
  equipeId?: string | null;
  roleId?: string | null;
  siteId?: string;
  gradeId?: string | null;
  managerId?: string | null;
}

/** L'état structurant **complet** d'un dossier, pour comparer. */
export interface EtatStructurel {
  poste: string;
  departementId: string;
  equipeId: string | null;
  roleId: string | null;
  siteId: string;
  gradeId: string | null;
  managerId: string | null;
}

const SOUS_VALIDATION = new Set<string>(CHAMPS_SOUS_VALIDATION);

/**
 * Sépare une saisie de fiche en deux : ce qui attend une validation, et ce
 * qui s'enregistre tout de suite.
 *
 * Une clé absente reste absente des deux côtés — `undefined` ne change rien,
 * `null` efface (`HRP-039`).
 */
export function separerSaisie<T extends Record<string, unknown>>(
  saisie: T,
): { structurels: ValeursStructurelles; autres: Omit<T, ChampSousValidation> } {
  const structurels: Record<string, unknown> = {};
  const autres: Record<string, unknown> = {};
  for (const [cle, valeur] of Object.entries(saisie)) {
    if (valeur === undefined) continue;
    if (SOUS_VALIDATION.has(cle)) structurels[cle] = valeur;
    else autres[cle] = valeur;
  }
  return {
    structurels: structurels as ValeursStructurelles,
    autres: autres as Omit<T, ChampSousValidation>,
  };
}

/**
 * Ne garde que ce qui **change réellement**.
 *
 * Le formulaire renvoie le dossier entier : sans cette comparaison, chaque
 * enregistrement d'une adresse aurait ouvert une demande « poste : Comptable
 * → Comptable » que quelqu'un aurait dû approuver pour rien.
 */
export function differenceStructurelle(
  actuel: EtatStructurel,
  demande: ValeursStructurelles,
): ValeursStructurelles {
  const difference: Record<string, unknown> = {};
  for (const champ of CHAMPS_SOUS_VALIDATION) {
    if (!(champ in demande)) continue;
    const valeur = demande[champ] ?? null;
    if (valeur !== (actuel[champ] ?? null)) difference[champ] = valeur;
  }
  return difference as ValeursStructurelles;
}

/** Les valeurs actuelles des seuls champs qu'une demande modifie. */
export function avantDe(
  actuel: EtatStructurel,
  demande: ValeursStructurelles,
): ValeursStructurelles {
  const avant: Record<string, unknown> = {};
  for (const champ of CHAMPS_SOUS_VALIDATION) {
    if (champ in demande) avant[champ] = actuel[champ] ?? null;
  }
  return avant as ValeursStructurelles;
}

export const STATUTS_CHANGEMENT = ['EN_ATTENTE', 'APPROUVEE', 'REJETEE', 'ANNULEE'] as const;
export type StatutChangement = (typeof STATUTS_CHANGEMENT)[number];

/**
 * Qui peut trancher une demande (fonction pure).
 *
 * Deux refus et non un booléen : « c'est votre propre demande » et « elle
 * n'attend plus rien » n'appellent pas la même correction (`HRP-061`).
 */
export type VerdictDecisionChangement = 'AUTORISE' | 'PROPRE_DEMANDE' | 'DEJA_TRAITEE';

export function verdictDecisionChangement(
  statut: StatutChangement,
  demandeurId: string,
  acteurId: string,
): VerdictDecisionChangement {
  if (statut !== 'EN_ATTENTE') return 'DEJA_TRAITEE';
  if (demandeurId === acteurId) return 'PROPRE_DEMANDE';
  return 'AUTORISE';
}

export const REFUS_CHANGEMENT = {
  PROPRE_DEMANDE: 'changement-propre-demande',
  DEJA_TRAITEE: 'changement-deja-traitee',
  DEJA_EN_ATTENTE: 'changement-deja-en-attente',
  ANNULATION_RESERVEE: 'changement-annulation-reservee-demandeur',
} as const;

/** Un rejet se justifie : dix caractères, comme un refus de congé (`HRP-062`). */
export const MOTIF_REJET_CHANGEMENT_MIN = 10;
export const MOTIF_REJET_CHANGEMENT_MAX = 500;

export const rejeterChangementSchema = z
  .object({
    motif: z.string().trim().min(MOTIF_REJET_CHANGEMENT_MIN).max(MOTIF_REJET_CHANGEMENT_MAX),
  })
  .strict();

export type RejeterChangementInput = z.infer<typeof rejeterChangementSchema>;

export const changementsQuerySchema = z
  .object({ statut: z.enum(STATUTS_CHANGEMENT).optional() })
  .strict();

export type ChangementsQuery = z.infer<typeof changementsQuerySchema>;

export const idChangementSchema = z.uuid();

/** Une ligne du diff, libellés résolus au serveur. */
export interface LigneChangement {
  champ: ChampSousValidation;
  avant: string | null;
  apres: string | null;
}

export interface ChangementDossier {
  id: string;
  employe: { id: string; prenom: string; nom: string; matricule: string };
  statut: StatutChangement;
  lignes: LigneChangement[];
  /** Jour d'effet demandé, ou `null` : à l'approbation. */
  dateEffet: string | null;
  motifDemande: string | null;
  demandeur: { id: string; nom: string | null };
  decideur: { id: string; nom: string | null } | null;
  decideLe: string | null;
  motifRejet: string | null;
  creeLe: string;
  /**
   * Ce que **l'appelant** peut en faire, décidé au serveur avec sa raison
   * (`HRP-069`) — l'écran ne rejoue pas la règle.
   */
  actions: {
    decider: boolean;
    annuler: boolean;
    motif: VerdictDecisionChangement | null;
  };
}

/** Ce que rend une modification de fiche : la fiche, et ce qui attend. */
export interface ChangementDemande {
  changement: ChangementDossier | null;
}

export interface ReponseChangementEnAttente {
  changement: ChangementDossier | null;
}
