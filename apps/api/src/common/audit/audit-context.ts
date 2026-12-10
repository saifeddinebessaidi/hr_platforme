import { currentScope } from '../tenant/tenant-context';
import { getTraceContext } from '../trace/trace-context';
import type { ContexteAudit } from './audit-entry';

/**
 * Ce que la requête en cours apporte à une entrée d'audit (HRP-026).
 *
 * Aucun appelant ne passe l'acteur ni le tenant à la main : ils sont déjà
 * établis par l'isolation (`HRP-011`) et par la corrélation (`HRP-008`). Les
 * redemander serait une occasion de les écrire faux — et une entrée d'audit
 * fausse est pire qu'absente.
 *
 * La portée tenant prime sur le contexte de trace : c'est elle qui décide sous
 * quelle entreprise la ligne est écrite, et donc qui la relira.
 */
export function contexteAuditCourant(): ContexteAudit {
  const portee = currentScope();
  const trace = getTraceContext();

  const tenantId = portee?.kind === 'tenant' ? portee.tenantId : (trace?.tenantId ?? null);
  const actorUserId =
    portee?.kind === 'tenant' ? (portee.userId ?? trace?.userId ?? null) : (trace?.userId ?? null);

  return {
    tenantId,
    actorUserId,
    actorRoles: portee?.kind === 'tenant' ? portee.roles : undefined,
    traceId: trace?.traceId ?? null,
  };
}
