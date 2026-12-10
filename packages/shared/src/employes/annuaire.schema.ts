/**
 * L'annuaire des employés (HRP-041, écran `EMP-DIR-001`).
 *
 * Il répond à une question d'employé, pas de RH : « comment joindre ce
 * collègue ? ». Toute sa conception en découle.
 *
 *  • **Ouvert à tout le monde**, parce qu'un annuaire qu'il faut demander aux
 *    RH n'est pas un annuaire ;
 *  • **projection minimale** — nom, poste, rattachements, adresse
 *    professionnelle. Ni coordonnées personnelles, ni salaire, ni statut
 *    (`CA-2`). Le détail vit sur la fiche (`HRP-040`), derrière ses propres
 *    permissions ;
 *  • **les partis n'y figurent pas** (`CA-4`) : un annuaire qui propose des
 *    personnes sorties fait écrire des courriels à des adresses fermées.
 */

import { z } from 'zod';
import { paginationQuerySchema } from '../api/pagination';

// ---------------------------------------------------------------------------
// Normalisation de la recherche — CA-3
// ---------------------------------------------------------------------------

/** Longueur maximale du terme cherché. Nommée pour l'annuaire : `RECHERCHE_MAX`
 * est déjà pris par la console des entreprises. */
export const RECHERCHE_ANNUAIRE_MAX = 80;

/**
 * Ramène un texte à sa forme comparable : minuscules, sans accents, espaces
 * resserrés (`CA-3`).
 *
 * Fonction **pure et partagée**, appliquée des deux côtés : la base la tient
 * en colonne (`search_text`, posée par déclencheur), l'écran et l'API la
 * posent sur le terme cherché. Une seule définition — « Benoît » cherché
 * depuis un clavier sans accents doit trouver « Benoit », et l'inverse.
 *
 * `NFD` sépare la lettre de son accent, et la plage `̀-ͯ` retire les
 * diacritiques ainsi isolés. C'est exactement ce que fait `unaccent` côté
 * PostgreSQL pour le français.
 */
export function normaliserPourRecherche(texte: string): string {
  return texte.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------
// Tri — CA-1
// ---------------------------------------------------------------------------

/**
 * Colonnes triables, **liste close**.
 *
 * Close et non libre : la valeur arrive d'un paramètre d'URL, et une colonne
 * de tri interpolée sans contrôle est une injection — même derrière un client
 * qui ne propose que trois en-têtes.
 */
export const TRIS_ANNUAIRE = ['nom', 'prenom', 'poste'] as const;

export type TriAnnuaire = (typeof TRIS_ANNUAIRE)[number];

export const SENS_TRI = ['asc', 'desc'] as const;

export type SensTri = (typeof SENS_TRI)[number];

// ---------------------------------------------------------------------------
// Requête
// ---------------------------------------------------------------------------

const identifiantSchema = z.uuid();

/**
 * Filtres de l'annuaire.
 *
 * **Aucun filtre par statut**, et c'est un choix. La description du ticket en
 * mentionne un ; le laisser contredirait `CA-2` — « montre-moi les personnes
 * en préavis » dit qui s'en va, ce qui est précisément le statut détaillé que
 * l'annuaire ne doit pas divulguer. Les partis sont masqués, point.
 */
export const annuaireQuerySchema = paginationQuerySchema.extend({
  /** Terme libre : nom, prénom, poste ou matricule. */
  recherche: z.string().trim().max(RECHERCHE_ANNUAIRE_MAX).optional(),
  departementId: identifiantSchema.optional(),
  siteId: identifiantSchema.optional(),
  managerId: identifiantSchema.optional(),
  tri: z.enum(TRIS_ANNUAIRE).default('nom'),
  sens: z.enum(SENS_TRI).default('asc'),
});

export type AnnuaireQuery = z.infer<typeof annuaireQuerySchema>;

// ---------------------------------------------------------------------------
// Contrat de sortie — CA-2
// ---------------------------------------------------------------------------

/**
 * Une ligne d'annuaire.
 *
 * Écrite comme un **type à part** et non comme un `Pick<EmployeFiche, …>` :
 * un `Pick` suit la fiche, et le jour où celle-ci gagne un champ, la question
 * « doit-il entrer dans l'annuaire ? » ne se poserait pas. Ici, tout ajout est
 * une décision.
 *
 * Le téléphone n'y est pas, bien qu'il soit professionnel : il vit dans le
 * bloc des coordonnées, que `HRP-040` ferme sans
 * `employes.coordonnees.consulter`. L'annuaire ne peut pas être plus ouvert
 * que la fiche sur un même champ — l'adresse professionnelle, elle, est un
 * champ d'identité du dossier, pas une coordonnée.
 */
export interface FicheAnnuaire {
  id: string;
  prenom: string;
  nom: string;
  poste: string;
  emailPro: string;
  departementId: string;
  siteId: string;
  managerId: string | null;
}
