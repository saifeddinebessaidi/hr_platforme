import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * Racine du dépôt : le `.env` est unique et partagé par les deux applications.
 *
 * Trouvée en remontant jusqu'au `pnpm-workspace.yaml` plutôt qu'en comptant les
 * `..` — la profondeur diffère entre l'exécution des sources (`src/config`) et
 * celle du code compilé (`dist/src/config`).
 */
export const REPO_ROOT = findRepoRoot(__dirname);

function findRepoRoot(start: string): string {
  let current = start;
  for (let i = 0; i < 10; i += 1) {
    if (existsSync(resolve(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(`Racine du dépôt introuvable : aucun pnpm-workspace.yaml au-dessus de ${start}`);
}
