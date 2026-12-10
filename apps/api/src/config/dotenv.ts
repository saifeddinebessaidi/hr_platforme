import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { REPO_ROOT } from './repo-root';

/**
 * Charge le `.env` **avant tout autre module** (premier import de `main.ts`).
 *
 * Sans cela, les modules évalués plus tôt — la journalisation, notamment —
 * liraient `NODE_ENV` avant qu'il soit défini et choisiraient le mauvais
 * format de sortie.
 */
const envFile = process.env['NODE_ENV'] === 'test' ? '.env.test' : '.env';
const candidats = [resolve(REPO_ROOT, envFile), resolve(REPO_ROOT, '.env')];

for (const chemin of candidats) {
  if (existsSync(chemin)) {
    loadDotenv({ path: chemin, quiet: true });
    break;
  }
}
