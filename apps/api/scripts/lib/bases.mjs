/**
 * Outils communs aux scripts d'exploitation des bases (`HRP-136`).
 *
 * Les règles — forme d'une clé, nom de la variable, comparaison des
 * migrations — sont **celles du code**, importées de `@hrp/shared` et non
 * recopiées : un script qui jugerait « à jour » une base que l'application
 * refuse ferait la seconde vérité.
 */
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { readEnvFile } from '../../../../scripts/lib/env-file.mjs';

const require = createRequire(import.meta.url);
export const shared = require('@hrp/shared');

const ICI = dirname(fileURLToPath(import.meta.url));
const PREFIXE = 'DATABASE_URL__';

/** Environnement du poste : `.env` d'abord, l'environnement du processus l'emporte. */
export function environnement() {
  return { ...readEnvFile(), ...process.env };
}

/** Migrations connues du code, par nom — exactement ce que `migrate deploy` appliquerait. */
export function migrationsDuDepot() {
  return readdirSync(resolve(ICI, '../../prisma/migrations'), { withFileTypes: true })
    .filter((entree) => entree.isDirectory())
    .map((entree) => entree.name)
    .sort();
}

/** Base partagée puis bases dédiées déclarées, par ordre de clé. */
export function basesDeclarees(env) {
  const dediees = Object.keys(env)
    // En majuscules, comme le code la cherche (`variableDeLaBase`) : une
    // variable en minuscules serait déclarée ici et introuvable pour l'API.
    .filter((nom) => nom.startsWith(PREFIXE) && nom === nom.toUpperCase() && env[nom])
    .map((nom) => nom.slice(PREFIXE.length).toLowerCase())
    .filter((cle) => shared.CLE_BASE_PATTERN.test(cle))
    .sort()
    .map((cle) => ({ cle, url: env[shared.variableDeLaBase(cle)] }));
  return [{ cle: null, url: env.DATABASE_URL }, ...dediees];
}

export async function connecter(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

/** Migrations appliquées et non annulées ; liste vide si la table n'existe pas encore. */
export async function migrationsAppliquees(client) {
  const existe = await client.query(`SELECT to_regclass('public._prisma_migrations') AS t`);
  if (!existe.rows[0].t) return [];
  const { rows } = await client.query(
    `SELECT migration_name FROM _prisma_migrations
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
  );
  return rows.map((ligne) => ligne.migration_name);
}

export function nomDeBase(cle) {
  return cle ?? 'partagée';
}
