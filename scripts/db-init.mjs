#!/usr/bin/env node
/**
 * Création des bases locales et du rôle applicatif (HRP-002, CA-1).
 *
 * Pas de Docker, pas de compte en ligne : on s'appuie sur l'instance
 * PostgreSQL 16 déjà installée sur le poste. Le script se connecte en
 * superutilisateur par authentification peer (le compte système courant),
 * crée le rôle `hrp_app` — **non superutilisateur** — puis les trois bases.
 *
 * Il est idempotent : le relancer sur un poste déjà initialisé ne casse rien.
 */
import { execFileSync } from 'node:child_process';
import { maskUrl, parsePostgresUrl, readEnvFile } from './lib/env-file.mjs';
import { adminConnection } from './lib/local-cluster.mjs';

const SCRATCH_DB = 'hrp_scratch';

/** Arguments de connexion superutilisateur, renseignés par `main()`. */
let ADMIN_ARGS = [];

function fail(message) {
  process.stderr.write(`\n✖ ${message}\n\n`);
  process.exit(1);
}

/** Exécute une requête en superutilisateur via psql (authentification peer). */
function psqlAdmin(sql, { database = 'postgres' } = {}) {
  try {
    return execFileSync(
      'psql',
      [
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        ...ADMIN_ARGS,
        '-d',
        database,
        '-c',
        sql,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
  } catch (error) {
    const detail = (error.stderr ?? error.message ?? '').toString().trim();
    fail(
      [
        'Connexion superutilisateur à PostgreSQL impossible.',
        detail,
        '',
        'Créer puis démarrer l’instance locale (aucun droit d’administration requis) :',
        '  pnpm db:create && pnpm db:start',
      ].join('\n'),
    );
  }
}

/** Échappe un littéral chaîne SQL. Les identifiants sont validés, pas interpolés. */
function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Refuse tout identifiant qui ne soit pas un nom simple : pas d'injection par le `.env`. */
function safeIdentifier(value, label) {
  if (!/^[a-z_][a-z0-9_]*$/.test(value)) {
    fail(`${label} invalide : « ${value} ». Attendu : minuscules, chiffres et tirets bas.`);
  }
  return value;
}

function createRole(role, password) {
  const exists = psqlAdmin(`SELECT 1 FROM pg_roles WHERE rolname = ${sqlString(role)}`);
  if (exists === '1') {
    psqlAdmin(`ALTER ROLE "${role}" WITH LOGIN PASSWORD ${sqlString(password)} NOSUPERUSER`);
    console.log(`• rôle ${role} : déjà présent, mot de passe synchronisé`);
  } else {
    psqlAdmin(`CREATE ROLE "${role}" WITH LOGIN PASSWORD ${sqlString(password)} NOSUPERUSER`);
    console.log(`✓ rôle ${role} créé (non superutilisateur)`);
  }
}

function createDatabase(name, owner) {
  const exists = psqlAdmin(`SELECT 1 FROM pg_database WHERE datname = ${sqlString(name)}`);
  if (exists === '1') {
    console.log(`• base ${name} : déjà présente`);
    return;
  }
  // CREATE DATABASE n'accepte pas de paramètre : l'identifiant est validé en amont.
  psqlAdmin(`CREATE DATABASE "${name}" OWNER "${owner}" ENCODING 'UTF8'`);
  console.log(`✓ base ${name} créée (propriétaire ${owner})`);
}

/**
 * Les extensions sont ensuite installées **par migration** (CA-8). On accorde
 * ici au rôle le droit de créer dans le schéma public, suffisant pour Prisma.
 */
function grantSchema(database, role) {
  psqlAdmin(`GRANT ALL ON SCHEMA public TO "${role}"`, { database });
}

function main() {
  const env = { ...readEnvFile(), ...process.env };

  if (!env.DATABASE_URL || !env.DATABASE_URL_TEST) {
    fail(
      [
        'DATABASE_URL et DATABASE_URL_TEST sont requis.',
        'Copier le gabarit puis le renseigner :  cp .env.example .env',
      ].join('\n'),
    );
  }

  const dev = parsePostgresUrl(env.DATABASE_URL, 'DATABASE_URL');
  const test = parsePostgresUrl(env.DATABASE_URL_TEST, 'DATABASE_URL_TEST');

  // Garde-fou : une suite de tests qui vise la base de développement en efface
  // les données de démonstration à chaque exécution (CA-3).
  if (dev.database === test.database && dev.host === test.host && dev.port === test.port) {
    fail('DATABASE_URL et DATABASE_URL_TEST désignent la même base. Elles doivent différer.');
  }
  if (dev.user !== test.user) {
    fail('DATABASE_URL et DATABASE_URL_TEST doivent utiliser le même rôle applicatif.');
  }
  if (!dev.password) {
    fail('DATABASE_URL ne contient aucun mot de passe pour le rôle applicatif.');
  }

  const role = safeIdentifier(dev.user, 'Rôle applicatif');
  const databases = [
    safeIdentifier(dev.database, 'Base de développement'),
    safeIdentifier(test.database, 'Base de tests'),
    SCRATCH_DB,
  ];

  ADMIN_ARGS = adminConnection(dev.port);

  console.log(`Instance ciblée : ${dev.host}:${dev.port}`);
  console.log(`Développement   : ${maskUrl(env.DATABASE_URL)}`);
  console.log(`Tests           : ${maskUrl(env.DATABASE_URL_TEST)}\n`);

  createRole(role, dev.password);
  for (const database of databases) {
    createDatabase(database, role);
    grantSchema(database, role);
  }

  console.log('\n✓ Bases locales prêtes. Étape suivante : pnpm db:migrate');
}

main();
