import { MissingTenantScopeError, type TenantScope } from '../common/tenant/tenant-context';
import { TENANT_EXEMPT_MODELS, TENANT_FIELD } from './schema-conformance';

/**
 * Réécriture des arguments Prisma pour y injecter le tenant courant (HRP-011).
 *
 * Écrit comme une **fonction pure** : elle prend un modèle, une opération et
 * des arguments, et renvoie les arguments filtrés. C'est ce qui permet de
 * l'éprouver opération par opération sans base, et de ne laisser passer aucun
 * cas par distraction.
 *
 * Aucun service n'écrit `where: { tenantId }`. Si cette fonction oublie une
 * opération, c'est une fuite — d'où la liste exhaustive ci-dessous et le test
 * qui vérifie qu'aucune opération connue n'est laissée de côté.
 */

/** Modèles non cloisonnés : même liste que le test de conformité (HRP-010). */
export const EXEMPT_MODELS: ReadonlySet<string> = new Set(Object.keys(TENANT_EXEMPT_MODELS));

/**
 * Opérations dont le `where` doit être filtré.
 *
 * `findUnique`, `update` et `delete` en font partie : depuis Prisma 5, leur
 * `where` accepte un champ unique **et** des filtres supplémentaires
 * (*extended where unique*). Une ressource d'un autre tenant devient donc
 * simplement introuvable — `null`, que le service traduit en **404, jamais
 * 403** (`CA-1`).
 */
export const FILTERED_OPERATIONS = [
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'updateManyAndReturn',
  'deleteMany',
  'update',
  'delete',
] as const;

/** Opérations qui écrivent le tenant dans les données créées. */
export const CREATE_OPERATIONS = ['create', 'createMany', 'createManyAndReturn'] as const;

/** Opérations ignorées : elles ne touchent aucune ligne cloisonnée. */
export const PASSTHROUGH_OPERATIONS = ['$queryRaw', '$executeRaw', '$runCommandRaw'] as const;

export interface ScopeInput {
  model: string;
  operation: string;
  args: Record<string, unknown>;
  scope: TenantScope | undefined;
  exemptModels?: ReadonlySet<string>;
}

export interface ScopeResult {
  args: Record<string, unknown>;
  /** `true` si le filtre a été injecté ; `false` si l'appel passe tel quel. */
  scoped: boolean;
}

function withTenant(where: unknown, tenantId: string): Record<string, unknown> {
  // `tenantId` en dernier : un appelant qui aurait écrit le sien ne peut pas
  // l'emporter sur celui du contexte.
  return { ...(where as Record<string, unknown> | undefined), [TENANT_FIELD]: tenantId };
}

function injectIntoData(data: unknown, tenantId: string): unknown {
  if (Array.isArray(data)) {
    return data.map((item) => ({ ...(item as object), [TENANT_FIELD]: tenantId }));
  }
  if (data && typeof data === 'object') {
    return { ...(data as object), [TENANT_FIELD]: tenantId };
  }
  return data;
}

/**
 * Applique la portée courante à un appel Prisma.
 *
 * @throws MissingTenantScopeError si aucune portée n'est déclarée (`CA-4`).
 */
export function applyTenantScope({
  model,
  operation,
  args,
  scope,
  exemptModels = EXEMPT_MODELS,
}: ScopeInput): ScopeResult {
  // Modèle hors périmètre tenant : rien à filtrer.
  if (exemptModels.has(model)) {
    return { args, scoped: false };
  }

  if (!scope) {
    throw new MissingTenantScopeError(model, operation);
  }

  // Exemption déclarée : amorçage, migration, console opérateur.
  if (scope.kind === 'exempt') {
    return { args, scoped: false };
  }

  const { tenantId } = scope;

  if ((FILTERED_OPERATIONS as readonly string[]).includes(operation)) {
    return { args: { ...args, where: withTenant(args['where'], tenantId) }, scoped: true };
  }

  if ((CREATE_OPERATIONS as readonly string[]).includes(operation)) {
    return { args: { ...args, data: injectIntoData(args['data'], tenantId) }, scoped: true };
  }

  if (operation === 'upsert') {
    return {
      args: {
        ...args,
        where: withTenant(args['where'], tenantId),
        create: injectIntoData(args['create'], tenantId),
      },
      scoped: true,
    };
  }

  // Opération inconnue sur un modèle cloisonné : on refuse plutôt que de
  // laisser passer un appel non filtré. Une nouvelle opération Prisma doit
  // être ajoutée ici consciemment.
  throw new MissingTenantScopeError(
    model,
    `${operation} (opération non prise en charge par l’extension d’isolation)`,
  );
}
