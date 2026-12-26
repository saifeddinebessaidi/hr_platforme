import { z } from 'zod';
import { paginationQuerySchema } from '../api/pagination';

/**
 * Contrat de lecture du journal d'audit (HRP-027).
 *
 * Source unique : ce qui valide côté API type aussi les filtres de l'écran
 * `CFG-AUD-001` (ADR 0002).
 */

/** Valeur substituée à un champ sensible que le lecteur ne peut pas voir. */
export const VALEUR_AUDIT_MASQUEE = '•••';

/**
 * Filtres de `GET /api/v1/audit`.
 *
 * Les quatre filtres de `CA-1` se combinent. `jusqua` est **exclue** : une
 * borne inclusive sur une date sans heure exclurait silencieusement les
 * événements du dernier jour, ceux que l'on cherche le plus souvent.
 */
export const auditQuerySchema = paginationQuerySchema.extend({
  depuis: z.coerce.date().optional(),
  jusqua: z.coerce.date().optional(),
  acteur: z.uuid().optional(),
  typeRessource: z.string().min(1).max(64).optional(),
  idRessource: z.string().min(1).max(64).optional(),
  action: z.string().min(1).max(64).optional(),
});

export type AuditQueryInput = z.infer<typeof auditQuerySchema>;

/** Une entrée telle que l'API la rend, champs sensibles déjà masqués. */
export interface AuditEntryResponse {
  id: string;
  /** ISO 8601, en UTC. L'affichage applique le fuseau de l'entreprise. */
  occurredAt: string;
  actorUserId: string | null;
  actorRoles: string[];
  resourceType: string;
  resourceId: string | null;
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  /** Champs dont la valeur a été remplacée par `VALEUR_AUDIT_MASQUEE`. */
  sensitiveFields: string[];
  reason: string | null;
  ipAddress: string | null;
  traceId: string | null;
}

/** Ce que contient le journal, pour proposer des filtres plutôt que des codes à taper. */
export interface AuditFiltresResponse {
  /** `nom` vaut celui du dossier employé, à défaut l'adresse du compte. */
  acteurs: readonly { id: string; nom: string }[];
  typesRessource: readonly string[];
  actions: readonly string[];
}

/** Une ligne de la différence affichée champ par champ (`CA-2`). */
export interface AuditDiffLine {
  champ: string;
  avant: unknown;
  apres: unknown;
  /** Le lecteur n'a pas le droit de voir la valeur, mais sait qu'elle a changé. */
  masque: boolean;
}

/**
 * Différence champ par champ entre l'avant et l'après d'une entrée.
 *
 * Écrite ici plutôt que dans l'écran : c'est une règle de lecture du journal,
 * et elle s'éprouve sans navigateur. Les champs sont réunis dans l'ordre
 * d'apparition — `avant` d'abord — pour qu'une création et une modification du
 * même objet se lisent dans le même ordre.
 */
export function differenceAudit(entree: {
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  sensitiveFields: readonly string[];
}): AuditDiffLine[] {
  const avant = entree.before ?? {};
  const apres = entree.after ?? {};
  const masques = new Set(entree.sensitiveFields);

  const champs = [...Object.keys(avant), ...Object.keys(apres).filter((c) => !(c in avant))];

  return champs
    .map((champ) => ({
      champ,
      avant: avant[champ],
      apres: apres[champ],
      masque: masques.has(champ),
    }))
    .filter((ligne) => ligne.masque || !memeValeur(ligne.avant, ligne.apres));
}

/**
 * Deux valeurs sont-elles identiques ?
 *
 * Comparaison par sérialisation : les valeurs viennent toutes de JSON, elles
 * n'ont donc ni cycle, ni fonction, ni `undefined` imbriqué. Un champ sensible
 * échappe à ce filtre — ses deux valeurs étant masquées, elles se ressemblent
 * toujours, et le masquer reviendrait à cacher qu'il a changé (`CA-4`).
 */
function memeValeur(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
