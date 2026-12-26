import { z } from 'zod';
import {
  ALL_PERMISSIONS,
  DOMAINS,
  PERMISSIONS,
  ROLES,
  findSystemRole,
  isSensitivePermission,
  permissionDomain,
  type Domain,
  type Permission,
  type Scope,
} from './permissions';

/**
 * La matrice rôles × permissions, éditable (`HRP-098`, `CFG-ROL-001`,
 * `EXI-CFG-02`).
 *
 * Cinq décisions portent ce fichier.
 *
 * **Le jeu de permissions s'envoie en entier, jamais par delta** (`HRP-024`,
 * même engagement) : l'écran montre un état, l'administrateur le corrige, et
 * c'est cet état qu'il soumet. Un delta aurait obligé chaque client à
 * reconstituer l'avant pour décrire l'après, et deux onglets ouverts se
 * seraient appliqués l'un après l'autre sans que personne voie le conflit.
 * Le **diff est calculé au serveur**, à partir de ce qui est en base.
 *
 * **Une seule liste de permissions sensibles**, celle de `HRP-042`
 * (`SENSITIVE_PERMISSIONS`) : « une permission dont le refus se consigne »
 * et « une permission dont l'attribution se confirme » sont la même
 * question — elle ouvre sur du confidentiel —, et deux listes auraient fini
 * par ne pas contenir les mêmes codes, la plus courte étant celle qu'on
 * aurait lue au moment d'accorder.
 *
 * **Seul l'ajout se confirme.** Retirer un droit sensible ne met personne en
 * danger ; demander une confirmation pour le reprendre aurait fait d'un
 * garde-fou une formalité qu'on coche sans lire (`HRP-079`, `HRP-087`).
 *
 * **Le garde-fou est un invariant de population, pas une interdiction
 * d'auto-retrait** (`HRP-024`, même arbitrage). `CA-4` décrit un
 * administrateur qui se retire le droit de configurer les rôles ; rédigée
 * ainsi, la règle laisserait passer exactement la même panne commise sur le
 * rôle du voisin. « Il reste un compte actif qui peut rouvrir la matrice »
 * les couvre tous les deux.
 *
 * **La permission gardée est celle qui ne se répare pas.** Sans
 * `administration.role.configurer`, plus personne ne peut rendre à qui que
 * ce soit le moindre droit — c'est la seule perte dont on ne revient pas
 * sans l'éditeur. Les autres se rattrapent depuis cet écran.
 */

// ---------------------------------------------------------------------------
// Ce qui se refuse
// ---------------------------------------------------------------------------

/** L'entreprise doit conserver un compte actif capable de rouvrir la matrice. */
export const GARDE_DERNIER_CONFIGURATEUR = 'dernier-configurateur';
/** Un rôle verrouillé (`ROLES_AJUSTABLES`) se duplique, il ne s'édite pas. */
export const REFUS_ROLE_SYSTEME = 'role-systeme';
/** Des permissions sensibles ont été ajoutées sans confirmation explicite. */
export const REFUS_SENSIBLES_NON_CONFIRMEES = 'sensibles-non-confirmees';
/** Un rôle encore attribué ne se supprime pas (`CA-8`). */
export const REFUS_ROLE_ATTRIBUE = 'role-attribue';
/** Deux rôles du même nom ne se distinguent plus au moment d'en attribuer un. */
export const REFUS_NOM_DE_ROLE = 'nom-de-role-deja-pris';

export type RegleMatrice =
  | typeof GARDE_DERNIER_CONFIGURATEUR
  | typeof REFUS_ROLE_SYSTEME
  | typeof REFUS_SENSIBLES_NON_CONFIRMEES
  | typeof REFUS_ROLE_ATTRIBUE;

/**
 * La permission dont la perte est **irréparable**, et donc la seule gardée.
 *
 * Nommée plutôt que devinée : la garder par `domaine === 'administration'`
 * aurait verrouillé d'office toute permission d'administration ajoutée
 * demain, sans que personne ait décidé qu'elle le méritait (`HRP-080`,
 * même règle sur les listes déclarées).
 */
export const PERMISSION_IRREPARABLE: Permission = PERMISSIONS.ADMINISTRATION_ROLE_CONFIGURER;

/**
 * Les rôles fournis que l'entreprise peut **ajuster** sur place.
 *
 * Restent verrouillés : Propriétaire et Administrateur, dont dépend l'accès
 * de tous les autres, et Employé, dont les droits viennent du catalogue — le
 * modifier en base n'aurait aucun effet, et l'écran mentirait.
 */
export const ROLES_AJUSTABLES: readonly string[] = [
  ROLES.HR_MANAGER,
  ROLES.HR_OFFICER,
  ROLES.MANAGER,
  ROLES.FINANCE_APPROVER,
  ROLES.AUDITOR,
];

/** Les permissions d'un rôle s'éditent-elles ? Vrai pour tout rôle personnalisé. */
export function roleModifiable(role: { code: string; systeme: boolean }): boolean {
  return !role.systeme || ROLES_AJUSTABLES.includes(role.code);
}

/** Le jeu d'origine d'un rôle fourni ; `null` pour un rôle créé par l'entreprise. */
export function permissionsDOrigine(role: {
  code: string;
  systeme: boolean;
}): readonly Permission[] | null {
  return role.systeme ? (findSystemRole(role.code)?.permissions ?? null) : null;
}

// ---------------------------------------------------------------------------
// Le diff
// ---------------------------------------------------------------------------

export interface DiffPermissions {
  ajoutees: readonly Permission[];
  retirees: readonly Permission[];
}

/**
 * Ce qui change entre deux jeux de permissions, dans l'ordre du catalogue.
 *
 * L'ordre n'est pas décoratif : c'est celui de l'écran, et c'est lui que
 * l'aperçu (`CA-5`) comme l'entrée d'audit (`CA-7`) relisent. Un ordre
 * d'insertion aurait rendu deux diffs identiques impossibles à comparer.
 */
export function diffPermissions(
  avant: readonly Permission[],
  apres: readonly Permission[],
): DiffPermissions {
  const etait = new Set<string>(avant);
  const sera = new Set<string>(apres);

  return {
    ajoutees: ALL_PERMISSIONS.filter((code) => sera.has(code) && !etait.has(code)),
    retirees: ALL_PERMISSIONS.filter((code) => etait.has(code) && !sera.has(code)),
  };
}

/** Rien n'a bougé : il n'y a alors rien à écrire et rien à consigner (`HRP-039`). */
export function diffVide(diff: DiffPermissions): boolean {
  return diff.ajoutees.length === 0 && diff.retirees.length === 0;
}

/**
 * Les permissions sensibles **ajoutées** — celles que `CA-3` fait confirmer.
 *
 * En retirer une ne se confirme pas : refermer une porte ne met personne en
 * danger, et une confirmation demandée des deux côtés serait une case qu'on
 * coche sans lire.
 */
export function sensiblesAjoutees(diff: DiffPermissions): readonly Permission[] {
  return diff.ajoutees.filter((code) => isSensitivePermission(code));
}

/**
 * Ce qui manque à la confirmation reçue (`CA-3`).
 *
 * **Exigée au serveur** et non à l'écran : une confirmation cochée dans un
 * formulaire disparaît au premier appel direct à l'API (`HRP-087`, même
 * arbitrage). L'appelant doit **nommer** les permissions qu'il accorde, ce
 * qui exclut un `confirme: true` global qu'on envoie une fois pour toutes.
 */
export function confirmationManquante(
  diff: DiffPermissions,
  confirmees: readonly Permission[],
): readonly Permission[] {
  const dites = new Set<string>(confirmees);
  return sensiblesAjoutees(diff).filter((code) => !dites.has(code));
}

// ---------------------------------------------------------------------------
// Le garde-fou
// ---------------------------------------------------------------------------

/** Un rôle tel que l'invariant a besoin de le connaître. */
export interface RolePorteur {
  roleId: string;
  permissions: readonly Permission[];
  /** Comptes **actifs** portant ce rôle : un compte invité ne rouvre rien. */
  comptesActifs: number;
}

/**
 * L'entreprise reste-t-elle administrable après ce changement ? (`CA-4`)
 *
 * La population entière est regardée, et non les seuls rôles qu'on croit
 * concernés : la restreindre d'avance est la manière classique de rendre un
 * invariant faux (`HRP-024`). Les comptes non actifs ne comptent pour rien —
 * un administrateur qui n'a jamais accepté son invitation ne peut rouvrir
 * l'accès de personne.
 */
export function resteUnConfigurateur(
  population: readonly RolePorteur[],
  roleModifie: string,
  permissionsApres: readonly Permission[],
): boolean {
  const gardeLaCle = permissionsApres.includes(PERMISSION_IRREPARABLE);

  return population.some((role) => {
    if (role.comptesActifs === 0) return false;
    if (role.roleId === roleModifie) return gardeLaCle;
    return role.permissions.includes(PERMISSION_IRREPARABLE);
  });
}

// ---------------------------------------------------------------------------
// Le contrat de lecture
// ---------------------------------------------------------------------------

/** Les domaines dans l'ordre où la matrice les range. */
export const DOMAINES_MATRICE: readonly Domain[] = [
  DOMAINS.MOI,
  DOMAINS.ORGANISATION,
  DOMAINS.EMPLOYES,
  DOMAINS.CONGES,
  DOMAINS.PERFORMANCE,
  DOMAINS.POSTES,
  DOMAINS.PRIMES,
  DOMAINS.RAPPORTS,
  DOMAINS.ADMINISTRATION,
  DOMAINS.SECURITE,
];

/**
 * Les libellés des domaines, déclarés une fois.
 *
 * `plateforme` n'y figure pas, et ce n'est pas un oubli : une permission
 * d'exploitation du SaaS ne s'accorde pas depuis l'écran d'une entreprise
 * cliente (`HRP-022`) — l'y montrer, même fermée, aurait laissé croire
 * qu'elle existe pour elle.
 */
export const LIBELLES_DOMAINE: Readonly<Record<Domain, string>> = {
  [DOMAINS.MOI]: 'Mon espace',
  [DOMAINS.ORGANISATION]: 'Organisation',
  [DOMAINS.EMPLOYES]: 'Employés',
  [DOMAINS.CONGES]: 'Congés',
  [DOMAINS.PERFORMANCE]: 'Performance',
  [DOMAINS.POSTES]: 'Postes',
  [DOMAINS.PRIMES]: 'Primes',
  [DOMAINS.RAPPORTS]: 'Rapports',
  [DOMAINS.ADMINISTRATION]: 'Administration',
  [DOMAINS.SECURITE]: 'Sécurité',
  [DOMAINS.PLATEFORME]: 'Plateforme',
};

/** Une permission, telle que la matrice la montre en ligne. */
export interface PermissionMatrice {
  code: Permission;
  libelle: string;
  domaine: Domain;
  sensible: boolean;
}

export interface DomaineMatrice {
  code: Domain;
  libelle: string;
  permissions: readonly PermissionMatrice[];
}

/** Un rôle, tel que la matrice le montre en colonne. */
export interface RoleMatrice {
  id: string;
  code: string;
  libelle: string;
  systeme: boolean;
  /** Fourni par la plateforme, puis ajusté par l'entreprise. */
  ajuste: boolean;
  porteesAutorisees: readonly Scope[];
  porteeParDefaut: Scope;
  permissions: readonly Permission[];
  /** Comptes actifs portant ce rôle — l'impact de `CA-5`, lisible d'avance. */
  comptesActifs: number;
  /** Attributions, actives ou non : c'est ce qui empêche la suppression (`CA-8`). */
  attributions: number;
}

export interface MatriceRoles {
  domaines: readonly DomaineMatrice[];
  roles: readonly RoleMatrice[];
}

/** L'aperçu d'impact, qui n'écrit rien (`CA-5`). */
export interface ApercuMatrice {
  roleId: string;
  comptesConcernes: number;
  ajoutees: readonly PermissionMatrice[];
  retirees: readonly PermissionMatrice[];
  /** Celles qu'il faudra nommer à l'enregistrement (`CA-3`). */
  aConfirmer: readonly Permission[];
  /** Vrai quand le changement laisserait l'entreprise sans configurateur. */
  verrouillerait: boolean;
}

/** Range le catalogue par domaine, dans l'ordre de la matrice. */
export function rangerParDomaine(
  permissions: readonly PermissionMatrice[],
): readonly DomaineMatrice[] {
  return DOMAINES_MATRICE.map((domaine) => ({
    code: domaine,
    libelle: LIBELLES_DOMAINE[domaine],
    permissions: permissions.filter((permission) => permission.domaine === domaine),
    // Un domaine sans permission ne s'affiche pas : un titre suivi du vide se
    // lit comme une panne (`HRP-096`, `HRP-069`).
  })).filter((groupe) => groupe.permissions.length > 0);
}

// ---------------------------------------------------------------------------
// Les schémas
// ---------------------------------------------------------------------------

const permissionSchema = z.enum([...ALL_PERMISSIONS] as [Permission, ...Permission[]]);

/**
 * Le jeu complet, et la confirmation nommée (`CA-3`).
 *
 * `.strict()` refuse tout autre paramètre plutôt que de l'ignorer
 * (`HRP-072`, `HRP-081`) : un client qui enverrait `confirme: true` croirait
 * que cela sert.
 */
export const majPermissionsSchema = z
  .object({
    permissions: z.array(permissionSchema).max(ALL_PERMISSIONS.length),
    confirmerSensibles: z.array(permissionSchema).default([]),
  })
  .strict();

export type MajPermissions = z.infer<typeof majPermissionsSchema>;

/** Le code d'un rôle personnalisé : stable, c'est lui que porte la session. */
export const CODE_ROLE = /^[a-z][a-z0-9_]{1,62}$/;

export const dupliquerRoleSchema = z
  .object({
    code: z.string().regex(CODE_ROLE, 'Un code de rôle est en minuscules, sans espace.'),
    libelle: z.string().trim().min(2).max(120),
  })
  .strict();

export type DupliquerRole = z.infer<typeof dupliquerRoleSchema>;

/**
 * Le code d'un rôle, tiré de son nom et rendu libre par un numéro.
 *
 * L'administrateur choisit un nom ; un code à inventer serait une question
 * technique posée à quelqu'un qui n'en a pas l'usage.
 */
export function codeDeRole(libelle: string, dejaPris: readonly string[]): string {
  const base = libelle
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const racine = (/^[a-z][a-z0-9_]/.test(base) ? base : `role_${base}`)
    .slice(0, 55)
    .replace(/_+$/, '');

  let code = racine;
  for (let rang = 2; dejaPris.includes(code); rang += 1) code = `${racine}_${String(rang)}`;
  return code;
}

/** Le domaine d'une permission, pour la projection de la matrice. */
export function permissionMatrice(code: Permission, libelle: string): PermissionMatrice {
  return {
    code,
    libelle,
    domaine: permissionDomain(code),
    sensible: isSensitivePermission(code),
  };
}
