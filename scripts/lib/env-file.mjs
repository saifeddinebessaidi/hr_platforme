import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Lit le `.env` de la racine sans dépendance externe.
 * Les scripts d'outillage tournent avant `pnpm install` : ils ne peuvent pas
 * compter sur `dotenv`.
 */
export function readEnvFile(file = '.env') {
  const path = resolve(REPO_ROOT, file);
  if (!existsSync(path)) return {};

  const values = {};
  for (const rawLine of readFileSync(path, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

/** Décompose une URL PostgreSQL en ses éléments utiles aux scripts. */
export function parsePostgresUrl(url, label) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label} n'est pas une URL valide.`);
  }
  if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
    throw new Error(`${label} doit être une URL PostgreSQL (postgresql://…).`);
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!database) throw new Error(`${label} ne nomme aucune base de données.`);

  return {
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    host: parsed.hostname || 'localhost',
    port: parsed.port || '5432',
    database,
  };
}

/** Masque le mot de passe d'une URL avant affichage. */
export function maskUrl(url) {
  return url.replace(/\/\/([^:/@]+):[^@]*@/, '//$1:***@');
}
