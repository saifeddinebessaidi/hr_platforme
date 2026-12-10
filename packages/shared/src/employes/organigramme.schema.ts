/**
 * Organigramme — vue tableau (HRP-049, écran `EMP-ORG-001`).
 *
 * `RG-ORG-01` est explicite : l'organigramme est **dérivé** des liens manager
 * et département. Aucune table, aucune saisie séparée — ce qui veut dire
 * qu'il ne peut pas se périmer, et qu'il n'y a rien à resynchroniser le jour
 * d'une réorganisation.
 *
 * `RG-ORG-02` ajoute que les deux vues — tableau et arbre (`HRP-050`) — lisent
 * la **même source** et appliquent le **même contrôle d'accès**. C'est pour
 * cela que ce fichier décrit des filtres, et non une projection de plus : la
 * projection est celle de l'annuaire (`HRP-041`), augmentée de ce que la
 * structure exige.
 */

import { z } from 'zod';
import { paginationQuerySchema } from '../api/pagination';
import { RECHERCHE_ANNUAIRE_MAX } from './annuaire.schema';
import { employeStatutSchema, type EmployeStatut } from './employe.schema';

// ---------------------------------------------------------------------------
// Tri
// ---------------------------------------------------------------------------

/**
 * Colonnes triables, **liste close**.
 *
 * Close pour la même raison que celles de l'annuaire : la valeur arrive d'un
 * paramètre d'URL, et une colonne de tri interpolée sans contrôle est une
 * injection.
 */
export const TRIS_ORGANIGRAMME = ['nom', 'poste', 'statut'] as const;

export type TriOrganigramme = (typeof TRIS_ORGANIGRAMME)[number];

// ---------------------------------------------------------------------------
// Filtres — CA-1, CA-2, CA-3
// ---------------------------------------------------------------------------

const identifiantSchema = z.uuid();

/**
 * Filtres de la vue tableau.
 *
 * Tous **combinables et conjonctifs** (`CA-2`) : « département Produit **et**
 * manager Trabelsi ». Chacun est indépendant des autres, donc retirable seul —
 * un filtre qui en emporterait un autre rendrait la liste imprévisible.
 *
 * `statut` est ici, là où l'annuaire n'en a pas : les deux écrans ne
 * répondent pas à la même question. L'annuaire sert à joindre quelqu'un, et
 * « qui est en préavis » n'y a pas sa place ; l'organigramme sert à lire
 * l'organisation, où l'état d'un poste **est** l'information. La différence
 * est assumée et vient de la spécification de chacun.
 */
export const organigrammeQuerySchema = paginationQuerySchema.extend({
  recherche: z.string().trim().max(RECHERCHE_ANNUAIRE_MAX).optional(),
  departementId: identifiantSchema.optional(),
  siteId: identifiantSchema.optional(),
  managerId: identifiantSchema.optional(),
  /** Intitulé de poste, en sous-chaîne : les postes sont du texte libre. */
  poste: z.string().trim().max(RECHERCHE_ANNUAIRE_MAX).optional(),
  /**
   * Statut recherché. **Absent, les partis sont masqués** (`CA-3`) : un
   * organigramme qui montrerait les sortants ferait assigner des tâches à qui
   * n'est plus là. Les retrouver reste possible, sur demande explicite.
   */
  statut: employeStatutSchema.optional(),
  tri: z.enum(TRIS_ORGANIGRAMME).default('nom'),
  sens: z.enum(['asc', 'desc']).default('asc'),
});

export type OrganigrammeQuery = z.infer<typeof organigrammeQuerySchema>;

// ---------------------------------------------------------------------------
// Contrat de sortie — CA-6
// ---------------------------------------------------------------------------

/**
 * Une ligne d'organigramme.
 *
 * La projection de l'annuaire, **plus ce que la structure exige** : le statut
 * et le manager nommé. Ni coordonnées personnelles, ni salaire, ni matricule
 * (`CA-6`) — la vue sert à lire l'organisation, pas à ouvrir un dossier.
 *
 * Le manager est **nommé** et non seulement désigné par son identifiant : un
 * tableau qui afficherait des UUID obligerait à une seconde requête pour être
 * lisible, et l'écran la ferait ligne par ligne.
 */
export interface FicheOrganigramme {
  id: string;
  prenom: string;
  nom: string;
  poste: string;
  emailPro: string;
  departementId: string;
  siteId: string;
  statut: EmployeStatut;
  managerId: string | null;
  /** `null` quand le dossier n'a pas de manager — un cas normal. */
  managerNom: string | null;
}
