import { Injectable, Optional } from '@nestjs/common';
import { SCOPES, type Scope } from '@hrp/shared';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Résolution du périmètre d'employés d'une portée (HRP-017).
 *
 * Elle répond à une seule question : « quels employés cette portée
 * désigne-t-elle, pour cet utilisateur, dans cette entreprise ? ». La réponse
 * est une liste d'identifiants d'employés, que `scope-condition.ts` pose
 * ensuite sur le modèle interrogé.
 *
 * **Écrite en SQL** et non en Prisma, pour deux raisons :
 *  • `SOUS_ARBRE` est une requête récursive (`WITH RECURSIVE`), que l'API
 *    Prisma n'exprime pas sans N requêtes — inacceptable sur une hiérarchie de
 *    cinq niveaux à chaque appel ;
 *  • la table employé n'existe pas encore (`HRP-032`), et la décrire ici en
 *    une poignée de colonnes évite de faire dépendre la garde d'un modèle
 *    Prisma qui n'est pas écrit.
 *
 * **Conséquence à ne pas perdre de vue :** le SQL brut traverse l'extension
 * d'isolation sans être filtré (`PASSTHROUGH_OPERATIONS`). Le `tenant_id` est
 * donc posé **à la main** dans chaque requête de ce fichier, et il vient du
 * contexte — jamais d'un paramètre d'appel.
 */

/** Description de la table employé. `HRP-032` en est propriétaire. */
export interface SourceHierarchie {
  table: string;
  idColumn: string;
  /** Compte applicatif rattaché à l'employé. Il relie la session au dossier. */
  userColumn: string;
  managerColumn: string;
  departementColumn: string;
  siteColumn: string;
  tenantColumn: string;
}

export const SOURCE_EMPLOYE: SourceHierarchie = {
  table: 'employee',
  idColumn: 'id',
  userColumn: 'user_id',
  managerColumn: 'manager_id',
  departementColumn: 'department_id',
  siteColumn: 'site_id',
  tenantColumn: 'tenant_id',
};

/**
 * Échappe un identifiant SQL.
 *
 * Les valeurs viennent d'une constante du code, jamais d'une requête — mais
 * une interpolation non vérifiée dans du SQL reste une interpolation non
 * vérifiée, et la prochaine personne à toucher ce fichier n'aura pas forcément
 * cette constante en tête.
 */
function identifiant(nom: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(nom)) {
    throw new Error(`Identifiant SQL invalide : « ${nom} »`);
  }
  return `"${nom}"`;
}

@Injectable()
export class HierarchyService {
  constructor(
    private readonly prisma: PrismaService,
    // `@Optional()` : ce paramètre n'est pas un service injectable mais une
    // description de table. Il n'est fourni que par la suite de tests, qui
    // éprouve la résolution hiérarchique sur une table témoin — la table
    // employé n'arrive qu'avec `HRP-032`.
    @Optional() private readonly source: SourceHierarchie = SOURCE_EMPLOYE,
  ) {}

  /** Dossier employé du compte connecté. `null` si le compte n'en a pas. */
  async employeDe(userId: string): Promise<string | null> {
    const { table, idColumn, userColumn, tenantColumn } = this.source;
    const lignes = await this.interroger(
      `SELECT ${identifiant(idColumn)} AS id FROM ${identifiant(table)}
       WHERE ${identifiant(tenantColumn)} = $1::uuid AND ${identifiant(userColumn)} = $2::uuid
       LIMIT 1`,
      requireTenantId(),
      userId,
    );
    return lignes[0]?.id ?? null;
  }

  /** Collaborateurs dont `managerId` est le manager direct. */
  async equipeDirecte(managerId: string): Promise<readonly string[]> {
    const { table, idColumn, managerColumn, tenantColumn } = this.source;
    return this.identifiants(
      `SELECT ${identifiant(idColumn)} AS id FROM ${identifiant(table)}
       WHERE ${identifiant(tenantColumn)} = $1::uuid AND ${identifiant(managerColumn)} = $2::uuid`,
      requireTenantId(),
      managerId,
    );
  }

  /**
   * Toute la sous-hiérarchie de `managerId`, lui **non compris**.
   *
   * `UNION` et non `UNION ALL` : la récursion s'arrête d'elle-même si une
   * boucle de managers s'est glissée dans les données. La boucle reste une
   * anomalie — `HRP-046` la refuse à l'écriture — mais une garde
   * d'autorisation ne doit pas être ce qui fait tourner le serveur en rond.
   */
  async sousArbre(managerId: string): Promise<readonly string[]> {
    const { table, idColumn, managerColumn, tenantColumn } = this.source;
    const t = identifiant(table);
    const id = identifiant(idColumn);
    const manager = identifiant(managerColumn);
    const tenant = identifiant(tenantColumn);

    return this.identifiants(
      `WITH RECURSIVE sous_arbre AS (
         SELECT ${id} AS id FROM ${t} WHERE ${tenant} = $1::uuid AND ${manager} = $2::uuid
         UNION
         SELECT e.${id} AS id FROM ${t} e
           JOIN sous_arbre s ON e.${manager} = s.id
          WHERE e.${tenant} = $1::uuid
       )
       SELECT id FROM sous_arbre`,
      requireTenantId(),
      managerId,
    );
  }

  /** Employés rattachés à l'un des départements accordés. */
  async parDepartements(refs: readonly string[]): Promise<readonly string[]> {
    return this.parColonne(this.source.departementColumn, refs);
  }

  /** Employés rattachés à l'un des sites accordés. */
  async parSites(refs: readonly string[]): Promise<readonly string[]> {
    return this.parColonne(this.source.siteColumn, refs);
  }

  /**
   * Périmètre d'une portée, pour un compte donné.
   *
   * `PROPRE` se réduit au dossier de l'intéressé ; un compte sans dossier
   * employé — un administrateur purement technique — obtient une liste vide,
   * donc aucune ligne. C'est le bon défaut : refuser, pas accorder.
   */
  async perimetre(
    portee: Scope,
    userId: string,
    refs: readonly string[],
  ): Promise<readonly string[]> {
    if (portee === SCOPES.DEPARTEMENT) return this.parDepartements(refs);
    if (portee === SCOPES.SITE) return this.parSites(refs);

    const moi = await this.employeDe(userId);
    if (!moi) return [];

    if (portee === SCOPES.PROPRE) return [moi];
    if (portee === SCOPES.EQUIPE_DIRECTE) return this.equipeDirecte(moi);
    if (portee === SCOPES.SOUS_ARBRE) return this.sousArbre(moi);

    // `ENTREPRISE` et `PLATEFORME` ne passent pas par ici : la première
    // n'ajoute aucune condition, la seconde est refusée par la garde.
    return [];
  }

  private async parColonne(colonne: string, refs: readonly string[]): Promise<readonly string[]> {
    if (refs.length === 0) return [];

    const { table, idColumn, tenantColumn } = this.source;
    return this.identifiants(
      `SELECT ${identifiant(idColumn)} AS id FROM ${identifiant(table)}
       WHERE ${identifiant(tenantColumn)} = $1::uuid AND ${identifiant(colonne)} = ANY($2::uuid[])`,
      requireTenantId(),
      refs,
    );
  }

  private async identifiants(sql: string, ...parametres: unknown[]): Promise<readonly string[]> {
    return (await this.interroger(sql, ...parametres)).map((ligne) => ligne.id);
  }

  private async interroger(sql: string, ...parametres: unknown[]): Promise<{ id: string }[]> {
    return this.prisma.db.$queryRawUnsafe<{ id: string }[]>(sql, ...parametres);
  }
}
