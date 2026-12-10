import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Contexte d'isolation tenant (HRP-011).
 *
 * Toute opération en base s'exécute dans l'une de deux portées, et jamais
 * en dehors :
 *
 *  • `tenant`  — les requêtes sont filtrées sur ce tenant, automatiquement ;
 *  • `exempt`  — exemption **déclarée et motivée** : amorçage, migration de
 *                données, tâche planifiée, console opérateur.
 *
 * Une opération lancée hors de toute portée échoue (`CA-4`). C'est volontaire :
 * le défaut sûr est le refus, pas « voir toutes les entreprises ».
 */

export type TenantScope =
  | {
      kind: 'tenant';
      tenantId: string;
      /** Acteur, pour la journalisation. Jamais son nom ni son adresse. */
      userId?: string;
      roles?: readonly string[];
    }
  | {
      kind: 'exempt';
      /** Motif de l'exemption, repris dans les journaux. Obligatoire. */
      reason: string;
    };

/** Opération tentée sans portée déclarée. */
export class MissingTenantScopeError extends Error {
  constructor(model: string, operation: string) {
    super(
      `Opération « ${model}.${operation} » tentée hors de toute portée tenant. ` +
        'Envelopper l’appel dans runWithTenant(tenantId, …) ou, si l’accès est ' +
        'légitimement transverse, dans runWithoutTenant("motif", …).',
    );
    this.name = 'MissingTenantScopeError';
  }
}

const storage = new AsyncLocalStorage<TenantScope>();

function estThenable(valeur: unknown): valeur is PromiseLike<unknown> {
  return (
    typeof valeur === 'object' &&
    valeur !== null &&
    typeof (valeur as PromiseLike<unknown>).then === 'function'
  );
}

/**
 * Exécute `callback` dans `scope`, **et attend son résultat à l'intérieur**.
 *
 * Ce dernier point n'est pas un détail : une promesse Prisma est paresseuse,
 * la requête ne part qu'au premier `.then()`. Si la portée se refermait avant,
 * l'extension d'isolation s'exécuterait hors contexte et refuserait la
 * requête — ou pire, dans la portée d'un autre appel concurrent.
 */
function runInScope<T>(scope: TenantScope, callback: () => T): T {
  return storage.run(scope, () => {
    const resultat = callback();
    if (estThenable(resultat)) {
      return (async () => await resultat)() as T;
    }
    return resultat;
  });
}

/** Exécute `callback` dans la portée d'un tenant donné. */
export function runWithTenant<T>(
  tenantId: string,
  callback: () => T,
  actor?: { userId?: string; roles?: readonly string[] },
): T {
  if (!tenantId) {
    throw new TypeError('runWithTenant exige un identifiant de tenant non vide.');
  }
  return runInScope({ kind: 'tenant', tenantId, ...actor }, callback);
}

/**
 * Exécute `callback` hors périmètre tenant, avec un motif explicite.
 *
 * Le motif n'est pas décoratif : il apparaît dans les journaux et rend une
 * exemption abusive visible en relecture.
 */
export function runWithoutTenant<T>(reason: string, callback: () => T): T {
  if (!reason.trim()) {
    throw new TypeError('runWithoutTenant exige un motif explicite.');
  }
  return runInScope({ kind: 'exempt', reason }, callback);
}

export function currentScope(): TenantScope | undefined {
  return storage.getStore();
}

/** Tenant courant, ou `undefined` hors portée tenant. */
export function currentTenantId(): string | undefined {
  const scope = storage.getStore();
  return scope?.kind === 'tenant' ? scope.tenantId : undefined;
}

/**
 * Tenant courant, ou échec. À utiliser partout où l'absence de tenant est une
 * anomalie et non un cas de figure.
 */
export function requireTenantId(): string {
  const tenantId = currentTenantId();
  if (!tenantId) {
    throw new MissingTenantScopeError('(contexte)', 'requireTenantId');
  }
  return tenantId;
}
