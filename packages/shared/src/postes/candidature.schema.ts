import { z } from 'zod';
import type { TypeContrat } from './demande';
import type {
  ExigencePoste,
  MaCorrespondance,
  RefusCandidature,
  StatutCandidatureInterne,
} from './candidature';
import type { PolitiqueMobiliteInterne, VerdictEligibilite } from './mobilite';

/**
 * Contrat d'API de la mobilité interne vue par l'employé (HRP-112,
 * `POS-INT-001`).
 *
 * **Aucun champ de budget n'existe dans ce fichier**, et ce n'est pas un
 * oubli : la fourchette salariale est fermée par une permission qu'aucun
 * salarié ne détient (`HRP-106`, `CA-7`), et un champ facultatif qu'on aurait
 * pris soin de ne pas remplir aurait fini rempli (`HRP-072`, `HRP-090`). La
 * même règle vaut pour les autres candidats : rien ici ne dit combien ils
 * sont ni qui ils sont — « postuler » n'est pas « se comparer ».
 */

/** `CA-1` — postuler, en joignant une motivation. */
export const candidatureInterneSchema = z
  .object({
    /**
     * **Obligatoire et substantielle.** Vingt caractères, comme le motif
     * d'une réouverture d'évaluation (`HRP-087`) : en deçà, ce n'est pas une
     * motivation, c'est un clic — et c'est la seule pièce que le manager
     * recruteur lira avant de décider d'un entretien.
     */
    motivation: z.string().trim().min(20).max(4000),
  })
  .strict();

export type CandidatureInterneInput = z.infer<typeof candidatureInterneSchema>;

/** Ma candidature, telle que je la suis (`CA-6`). */
export interface MaCandidature {
  id: string;
  demandeId: string;
  intitule: string;
  statut: StatutCandidatureInterne;
  soumiseLe: string;
  motivation: string;
  /**
   * Le score **figé à la candidature** (`spécification technique`).
   *
   * Et sa **base**, qui voyage avec lui (`HRP-084`, `HRP-094`, `HRP-110`) :
   * comparer deux scores de bases différentes sans le dire reviendrait à
   * comparer deux postes en les présentant comme un seul. `null` quand le
   * poste n'exigeait aucune compétence — rien d'exigé n'est pas zéro
   * (`HRP-083`, `HRP-107`).
   */
  scoreCentiemes: number | null;
  scoreBaseCentiemes: number | null;
  /** `CA-4` — le jour où le manager en est informé, annoncé et figé. */
  managerInformeLe: string;
  /** Est-ce déjà fait ? L'employé n'a pas à compter les jours lui-même. */
  managerInforme: boolean;
}

/** Un poste ouvert en interne, tel que l'employé le voit (`CA-1`, `CA-2`). */
export interface PosteOuvertInterne {
  demandeId: string;
  intitule: string;
  departement: { id: string; libelle: string } | null;
  typeContrat: TypeContrat;
  missions: string | null;
  experienceMinAnnees: number | null;
  dateSouhaitee: string | null;
  /** Ouvert le, et jusqu'à quand les candidatures internes sont reçues. */
  ouvertLe: string | null;
  fenetreClotureLe: string | null;
  fenetreClose: boolean;
  exigences: readonly ExigencePoste[];
  /** `CA-2` — `null` quand le poste n'exige aucune compétence. */
  correspondance: MaCorrespondance | null;
  /** `CA-3` de `HRP-113` — pas éligible, pourquoi, et depuis quand il le sera. */
  eligibilite: VerdictEligibilite;
  maCandidature: MaCandidature | null;
  /**
   * Pourquoi le bouton est fermé, ou `null`.
   *
   * **Il vient du serveur** (`HRP-069`, `HRP-107`) : une règle rejouée à
   * l'écran serait la première lue et la seconde à décider, et un bouton
   * grisé muet se lit comme une panne.
   */
  refus: RefusCandidature | null;
}

/** L'écran `POS-INT-001` en un appel (`HRP-069`, même arbitrage). */
export interface PostesOuvertsInternes {
  postes: readonly PosteOuvertInterne[];
  /**
   * La politique en vigueur, **rendue avec les postes** : c'est elle qui
   * porte le délai d'information du manager, que `CA-4` exige d'annoncer
   * **avant** de postuler, et les critères d'éligibilité que l'écran
   * explique. La donner à côté aurait permis d'afficher le bouton sans le
   * préavis (`HRP-092`, même raison pour les relances du jour).
   */
  politique: PolitiqueMobiliteInterne;
  /** `HRP-113` ne l'a pas encore livrée : dit-on un choix ou un défaut ? */
  politiqueParDefaut: boolean;
  /** Le jour que le serveur a lu — l'horloge d'un poste ne décide de rien. */
  aujourdhui: string;
}

/** `CA-6` — mes candidatures, toutes campagnes de recrutement confondues. */
export interface MesCandidatures {
  candidatures: readonly MaCandidature[];
}
