#!/usr/bin/env node
/**
 * Applique les migrations à la base de **tests** (HRP-002).
 *
 * Le garde-fou partagé est appelé avant toute commande : si `DATABASE_URL_TEST`
 * est absente ou désigne la même base que `DATABASE_URL`, rien ne s'exécute.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { maskUrl, readEnvFile } from '../../../scripts/lib/env-file.mjs';

const require = createRequire(import.meta.url);
const { assertTestDatabase } = require('@hrp/shared');

const env = { ...readEnvFile(), ...process.env };

let testUrl;
try {
  testUrl = assertTestDatabase(env.DATABASE_URL, env.DATABASE_URL_TEST);
} catch (error) {
  process.stderr.write(`\n✖ ${error.message}\n\n`);
  process.exit(1);
}

console.log(`Migration de la base de tests : ${maskUrl(testUrl)}`);

execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
  stdio: 'inherit',
  // Prisma lit DATABASE_URL : on lui présente la base de tests, et elle seule.
  env: { ...process.env, DATABASE_URL: testUrl },
});
