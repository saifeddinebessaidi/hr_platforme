import { createHash } from 'node:crypto';
import type { PrismaClient } from '../../src/generated/prisma/client';

/**
 * Moteur du jeu de données de démonstration (HRP-002, CA-4 et CA-5).
 *
 * Le seed est découpé en fragments indépendants. Chaque fragment porte une
 * empreinte de son contenu ; il n'est rejoué que si cette empreinte a changé.
 * Conséquence directe : lancer `db:seed` deux fois de suite ne duplique rien,
 * et modifier un seul fragment ne force pas la reconstruction des autres.
 */

export interface SeedFragment<TData = unknown> {
  /** Clé stable du fragment. Ne jamais la renommer sans vider `seed_run`. */
  key: string;
  /** Description affichée pendant l'exécution. */
  label: string;
  /** Données du fragment : leur sérialisation sert d'empreinte. */
  data: TData;
  /** Application du fragment. Doit être écrite en `upsert`, jamais en `create`. */
  apply: (context: SeedContext, data: TData) => Promise<void>;
}

/**
 * Contexte passé aux fragments : le client Prisma complet.
 *
 * Les fragments écrivent avec les mêmes types que le reste de l'application —
 * un champ renommé casse le seed à la compilation, pas à l'exécution.
 */
export type SeedContext = PrismaClient;

export interface SeedReport {
  applied: string[];
  skipped: string[];
}

export function checksumOf(data: unknown): string {
  return createHash('sha256').update(stableStringify(data)).digest('hex').slice(0, 32);
}

/** Sérialisation déterministe : l'ordre des clés ne doit pas changer l'empreinte. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export function defineFragment<TData>(fragment: SeedFragment<TData>): SeedFragment<unknown> {
  return fragment as SeedFragment<unknown>;
}

/**
 * Exécute les fragments dans l'ordre déclaré — l'ordre porte les dépendances
 * (une entreprise avant ses employés).
 */
export async function runSeed(
  context: SeedContext,
  fragments: readonly SeedFragment<unknown>[],
  log: (message: string) => void = console.log,
): Promise<SeedReport> {
  const report: SeedReport = { applied: [], skipped: [] };
  const seen = new Set<string>();

  for (const fragment of fragments) {
    if (seen.has(fragment.key)) {
      throw new Error(`Fragment de seed en double : « ${fragment.key} ».`);
    }
    seen.add(fragment.key);

    const checksum = checksumOf(fragment.data);
    const previous = await context.seedRun.findUnique({ where: { key: fragment.key } });

    if (previous?.checksum === checksum) {
      log(`• ${fragment.label} : inchangé`);
      report.skipped.push(fragment.key);
      continue;
    }

    await fragment.apply(context, fragment.data);
    await context.seedRun.upsert({
      where: { key: fragment.key },
      create: { key: fragment.key, checksum },
      update: { checksum },
    });
    log(`✓ ${fragment.label}`);
    report.applied.push(fragment.key);
  }

  return report;
}
