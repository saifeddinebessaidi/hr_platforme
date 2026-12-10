#!/usr/bin/env node
/**
 * Cycle de vie de l'instance PostgreSQL locale (HRP-002).
 *
 *   node scripts/pg.mjs create   # crée le cluster dans ~/.local/share/hrp-pg
 *   node scripts/pg.mjs start
 *   node scripts/pg.mjs stop
 *   node scripts/pg.mjs status
 *
 * Aucune de ces commandes ne demande de droits d'administration.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parsePostgresUrl, readEnvFile } from './lib/env-file.mjs';
import {
  CLUSTER_DIR,
  DATA_DIR,
  LOG_FILE,
  SOCKET_DIR,
  binary,
  clusterExists,
} from './lib/local-cluster.mjs';

function fail(message) {
  process.stderr.write(`\n✖ ${message}\n\n`);
  process.exit(1);
}

/** Port du cluster local, lu depuis `DATABASE_URL` pour n'avoir qu'une source. */
function resolvePort() {
  const env = { ...readEnvFile(), ...process.env };
  if (!env.DATABASE_URL) {
    fail('DATABASE_URL est absente. Copier le gabarit :  cp .env.example .env');
  }
  return parsePostgresUrl(env.DATABASE_URL, 'DATABASE_URL').port;
}

function pgCtl(args, port) {
  return spawnSync(
    binary('pg_ctl'),
    ['-D', DATA_DIR, '-o', `-p ${port} -k ${SOCKET_DIR}`, '-l', LOG_FILE, ...args],
    { stdio: 'inherit' },
  );
}

function create() {
  if (clusterExists()) {
    console.log(`• cluster déjà présent dans ${DATA_DIR}`);
    return;
  }
  mkdirSync(CLUSTER_DIR, { recursive: true });

  // `trust` à l'initialisation, immédiatement remplacé ci-dessous : initdb
  // exige une méthode, et aucun mot de passe n'existe encore à ce stade.
  execFileSync(
    binary('initdb'),
    [
      '-D',
      DATA_DIR,
      '-U',
      process.env.USER ?? 'postgres',
      '-E',
      'UTF8',
      '--locale=C.UTF-8',
      '-A',
      'trust',
    ],
    { stdio: 'inherit' },
  );

  harden();
  console.log(`✓ cluster créé dans ${DATA_DIR}`);
}

/**
 * Durcit la configuration du cluster neuf :
 *  - socket Unix en authentification par compte système ;
 *  - TCP limité à la boucle locale et exigeant un mot de passe.
 */
function harden() {
  writeFileSync(
    `${DATA_DIR}/pg_hba.conf`,
    [
      '# Instance locale de développement — HR Platform Core',
      '# Socket Unix : authentification par compte système (propriétaire du cluster).',
      'local   all   all                   peer',
      '# TCP sur la boucle locale uniquement, mot de passe exigé (rôle applicatif).',
      'host    all   all   127.0.0.1/32    scram-sha-256',
      'host    all   all   ::1/128         scram-sha-256',
      '',
    ].join('\n'),
  );

  const conf = `${DATA_DIR}/postgresql.conf`;
  const contenu = readFileSync(conf, 'utf8');
  writeFileSync(
    conf,
    /^listen_addresses/m.test(contenu)
      ? contenu.replace(/^listen_addresses.*/m, "listen_addresses = 'localhost'")
      : `${contenu}\nlisten_addresses = 'localhost'\n`,
  );
}

function main() {
  const commande = process.argv[2] ?? 'status';
  const port = resolvePort();

  switch (commande) {
    case 'create':
      create();
      break;

    case 'start':
      if (!clusterExists()) fail('Aucun cluster local. Lancer d’abord : pnpm db:create');
      if (pgCtl(['start'], port).status !== 0) {
        fail(`Démarrage impossible. Journal : ${LOG_FILE}`);
      }
      console.log(`✓ PostgreSQL démarré sur le port ${port} (socket ${SOCKET_DIR})`);
      break;

    case 'stop':
      if (!clusterExists()) fail('Aucun cluster local.');
      pgCtl(['-m', 'fast', 'stop'], port);
      break;

    case 'status': {
      const resultat = spawnSync(binary('pg_isready'), ['-h', SOCKET_DIR, '-p', port], {
        encoding: 'utf8',
      });
      console.log((resultat.stdout ?? '').trim() || 'instance injoignable');
      process.exitCode = resultat.status ?? 1;
      break;
    }

    default:
      fail(`Commande inconnue : « ${commande} ». Attendu : create | start | stop | status.`);
  }
}

main();
