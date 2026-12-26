/**
 * Administration des comptes et de leurs rôles (HRP-024, écran `PLT-USR-001`).
 *
 * Source unique : ce qui valide côté API type l'écran, et les deux garde-fous
 * sont des **fonctions pures** — une entreprise qui se verrouille elle-même
 * est une panne dont on ne sort pas par l'écran, et une règle de cette
 * conséquence doit pouvoir s'éprouver cas par cas, sans base ni session.
 */

import { z } from 'zod';
import { paginationQuerySchema } from '../api/pagination';
import { motifDesactivationSchema } from './desactivation.schema';
import { roleProposeSchema } from '../auth/invitation.schema';
import { ROLES, type Scope } from '../auth/permissions';

// ---------------------------------------------------------------------------
// Vocabulaire
// ---------------------------------------------------------------------------

/** États d'un compte. Miroir de l'énumération PostgreSQL. */
export const USER_STATUSES = ['INVITED', 'ACTIVE', 'DISABLED'] as const;

export type UserStatut = (typeof USER_STATUSES)[number];

export const userStatutSchema = z.enum(USER_STATUSES);

/**
 * États qu'un administrateur peut poser lui-même.
 *
 * `INVITED` en est absent : on n'y revient pas. Un compte qui a accepté son
 * invitation ne redevient pas « invité » — ce serait prétendre qu'il n'a
 * jamais eu de mot de passe. Pour lui en rendre un, il y a la réinitialisation
 * forcée (`CA-5`).
 */
export const STATUTS_PILOTABLES_UTILISATEUR: readonly UserStatut[] = ['ACTIVE', 'DISABLED'];

/**
 * Rôles qui administrent l'entreprise.
 *
 * C'est la définition dont dépendent les deux garde-fous : un compte qui n'en
 * détient aucun ne peut pas rouvrir l'accès des autres.
 */
export const ROLES_ADMINISTRATION: readonly string[] = [ROLES.OWNER, ROLES.TENANT_ADMIN];

// ---------------------------------------------------------------------------
// Liste — CA-1
// ---------------------------------------------------------------------------

/** Borne du terme de recherche : sans elle, un `ILIKE %…%` court sur toute la table. */
export const RECHERCHE_UTILISATEUR_MAX = 200;

export const utilisateursQuerySchema = paginationQuerySchema.extend({
  /**
   * Terme libre, sur l'adresse. Vide ou blanc, il est traité comme absent
   * plutôt que comme « ne correspond à rien » : un champ qu'on vient
   * d'effacer doit rendre la liste entière.
   */
  recherche: z
    .string()
    .trim()
    .max(RECHERCHE_UTILISATEUR_MAX)
    .transform((valeur) => (valeur.length === 0 ? undefined : valeur))
    .optional(),
  statut: userStatutSchema.optional(),
  /** Code de rôle. Les rôles personnalisés (`HRP-098`) y passent aussi. */
  role: z.string().trim().max(64).optional(),
});

export type UtilisateursQuery = z.infer<typeof utilisateursQuerySchema>;

/** Un rôle détenu, avec sa portée. */
export interface RoleDetenu {
  code: string;
  scope: Scope;
  /** Département ou site visé, pour les portées qui en exigent un. */
  scopeRef: string | null;
}

/** Un rôle attribuable, fourni ou créé par l'entreprise (`HRP-098`). */
export interface RoleAttribuable {
  code: string;
  libelle: string;
  systeme: boolean;
  porteesAutorisees: readonly Scope[];
  porteeParDefaut: Scope;
}

/**
 * Une ligne de l'écran d'administration.
 *
 * `nom` est **provisoire** : il n'existe pas encore de table employé
 * (`HRP-033`), et l'identité affichée est donc dérivée de l'adresse. La clé
 * est là dès maintenant pour que l'écran n'ait pas à changer de contrat le
 * jour où le vrai nom arrive.
 */
export interface UtilisateurAdmin {
  id: string;
  nom: string;
  email: string;
  statut: UserStatut;
  roles: readonly RoleDetenu[];
  /** ISO 8601 en UTC, ou `null` si le compte ne s'est jamais connecté. */
  derniereConnexion: string | null;
  /** Invitation encore ouverte, pour proposer le renvoi (`HRP-023`). */
  invitationEnAttente: { id: string; expireLe: string } | null;
  creeLe: string;
}

/**
 * Champs exacts d'une ligne, figés.
 *
 * Pas une redite du type : TypeScript disparaît à l'exécution, et c'est ce que
 * le serveur **envoie** qui compte. Le test d'intégration compare les clés de
 * la réponse à cette liste, de sorte qu'une empreinte de mot de passe ou un
 * secret MFA ajoutés par mégarde à la projection fassent échouer la suite
 * plutôt que de partir sur le réseau.
 */
export const CHAMPS_UTILISATEUR_ADMIN: readonly (keyof UtilisateurAdmin)[] = [
  'id',
  'nom',
  'email',
  'statut',
  'roles',
  'derniereConnexion',
  'invitationEnAttente',
  'creeLe',
];

// ---------------------------------------------------------------------------
// Écritures
// ---------------------------------------------------------------------------

/**
 * Corps de `PATCH /api/v1/utilisateurs/:id/roles`.
 *
 * Le jeu de rôles est envoyé **en entier**, jamais par delta : l'écran montre
 * un état, l'utilisateur le modifie, et ce qu'il voit est ce qu'il envoie.
 * Un `ajouter` / `retirer` se serait désynchronisé dès deux onglets ouverts.
 */
export const changerRolesSchema = z.object({
  roles: z.array(roleProposeSchema).max(20),
});

export type ChangerRolesInput = z.infer<typeof changerRolesSchema>;

/** Corps de `PATCH /api/v1/utilisateurs/:id/statut`. */
export const changerStatutUtilisateurSchema = z.object({
  statut: z.enum(['ACTIVE', 'DISABLED']),
  /** Motif facultatif, consigné tel quel au journal (`HRP-025`). */
  motif: motifDesactivationSchema,
});

export type ChangerStatutUtilisateurInput = z.infer<typeof changerStatutUtilisateurSchema>;

export const idUtilisateurSchema = z.uuid();

// ---------------------------------------------------------------------------
// Garde-fous — CA-2
// ---------------------------------------------------------------------------

/** L'entreprise doit conserver au moins un Propriétaire actif. */
export const GARDE_DERNIER_PROPRIETAIRE = 'dernier-proprietaire';
/** L'entreprise doit conserver au moins un compte d'administration actif. */
export const GARDE_DERNIER_ADMINISTRATEUR = 'dernier-administrateur';

export type RegleAdministration =
  typeof GARDE_DERNIER_PROPRIETAIRE | typeof GARDE_DERNIER_ADMINISTRATEUR;

export interface RefusAdministration {
  regle: RegleAdministration;
  /** Vrai quand l'acteur se l'inflige à lui-même : le cas le plus courant. */
  surSoiMeme: boolean;
}

/** Un compte tel que les garde-fous ont besoin de le connaître. */
export interface CompteAdministrable {
  userId: string;
  statut: UserStatut;
  roles: readonly string[];
}

/** Changement soumis aux garde-fous : des rôles, un statut, ou les deux. */
export interface ChangementDeCompte {
  userId: string;
  roles?: readonly string[] | undefined;
  statut?: UserStatut | undefined;
}

/**
 * Vérifie qu'un changement laisse l'entreprise administrable (`CA-2`).
 *
 * La règle est posée sur la **population**, pas sur l'acteur. Le ticket parle
 * d'un administrateur qui se retire son propre dernier rôle, et c'est bien le
 * cas le plus fréquent ; mais rédigée ainsi, elle laisserait passer exactement
 * la même panne commise sur le compte du voisin. Un invariant — « il reste un
 * Propriétaire actif, il reste un administrateur actif » — les couvre tous les
 * deux, y compris la désactivation, sans qu'on ait à les énumérer.
 *
 * Les comptes `INVITED` ne comptent pour rien : un Propriétaire qui n'a jamais
 * accepté son invitation ne peut rouvrir l'accès de personne.
 */
export function verifierInvariantsAdministration(
  population: readonly CompteAdministrable[],
  changement: ChangementDeCompte,
  acteurId?: string,
): RefusAdministration | null {
  const apres = population.map((compte) =>
    compte.userId === changement.userId
      ? {
          ...compte,
          roles: changement.roles ?? compte.roles,
          statut: changement.statut ?? compte.statut,
        }
      : compte,
  );

  const surSoiMeme = acteurId !== undefined && acteurId === changement.userId;

  for (const [regle, detient] of REGLES) {
    // Comparé à l'**avant**, et pas seulement vérifié après. Une entreprise
    // qui vient de naître n'a qu'un Propriétaire `invité` : le garde-fou y
    // bloquerait toute attribution de rôle, pour protéger un état qui
    // n'existe pas encore. Ce qu'il doit interdire, c'est de **casser** un
    // invariant, pas de vivre dans une entreprise où il n'est pas encore tenu.
    if (tenu(population, detient) && !tenu(apres, detient)) {
      return { regle, surSoiMeme };
    }
  }

  return null;
}

/** L'invariant est-il tenu par cette population ? */
function tenu(
  population: readonly CompteAdministrable[],
  detient: (roles: readonly string[]) => boolean,
): boolean {
  return population.some((compte) => compte.statut === 'ACTIVE' && detient(compte.roles));
}

/**
 * Les deux invariants, du plus précis au plus large.
 *
 * L'ordre décide du message : perdre le dernier Propriétaire est aussi perdre
 * le dernier administrateur, et c'est le Propriétaire qu'il faut nommer.
 */
const REGLES: readonly [RegleAdministration, (roles: readonly string[]) => boolean][] = [
  [GARDE_DERNIER_PROPRIETAIRE, (roles) => roles.includes(ROLES.OWNER)],
  [
    GARDE_DERNIER_ADMINISTRATEUR,
    (roles) => roles.some((role) => ROLES_ADMINISTRATION.includes(role)),
  ],
];
