import { ROLES, type Role } from './permissions';

/**
 * Destination après connexion, par rôle (HRP-013, CA-1).
 *
 * La correspondance est déclarée **une fois**, ici, et partagée par l'API (qui
 * la renvoie) et par le web (qui redirige). Un écran de plus ne se rattrape pas
 * par un `if` supplémentaire dans un contrôleur.
 */
export const ROLE_DESTINATIONS = {
  /** Console d'exploitation, `OPS-CMP-001` — hors données RH clientes (HRP-019, HRP-022). */
  [ROLES.OPERATOR]: '/console/entreprises',
  /** Tableau de bord entreprise, `PLT-DSH-001` (HRP-018). */
  /** Propriétaire et administrateur partagent le tableau de bord entreprise. */
  [ROLES.OWNER]: '/tableau-de-bord',
  [ROLES.TENANT_ADMIN]: '/tableau-de-bord',
  [ROLES.HR_MANAGER]: '/tableau-de-bord',
  [ROLES.HR_OFFICER]: '/tableau-de-bord',
  /** Suivi des primes, `PRI-DSH-001` (HRP-104). */
  [ROLES.FINANCE_APPROVER]: '/tableau-de-bord',
  /** Lecture seule : le tableau de bord n'expose que ce que la portée autorise. */
  [ROLES.AUDITOR]: '/tableau-de-bord',
  /** Tableau de bord d'équipe du manager (HRP-063). */
  [ROLES.MANAGER]: '/tableau-de-bord/equipe',
  /** Mon espace, `EMP-ESP-001` (HRP-068). */
  [ROLES.EMPLOYEE]: '/moi',
} as const satisfies Record<Role, string>;

/**
 * Ordre de préséance lorsqu'un utilisateur cumule des rôles.
 *
 * Le rôle le plus large l'emporte, conformément à la règle de cumul de
 * `HRP-016` (CA-1). Le rôle Employé, implicite pour tout compte actif, est
 * donc le dernier : il ne doit jamais masquer un tableau de bord.
 */
export const ROLE_PRECEDENCE: readonly Role[] = [
  ROLES.OPERATOR,
  ROLES.OWNER,
  ROLES.TENANT_ADMIN,
  ROLES.HR_MANAGER,
  ROLES.HR_OFFICER,
  ROLES.FINANCE_APPROVER,
  ROLES.AUDITOR,
  ROLES.MANAGER,
  ROLES.EMPLOYEE,
];

/**
 * Destination d'un utilisateur d'après ses rôles.
 *
 * Un rôle inconnu est ignoré plutôt que de faire échouer la connexion : une
 * attribution devenue obsolète ne doit pas enfermer quelqu'un dehors. Sans
 * aucun rôle reconnu, la destination est Mon espace — le périmètre le plus
 * étroit, jamais un tableau de bord.
 */
export function destinationForRoles(roles: readonly string[]): string {
  const retenu = ROLE_PRECEDENCE.find((role) => roles.includes(role));
  return ROLE_DESTINATIONS[retenu ?? ROLES.EMPLOYEE];
}
