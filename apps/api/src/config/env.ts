import { loadEnv, serverEnvSchema, type ServerEnv } from '@hrp/shared';
import './dotenv';

export { REPO_ROOT } from './repo-root';

let cached: ServerEnv | undefined;

/**
 * Configuration de l'API, validée une fois (HRP-003).
 *
 * En cas de variable absente ou mal formée, `loadEnv` lève immédiatement ;
 * `main.ts` affiche le message et sort en code 1. L'application ne démarre
 * jamais à moitié configurée.
 */
export function getEnv(): ServerEnv {
  if (!cached) cached = loadEnv(serverEnvSchema);
  return cached;
}

/** Réinitialise le cache — réservé aux tests. */
export function resetEnvCache(): void {
  cached = undefined;
}
