/**
 * Correspondance interne : la liste classée telle que l'écran la reçoit
 * (`HRP-111`, `POS-MAT-001`, `EXI-POS-04`, `RG-POS-02`).
 *
 * **Le score ne voyage jamais seul**, et c'est une forme (`HRP-110`) : une
 * ligne porte ses compétences présentes, ses manquantes, ses écarts de
 * niveau et ses quatre contributions. Il n'existe aucune projection courte
 * qui rendrait le seul chiffre — celle-là aurait fini par être la seule
 * affichée, et `RG-POS-02` serait devenue une consigne de relecture.
 *
 * **Les compétences sont citées par leur libellé**, pas seulement par leur
 * identifiant : « il lui manque *Kubernetes* » est l'information actionnable
 * (`HRP-126`), et faire résoudre trois cents identifiants par le navigateur
 * aurait demandé un second appel pour une donnée que la requête a déjà sous
 * la main (`HRP-105`, même arbitrage).
 */

import { z } from 'zod';
import { idStructureSchema } from '../organisation/structure.schema';
import type { ContributionCorrespondance, PonderationsCorrespondance } from './score';

/**
 * Le périmètre d'affichage (`CA-7`).
 *
 * **Il restreint la liste, jamais les scores** — et ce n'est pas une
 * promesse : un score se calcule sur un dossier et un poste, sans regarder
 * les autres dossiers (`HRP-110`), si bien qu'aucune valeur de ce filtre ne
 * peut en changer un. `.strict()` : aucun autre sélecteur de population,
 * et surtout **aucun seuil** — `CA-4` interdit l'exclusion automatique, et un
 * paramètre qu'on n'écrit pas ne s'active pas par erreur.
 */
export const correspondanceQuerySchema = z
  .object({
    departementId: idStructureSchema.optional(),
    siteId: idStructureSchema.optional(),
  })
  .strict();

export type CorrespondanceQuery = z.infer<typeof correspondanceQuerySchema>;

/** Une compétence citée : l'identifiant **et** le libellé. */
export interface CompetenceCitee {
  competenceId: string;
  libelle: string;
}

/** Un écart de niveau, nommé et lisible (`CA-2`, `CA-5`). */
export interface EcartNiveauCite extends CompetenceCitee {
  niveauRequis: number;
  niveauDetenu: number;
}

/** Une ligne de la correspondance (`CA-1`, `CA-2`). */
export interface LigneCorrespondance {
  employeId: string;
  nom: string;
  /** Son poste actuel — `CA-1` le demande pour situer la personne. */
  posteActuel: string | null;
  departement: { id: string; libelle: string } | null;
  siteId: string | null;
  scoreCentiemes: number;
  /** La base de calcul, qui voyage avec le chiffre (`HRP-084`, `HRP-110`). */
  baseCentiemes: number;
  redistribue: boolean;
  contributions: readonly ContributionCorrespondance[];
  competencesPresentes: readonly CompetenceCitee[];
  competencesManquantes: readonly CompetenceCitee[];
  ecartsNiveau: readonly EcartNiveauCite[];
}

/**
 * La correspondance d'un poste.
 *
 * Les **pondérations voyagent avec la liste** : chaque contribution porte
 * déjà la sienne, mais les rendre une fois en tête permet à l'écran de dire
 * « ce classement pèse les compétences requises pour moitié » sans ouvrir une
 * ligne — c'est ce qui rend le classement explicable avant d'être détaillé
 * (`HRP-110`, `CA-3`).
 */
export interface CorrespondancePoste {
  demandeId: string;
  intitule: string;
  ponderations: PonderationsCorrespondance;
  ponderationsParDefaut: boolean;
  /** Les exigences du poste, citées — l'écran les montre en tête de liste. */
  exigences: readonly (CompetenceCitee & {
    exigence: 'REQUISE' | 'SOUHAITEE';
    niveauMin: number;
  })[];
  /**
   * Tous les dossiers retenus, du meilleur score au moins bon.
   *
   * **Aucune exclusion** (`CA-4`) : un dossier sans aucune compétence requise
   * y figure avec un score faible et ses manquantes nommées, qui sont
   * l'information la plus actionnable.
   */
  lignes: readonly LigneCorrespondance[];
  /** Effectif regardé, filtre d'affichage **compris** — ce que la liste dit. */
  effectifConsidere: number;
}
