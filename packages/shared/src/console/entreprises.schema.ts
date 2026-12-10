/**
 * Console opérateur — liste des entreprises clientes (HRP-019).
 *
 * Partagé entre l'API, qui sert la collection, et le web, qui l'affiche. Le
 * point important de ce fichier n'est pas ce qu'il contient : c'est ce qu'il
 * **ne contient pas**. Aucun champ de ce contrat ne désigne une personne, un
 * congé, une évaluation, un salaire ou une prime (`CA-4`). L'opérateur pilote
 * l'exploitation du SaaS ; il ne lit pas les dossiers de ses clients
 * (`HRP-022`).
 */

import { z } from 'zod';
import type { ModeHebergement } from './hebergement';
import { paginationQuerySchema } from '../api/pagination';

/** États d'exploitation d'une entreprise. Miroir de l'énumération PostgreSQL. */
export const TENANT_STATUSES = ['ACTIVE', 'SUSPENDED', 'ARCHIVED'] as const;

export type TenantStatus = (typeof TENANT_STATUSES)[number];

export const tenantStatusSchema = z.enum(TENANT_STATUSES);

/**
 * Longueur maximale du terme de recherche.
 *
 * Elle n'est pas décorative : sans borne, une chaîne de dix kilo-octets part
 * dans un `ILIKE %…%` que l'index ne sert pas, sur toute la table.
 */
export const RECHERCHE_MAX = 200;

/**
 * Recherche et filtre de la liste (`CA-3`).
 *
 * `recherche` porte sur le nom **ou** l'identifiant légal — les deux manières
 * dont un opérateur désigne une entreprise au téléphone. Vide ou blanche, elle
 * est traitée comme absente plutôt que comme « ne correspond à rien » : un
 * champ qu'on vient d'effacer doit rendre la liste entière.
 */
export const consoleEntreprisesQuerySchema = paginationQuerySchema.extend({
  recherche: z
    .string()
    .trim()
    .max(RECHERCHE_MAX)
    .transform((valeur) => (valeur.length === 0 ? undefined : valeur))
    .optional(),
  statut: tenantStatusSchema.optional(),
});

export type ConsoleEntreprisesQuery = z.infer<typeof consoleEntreprisesQuerySchema>;

/**
 * Une ligne de la liste : des indicateurs d'exploitation, et rien d'autre.
 *
 * Les dates sont des chaînes ISO 8601 en UTC — c'est ce que JSON transporte,
 * et le fuseau d'affichage est une décision de l'écran, pas de l'API.
 */
export interface EntrepriseConsole {
  id: string;
  nom: string;
  identifiantLegal: string;
  /** ISO 3166-1 alpha-2. */
  pays: string;
  statut: TenantStatus;
  /** Comptes actifs de l'entreprise. Un **compte**, pas un employé nommé. */
  utilisateursActifs: number;
  creeLe: string;
  /**
   * Dernière connexion d'un compte Propriétaire ou Administrateur entreprise.
   *
   * C'est l'indicateur d'exploitation qui dit si un client est vivant. Nul
   * tant qu'aucun administrateur ne s'est connecté — une entreprise créée
   * dont personne n'a accepté l'invitation.
   */
  derniereConnexionAdmin: string | null;
  /** Base partagée ou dédiée (`HRP-136`, `CA-7`). */
  hebergement: ModeHebergement;
}

/**
 * Champs exacts d'une ligne, figés.
 *
 * Ce n'est pas une redite du type : TypeScript disparaît à l'exécution, et
 * `CA-4` porte sur ce que le serveur **envoie**. Le test d'intégration compare
 * les clés de la réponse à cette liste, de sorte qu'un champ RH ajouté par
 * mégarde — un nom de dirigeant, un effectif détaillé — fasse échouer la suite
 * plutôt que de partir sur le réseau.
 */
export const CHAMPS_ENTREPRISE_CONSOLE: readonly (keyof EntrepriseConsole)[] = [
  'id',
  'nom',
  'identifiantLegal',
  'pays',
  'statut',
  'utilisateursActifs',
  'creeLe',
  'derniereConnexionAdmin',
  'hebergement',
];
