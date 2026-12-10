/**
 * Pose de la condition de portée sur les arguments Prisma (HRP-017).
 *
 * Jumelle de `tenant-scope.ts`, et pour la même raison : aucun service
 * n'écrit `where: { employeId: … }`. La portée vient de l'attribution, elle
 * est posée ici, une fois, sur les seuls modèles qui la connaissent.
 */

/**
 * Opérations dont le `where` reçoit la condition de portée.
 *
 * Volontairement identique à la liste de l'isolation tenant, aux créations
 * près : une création n'a pas de `where`, et vérifier qu'un employé a le droit
 * d'être la cible d'une création relève de la règle métier du module — « le
 * manager ne valide que les demandes de son équipe » est une condition
 * contextuelle, explicitement hors périmètre de ce ticket.
 */
export const SCOPE_FILTERED_OPERATIONS = [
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
  'upsert',
] as const;

export interface AuthzScopeInput {
  operation: string;
  args: Record<string, unknown>;
  /** Fragment de clause `where`, ou `null` quand la portée n'ajoute rien. */
  fragment: Record<string, unknown> | null;
}

export interface AuthzScopeResult {
  args: Record<string, unknown>;
  /** `true` si la condition a été posée ; `false` si l'appel passe tel quel. */
  scoped: boolean;
}

/**
 * Compose le fragment avec le `where` existant.
 *
 * Toujours par `AND`, et jamais par fusion des clés au premier niveau : un
 * `findUnique` porte son champ unique à la racine du `where`, et le recouvrir
 * ferait échouer la requête au lieu de la restreindre. Le champ unique reste
 * donc en place, la portée s'ajoute à côté — la ressource hors portée devient
 * introuvable, donc **404** (`CA-3`), jamais 403.
 */
function composer(where: unknown, fragment: Record<string, unknown>): Record<string, unknown> {
  const base = (where ?? {}) as Record<string, unknown>;
  const existant = base['AND'];
  const et = Array.isArray(existant) ? existant : existant === undefined ? [] : [existant];

  return { ...base, AND: [...et, fragment] };
}

export function applyAuthzScope({ operation, args, fragment }: AuthzScopeInput): AuthzScopeResult {
  if (fragment === null) return { args, scoped: false };

  if (!(SCOPE_FILTERED_OPERATIONS as readonly string[]).includes(operation)) {
    return { args, scoped: false };
  }

  return { args: { ...args, where: composer(args['where'], fragment) }, scoped: true };
}
