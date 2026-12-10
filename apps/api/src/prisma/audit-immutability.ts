/**
 * Refus des écritures destructrices sur le journal d'audit (HRP-026, CA-2).
 *
 * Deuxième des trois niveaux d'immuabilité, entre l'absence de route et le
 * déclencheur en base. Celui-ci ne protège de rien qu'un attaquant ne
 * contourne — il s'arrête au client Prisma — mais il transforme une faute de
 * programmation en message explicite, au lieu d'une erreur PostgreSQL remontée
 * en 500 six mois plus tard.
 *
 * La purge de rétention (`HRP-099`) ne passera pas par ici : elle supprimera
 * en SQL, en posant explicitement `hrp.audit_purge` dans sa transaction. Aucun
 * chemin Prisma ne modifie donc jamais ce journal.
 */

/** Tout ce qui n'est ni une lecture ni une insertion. */
export const OPERATIONS_INTERDITES: ReadonlySet<string> = new Set([
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
]);

export class AuditImmutableError extends Error {
  constructor(operation: string) {
    super(
      `Le journal d'audit est en ajout seul : « journalAudit.${operation} » est refusé (HRP-026, CA-2). ` +
        "Une entrée d'audit ne se corrige pas ; une correction se consigne comme une entrée de plus.",
    );
    this.name = 'AuditImmutableError';
  }
}

export function createAuditImmutabilityHook() {
  return async function journalAuditOperations({
    operation,
    args,
    query,
  }: {
    operation: string;
    args: unknown;
    query: (args: unknown) => Promise<unknown>;
  }): Promise<unknown> {
    if (OPERATIONS_INTERDITES.has(operation)) {
      throw new AuditImmutableError(operation);
    }
    return await query(args);
  };
}
