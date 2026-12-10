import { createLogger } from '../logger/logger';
import type { LigneAudit } from './audit-entry';

/**
 * Écriture d'une entrée d'audit **hors portée tenant** (HRP-026).
 *
 * Deux familles d'événements n'ont pas de portée tenant ouverte et ne peuvent
 * donc pas passer par le client filtré de `HRP-011` :
 *
 *  • les événements d'authentification — un échec de connexion survient avant
 *    que l'entreprise soit résolue ;
 *  • les refus d'accès inter-tenant (`CA-5`) — l'opération fautive va échouer,
 *    et une entrée écrite dans sa transaction disparaîtrait avec elle.
 *
 * Le tenant est donc fourni **explicitement** par l'appelant, jamais déduit.
 * C'est la seule porte d'écriture de ce genre, et elle n'écrit que ce journal.
 */

const logger = createLogger('audit');

/** Ce que le client Prisma brut expose du modèle, et rien de plus. */
export interface DelegueAudit {
  create(args: { data: Record<string, unknown> }): Promise<unknown>;
}

export type AuditStore = (ligne: LigneAudit) => Promise<void>;

/**
 * Construit l'écrivain.
 *
 * Il **n'échoue jamais** : un journal d'audit injoignable ne doit pas
 * transformer une connexion réussie en erreur 500. L'échec part dans les
 * journaux techniques, qui sont justement l'autre moitié du dispositif
 * (`HRP-008`) — on perd la trace, pas le service.
 */
export function createAuditStore(delegue: DelegueAudit): AuditStore {
  return async (ligne) => {
    try {
      await delegue.create({ data: { ...ligne } });
    } catch (error) {
      logger.error("Entrée d'audit non enregistrée", {
        action: ligne.action,
        resourceType: ligne.resourceType,
        error: (error as Error).message,
      });
    }
  };
}
