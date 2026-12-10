import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/**
 * Contexte de corrélation propagé pour toute la durée d'une requête (HRP-008).
 *
 * Ne contient que des identifiants. Jamais de nom, jamais d'adresse
 * électronique : ces valeurs finiraient dans les journaux.
 */
export interface TraceContext {
  traceId: string;
  tenantId?: string;
  userId?: string;
}

const storage = new AsyncLocalStorage<TraceContext>();

export function runWithTrace<T>(context: TraceContext, callback: () => T): T {
  return storage.run(context, callback);
}

export function getTraceContext(): TraceContext | undefined {
  return storage.getStore();
}

export function getTraceId(): string {
  return storage.getStore()?.traceId ?? 'hors-requete';
}

/**
 * Complète le contexte courant une fois l'utilisateur identifié.
 * Sans requête en cours, l'appel est sans effet.
 */
export function setTraceActor(actor: { tenantId?: string; userId?: string }): void {
  const current = storage.getStore();
  if (!current) return;
  if (actor.tenantId !== undefined) current.tenantId = actor.tenantId;
  if (actor.userId !== undefined) current.userId = actor.userId;
}

export function newTraceId(): string {
  return randomUUID();
}
