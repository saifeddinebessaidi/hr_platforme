import { SCOPES, isPlatformPermission, type Permission, type Scope } from '@hrp/shared';

/**
 * Traduction d'une portée en condition de requête (HRP-017).
 *
 * L'isolation tenant répond à « quelle entreprise » ; ceci répond à « quelles
 * lignes de cette entreprise ». Écrit comme des **fonctions pures** sur des
 * descripteurs, pour la même raison que `tenant-scope.ts` : une règle
 * d'autorisation doit pouvoir s'éprouver cas par cas, sans base.
 */

/**
 * Comment la portée se pose sur un modèle donné.
 *
 * Un modèle cloisonné par portée désigne forcément l'employé concerné — c'est
 * lui, et non le compte, que la hiérarchie et les départements découpent. Le
 * champ varie : `employeId` sur une demande de congé, `id` sur l'employé
 * lui-même.
 */
export interface ScopeMapping {
  /** Champ portant l'employé concerné. `id` quand le modèle **est** l'employé. */
  employeField: string;
  /**
   * Champ portant le département, s'il existe sur le modèle. Il évite de
   * dérouler la liste des employés du département pour un filtre qui tient en
   * une colonne.
   */
  departementField?: string;
  /** Idem pour le site. */
  siteField?: string;
}

/**
 * Modèles soumis à la portée, et comment elle s'y applique.
 *
 * Chaque ticket qui introduit une ressource portée par un employé ajoute ici
 * sa ligne — `Employee` (`HRP-036`), `DemandeConge` (`HRP-056`), `Evaluation`
 * (`HRP-080`)… Un modèle absent de cette table n'est **pas** filtré par la
 * portée : c'est le cas des tables du socle (comptes, sessions, rôles), qui
 * relèvent de la permission et non du périmètre de données.
 *
 * Mutable à dessein : la suite d'intégration y pose un modèle témoin pour
 * éprouver le mécanisme avant que la première table RH n'existe.
 */
export const SCOPED_MODELS: Record<string, ScopeMapping> = {
  /**
   * Le dossier employé lui-même (`HRP-036`) : `employeField` vaut `id`, parce
   * que le modèle **est** l'employé.
   *
   * `departementField` et `siteField` sont renseignés, et ce n'est pas une
   * commodité : sans eux, une portée « département » déroulerait la liste des
   * employés du département pour ensuite filtrer dessus — une requête de plus
   * et un `IN` de mille identifiants là où une colonne suffit (`NFR-PER-02`).
   */
  Employee: { employeField: 'id', departementField: 'departmentId', siteField: 'siteId' },
  /**
   * Le salaire suit le périmètre du dossier qu'il décrit. La **permission**,
   * elle, est une autre question — `employes.salaire.consulter`, qu'aucun rôle
   * système ne reçoit par défaut (`HRP-018`).
   */
  EmployeeSalary: { employeField: 'employeeId' },
  /**
   * Les compétences suivent le périmètre du dossier qui les porte
   * (`HRP-105`).
   *
   * Ici la portée **suffit**, à la différence des documents (`HRP-045`) et
   * des évaluations (`HRP-081`) : « qui peut voir les compétences de qui »
   * se lit exactement comme la portée — soi-même, son équipe, l'entreprise —
   * et aucune relation n'a à trancher par-dessus. C'est `HRP-110` qui en
   * dépend le plus : la correspondance interne se calcule sur la population
   * que la portée ouvre, sans qu'un seul filtre soit écrit.
   */
  EmployeeSkill: { employeField: 'employeeId' },
  /**
   * Un changement structurant à quatre yeux suit le périmètre du dossier
   * qu'il vise : un responsable RH porté sur un site approuve les mutations de
   * son site, et une demande hors périmètre répond **404**. La portée est
   * celle de la permission que la route déclare — `employes.changement
   * .approuver` pour la file, `employes.fiche.consulter` pour le bandeau.
   */
  EmployeeChangeRequest: { employeField: 'employeeId' },
  /**
   * La checklist suit le périmètre du dossier qu'elle accompagne (`HRP-055`).
   *
   * Conséquence voulue : un manager porté sur son département ne voit que les
   * intégrations de son département. Ses **propres tâches** sur d'autres
   * dossiers lui restent accessibles par `/moi/taches`, qui sort de la portée
   * et filtre sur la relation — « préparer le poste de travail » n'ouvre pas
   * le dossier du personnel.
   */
  Checklist: { employeField: 'employeeId' },
  /**
   * Les mouvements de solde suivent le périmètre du dossier (`HRP-058`).
   *
   * Ici la portée **suffit**, à la différence des checklists : la permission
   * `conges.solde.consulter` est accordée en portée `propre` à tout le monde,
   * en `equipe` au manager et en `entreprise` aux RH — ce que la portée
   * exprime est exactement ce que la règle demande, et aucune relation n'a
   * besoin de trancher par-dessus.
   */
  LeaveBalanceMovement: { employeField: 'employeeId' },
  /**
   * Une demande de congé suit le périmètre du dossier qui l'a posée
   * (`HRP-060`), et la portée suffit ici comme pour les soldes :
   * `conges.demande.consulter` est `propre` pour tout le monde, `equipe` au
   * manager, `entreprise` aux RH. La demande d'un collègue répond donc
   * **404** — pas 403, qui dirait qu'elle existe.
   *
   * Le valideur, lui, n'est pas servi par la portée : sa file est filtrée sur
   * `approverUserId` (`HRP-062`), et c'est une relation, pas un périmètre.
   */
  LeaveRequest: { employeField: 'employeeId' },
  /**
   * Une demande d'accès suit le périmètre du dossier qu'elle vise
   * (`HRP-099`, `CA-6`).
   *
   * La portée **suffit**, comme pour les congés : un responsable RH porté sur
   * un site tient le registre de son site, et la demande d'un dossier hors
   * périmètre répond **404** — pas 403, qui dirait qu'elle existe. C'est ce
   * qui rend `CA-6` vrai sans qu'aucun contrôleur ne filtre (`HRP-017`).
   */
  PrivacyRequest: { employeField: 'employeeId' },
  /**
   * Une recommandation de prime suit le périmètre du dossier qu'elle
   * récompense (`HRP-120`, `EXI-PRI-03`).
   *
   * **Écart revendiqué avec `HRP-081`**, qui avait gardé `Evaluation` hors de
   * la portée : là-bas, une portée `propre` aurait rendu les évaluations _me
   * concernant_ sur l'écran de l'évaluateur. Ici **aucun rôle ne détient de
   * permission `primes.*` en portée `propre`** — un test le fige —, et la
   * portée `equipe` **exclut celui qui la porte** (`equipeDirecte`,
   * `HRP-106`), si bien que « nul ne voit sa propre prime recommandée » est
   * une conséquence de la portée et non une règle qu'il a fallu écrire.
   * `RG-PRI-03`, elle, reste posée deux fois au point d'écriture (service et
   * déclencheur).
   *
   * `departementField` est renseigné pour la même raison que sur le dossier
   * (`HRP-036`) : une portée de département se pose en une colonne plutôt
   * qu'en un `IN` de mille identifiants.
   */
  BonusRecommendation: { employeField: 'employeeId', departementField: 'departmentId' },
  /**
   * `HRP-126` — « qui voit les objectifs de qui » se lit comme la portée
   * (`HRP-105`, même raison que les compétences) : soi, son équipe **du
   * jour**, son périmètre. C'est ce qui tient `CA-9` — le successeur d'un
   * manager voit les objectifs dès que le lien change, et le prédécesseur
   * cesse de les voir, sans qu'aucun objectif ait été réécrit.
   */
  Objective: { employeField: 'employeeId' },
};

/**
 * Condition de portée à appliquer, telle que la garde l'a calculée.
 *
 * `restreint` porte un **résolveur paresseux** plutôt qu'une liste : la
 * plupart des requêtes d'une requête HTTP ne touchent aucun modèle porté, et
 * dérouler un sous-arbre hiérarchique pour rien coûterait une requête
 * récursive par appel. Il est mémoïsé par la garde, pour qu'une page qui lit
 * trois modèles portés ne le résolve qu'une fois.
 */
export type ScopeCondition =
  | { kind: 'tous' }
  | { kind: 'aucun' }
  | {
      kind: 'restreint';
      portee: Scope;
      /** Départements ou sites accordés, pour les portées qui en désignent. */
      refs: readonly string[];
      /** Employés du périmètre. Résolu à la première requête portée. */
      employes: () => Promise<readonly string[]>;
    };

/**
 * Traduit la portée accordée en condition de requête.
 *
 * La permission compte autant que la portée, et c'est tout l'objet de
 * `HRP-019` : la portée `PLATEFORME` n'est pas « la plus large de toutes »,
 * c'est **une autre population de tables**. Une permission d'exploitation s'y
 * exerce pleinement ; une permission RH n'y ouvre rien (`HRP-022`).
 */
export function conditionPourPortee(
  permission: Permission,
  portee: Scope,
  refs: readonly string[],
  employes: () => Promise<readonly string[]>,
): ScopeCondition {
  const exploitation = isPlatformPermission(permission);

  if (portee === SCOPES.PLATEFORME) {
    // Permission d'exploitation du SaaS : elle porte sur les entreprises
    // elles-mêmes, pas sur des lignes portées par un employé. Aucun filtre de
    // portée à poser — ce qui ne lui ouvre pour autant aucune donnée RH : sans
    // portée tenant, l'extension d'isolation de `HRP-011` refuse toute requête
    // sur une table cloisonnée (`HRP-022`, CA-1).
    //
    // Toute autre permission en portée plateforme n'ouvre rien : un droit
    // d'exploitation n'est pas un droit de lecture sur les dossiers d'un
    // client. Le refus est ici explicite, en plus d'être structurel.
    return exploitation ? { kind: 'tous' } : { kind: 'aucun' };
  }

  if (exploitation) {
    // Permission d'exploitation hors portée plateforme : la combinaison n'a
    // aucun sens, et l'accepter reviendrait à exposer la console depuis une
    // entreprise cliente. Refusée plutôt qu'interprétée.
    return { kind: 'aucun' };
  }

  if (portee === SCOPES.ENTREPRISE) {
    // Le filtre de tenant suffit : la portée entreprise n'ajoute rien.
    return { kind: 'tous' };
  }

  return { kind: 'restreint', portee, refs, employes };
}

/**
 * Fragment de clause `where` correspondant à la condition, pour un modèle
 * donné. `null` signifie « rien à ajouter ».
 *
 * Le refus est exprimé par `{ id: { in: [] } }` plutôt que par une exception :
 * une requête qui ne renvoie rien produit un **404**, jamais un 403 — pour la
 * même raison que l'isolation tenant, répondre 403 révélerait l'existence de
 * la ressource (`CA-3`).
 */
export async function whereDePortee(
  condition: ScopeCondition,
  mapping: ScopeMapping,
): Promise<Record<string, unknown> | null> {
  if (condition.kind === 'tous') return null;
  if (condition.kind === 'aucun') return AUCUNE_LIGNE;

  if (condition.portee === SCOPES.DEPARTEMENT && mapping.departementField) {
    return { [mapping.departementField]: { in: condition.refs } };
  }

  if (condition.portee === SCOPES.SITE && mapping.siteField) {
    return { [mapping.siteField]: { in: condition.refs } };
  }

  // Tout le reste passe par la liste d'employés du périmètre : `PROPRE` la
  // réduit à soi, `EQUIPE_DIRECTE` aux collaborateurs directs, `SOUS_ARBRE` à
  // la sous-hiérarchie, et un département sur un modèle qui ne porte pas la
  // colonne aux employés qui y sont rattachés.
  return { [mapping.employeField]: { in: await condition.employes() } };
}

/** Condition qui ne peut correspondre à aucune ligne. */
const AUCUNE_LIGNE: Record<string, unknown> = { id: { in: [] as string[] } };

/** Portée accordée à une permission, telle que la garde la publie. */
export interface PorteeAccordee {
  permission: Permission;
  portee: Scope;
  refs: readonly string[];
  condition: ScopeCondition;
}
