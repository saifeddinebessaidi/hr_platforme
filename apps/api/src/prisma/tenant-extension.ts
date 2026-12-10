import { createLogger } from '../common/logger/logger';
import { currentScope } from '../common/tenant/tenant-context';
import { applyTenantScope } from './tenant-scope';

const logger = createLogger('tenant-isolation');

/** Opérations visant une ligne précise : un résultat vide peut être un refus. */
const UNIQUE_TARGETED = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'update',
  'delete',
]);

/**
 * Sonde l'existence d'une ligne **sans filtre de tenant**, pour distinguer
 * « n'existe pas » de « appartient à une autre entreprise ».
 *
 * Elle ne renvoie qu'un booléen, et uniquement vers le journal : aucune donnée
 * d'un autre tenant ne remonte à l'appelant. C'est ce qui rend `CA-5` honnête —
 * sans elle, on ne saurait pas si un 404 est une faute de frappe ou une
 * tentative d'accès inter-tenant. Elle ne coûte une requête que sur le chemin
 * « résultat vide », qui est rare.
 */
export type ExistenceProbe = (model: string, where: Record<string, unknown>) => Promise<boolean>;

/** Tentative d'accès à une ressource appartenant à une autre entreprise. */
export interface CrossTenantAttempt {
  /** Entreprise de l'appelant — jamais celle de la ressource visée. */
  tenantId: string;
  model: string;
  operation: string;
  /** Critère de recherche, filtre de tenant retiré. Des identifiants. */
  target: Record<string, unknown>;
}

export interface TenantExtensionOptions {
  /** Absente, la détection des tentatives inter-tenant est désactivée. */
  probe?: ExistenceProbe | undefined;
  /**
   * Consignation de la tentative au journal d'audit (`HRP-026`, CA-5).
   *
   * Appelée **après** la sonde, donc uniquement quand la ressource existe
   * ailleurs : un simple 404 sur un identifiant inventé n'est pas un incident
   * de sécurité, et remplir le journal de ceux-là le rendrait illisible.
   */
  onCrossTenantAttempt?: ((attempt: CrossTenantAttempt) => Promise<void>) | undefined;
}

/**
 * Le journal d'audit lui-même est exclu de la détection : il est écrit depuis
 * ce chemin, et l'y faire entrer ferait boucler une tentative refusée.
 */
const MODELE_AUDIT = 'JournalAudit';

/** Retire le filtre de tenant d'un `where`, pour la sonde uniquement. */
export function withoutTenantFilter(where: unknown): Record<string, unknown> {
  const { tenantId: _ignore, ...reste } = (where ?? {}) as Record<string, unknown>;
  return reste;
}

/**
 * Extension Prisma d'isolation tenant (HRP-011).
 *
 * Elle intercepte **toutes** les opérations de **tous** les modèles. Aucun
 * service n'écrit `where: { tenantId }` : le filtre est posé ici, une fois.
 * La contrepartie est une indirection — lire une requête ne montre pas le
 * filtre — compensée par `tenant-scope.spec.ts` et la suite inter-tenant de
 * `HRP-032`.
 */
export function createTenantHook({ probe, onCrossTenantAttempt }: TenantExtensionOptions = {}) {
  return async function allOperations({
    model,
    operation,
    args,
    query,
  }: {
    model: string;
    operation: string;
    args: unknown;
    query: (args: unknown) => Promise<unknown>;
  }): Promise<unknown> {
    const scope = currentScope();

    const { args: argsFiltres, scoped } = applyTenantScope({
      model,
      operation,
      args: (args ?? {}) as Record<string, unknown>,
      scope,
    });

    const resultat = await query(argsFiltres);

    if (scoped && scope?.kind === 'tenant' && (resultat === null || resultat === undefined)) {
      await journaliserTentative(model, operation, argsFiltres, scope.tenantId, {
        probe,
        onCrossTenantAttempt,
      });
    }

    return resultat;
  };
}

/**
 * Journalise une tentative d'accès inter-tenant (`CA-5`).
 * Le journal porte le tenant appelant et la ressource visée — des
 * identifiants, jamais de donnée personnelle (HRP-008).
 */
async function journaliserTentative(
  model: string,
  operation: string,
  args: Record<string, unknown>,
  tenantId: string,
  { probe, onCrossTenantAttempt }: TenantExtensionOptions,
): Promise<void> {
  if (!probe || !UNIQUE_TARGETED.has(operation) || model === MODELE_AUDIT) return;

  const cible = withoutTenantFilter(args['where']);
  if (Object.keys(cible).length === 0) return;

  // Seule une recherche **par identifiant** peut être une tentative : l'appelant
  // a désigné une ligne précise, et cette ligne est à quelqu'un d'autre. Une
  // recherche par clé naturelle — un code de rôle, une adresse électronique —
  // retombe au contraire sur une valeur que la plateforme s'attend à retrouver
  // à l'identique dans chaque entreprise ; la signaler remplirait le journal
  // d'incidents qui n'en sont pas (HRP-018).
  if (typeof cible['id'] !== 'string') return;

  try {
    if (await probe(model, cible)) {
      logger.warn('Tentative d’accès inter-tenant refusée', {
        tenantId,
        model,
        operation,
        target: cible,
      });
      await onCrossTenantAttempt?.({ tenantId, model, operation, target: cible });
    }
  } catch {
    // La sonde est un confort de diagnostic : son échec ne doit jamais
    // transformer un 404 légitime en erreur serveur.
  }
}
