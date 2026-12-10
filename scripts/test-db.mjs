#!/usr/bin/env node
/**
 * Bases de tests jetables, une par travailleur et par exécution (`HRP-100`).
 *
 * Jusqu'ici toute la suite d'intégration partageait `hrp_test`, ce qui imposait
 * `maxWorkers: 1` et rendait la suite **inexécutable à deux** : deux passes
 * simultanées se vidaient mutuellement les tables, et les échecs qui en
 * résultaient — clé étrangère violée, ligne attendue absente — ressemblaient à
 * des régressions sans en être. `CA-7` demande qu'un test instable soit corrigé
 * et non toléré ; l'instabilité n'était pas dans les tests, elle était dans la
 * base unique.
 *
 * Le remède tient en trois décisions.
 *
 * **`hrp_test` devient un gabarit, plus une base de travail.** On y applique
 * les migrations, et c'est tout : aucune suite ne s'y connecte. Chaque base de
 * travail en est une copie par `CREATE DATABASE … TEMPLATE`, que PostgreSQL
 * fait par copie de fichiers — quelques centaines de millisecondes, là où
 * rejouer soixante migrations en prendrait des dizaines par travailleur.
 *
 * **Le nom porte l'exécution *et* le travailleur.** L'exécution isole deux
 * sessions l'une de l'autre, le travailleur autorise le parallélisme (`CA-6`) :
 * les deux sont nécessaires, et une seule des deux aurait laissé l'autre
 * panne en place.
 *
 * **Le nettoyage est au démarrage autant qu'à la fin.** Un `teardown` ne
 * s'exécute pas quand la passe est tuée — c'est exactement ce qui est arrivé
 * à une passe emportée par le gestionnaire de mémoire. `prepare` supprime donc
 * d'abord les bases de son propre identifiant, et `purge` balaie celles qu'une
 * passe morte a laissées derrière elle.
 *
 * Usage :
 *   node scripts/test-db.mjs prepare <runId> <workers>
 *   node scripts/test-db.mjs drop    <runId> <workers>
 *   node scripts/test-db.mjs purge
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { maskUrl, parsePostgresUrl, readEnvFile } from './lib/env-file.mjs';
import { adminConnection } from './lib/local-cluster.mjs';

// `@hrp/shared` est une dépendance de l'API, pas de la racine : on résout
// depuis `apps/api`, là où le lien du monorepo existe.
const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { assertTestDatabase } = require('@hrp/shared');

/**
 * Préfixe commun à toutes les bases jetables.
 *
 * Il sert à deux choses et c'est pourquoi il est unique : nommer celles qu'on
 * crée, et reconnaître celles qu'on peut supprimer. Deux constantes auraient
 * fini par ne pas désigner le même ensemble, et c'est la purge qui aurait eu
 * tort — en silence.
 */
const PREFIXE = 'hrp_test_run';

function fail(message) {
  process.stderr.write(`\n✖ ${message}\n\n`);
  process.exit(1);
}

/**
 * Le gabarit, garde-fou compris.
 *
 * `assertTestDatabase` reste le seul juge de « ceci n'est pas la base de
 * développement » (`HRP-002`) : ce script crée et **supprime** des bases, il
 * est le dernier endroit où contourner cette vérification.
 */
function gabarit() {
  const env = { ...readEnvFile(), ...process.env };
  try {
    return assertTestDatabase(env.DATABASE_URL, env.DATABASE_URL_TEST);
  } catch (error) {
    fail(error.message);
  }
}

/**
 * Un identifiant SQL **validé, jamais échappé**.
 *
 * Les noms sont composés ici à partir de nombres ; en exiger la forme plutôt
 * que de les citer ferme l'injection par construction au lieu de la filtrer
 * (`HRP-042`, même arbitrage sur le CSV).
 */
function identifiant(nom) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(nom)) fail(`Nom de base inattendu : ${nom}`);
  return nom;
}

/** Le numéro d'une passe ou d'un travailleur : des chiffres, rien d'autre. */
function nombre(valeur, label) {
  if (!/^[0-9]{1,12}$/.test(String(valeur ?? ''))) fail(`${label} doit être un nombre.`);
  return String(valeur);
}

/** Le nom de la base d'un travailleur pour une exécution donnée. */
export function nomBase(runId, worker) {
  return identifiant(`${PREFIXE}${nombre(runId, 'runId')}_w${nombre(worker, 'worker')}`);
}

function psql(sql, { port, database = 'postgres' }) {
  try {
    return execFileSync(
      'psql',
      [
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        ...adminConnection(port),
        '-d',
        database,
        '-c',
        sql,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
  } catch (error) {
    const detail = (error.stderr ?? error.message ?? '').toString().trim();
    fail(['Connexion superutilisateur à PostgreSQL impossible.', detail].join('\n'));
  }
}

/**
 * Supprime une base, qu'elle existe ou non.
 *
 * `WITH (FORCE)` ferme les connexions restantes : sans lui, une base dont un
 * client Prisma n'a pas fini de se détacher refuserait d'être supprimée, et la
 * passe suivante repartirait d'une copie périmée.
 */
function supprimer(nom, port) {
  psql(`DROP DATABASE IF EXISTS ${identifiant(nom)} WITH (FORCE)`, { port });
}

function creerDepuisGabarit(nom, modele, port, proprietaire) {
  psql(
    `CREATE DATABASE ${identifiant(nom)} TEMPLATE ${identifiant(modele)} OWNER ${identifiant(proprietaire)}`,
    { port },
  );
}

/** Applique les migrations au **gabarit**, et à lui seul. */
function migrerLeGabarit(url) {
  console.log(`Migration du gabarit de tests : ${maskUrl(url)}`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    stdio: 'inherit',
    // `fileURLToPath` et non `.pathname` : le dépôt vit sous un chemin qui
    // contient une espace, que l'URL encode et que `cwd` ne décoderait pas.
    cwd: fileURLToPath(new URL('../apps/api/', import.meta.url)),
    env: { ...process.env, DATABASE_URL: url },
  });
}

function prepare(runId, workers) {
  const url = gabarit();
  const { port, database, user } = parsePostgresUrl(url, 'DATABASE_URL_TEST');

  migrerLeGabarit(url);

  for (let w = 1; w <= Number(workers); w += 1) {
    const nom = nomBase(runId, w);
    // D'abord supprimer : une passe tuée laisse sa base derrière elle, et
    // repartir d'une copie à moitié vidée est pire que de ne rien isoler.
    supprimer(nom, port);
    creerDepuisGabarit(nom, database, port, user);
  }
}

function drop(runId, workers) {
  const { port } = parsePostgresUrl(gabarit(), 'DATABASE_URL_TEST');
  for (let w = 1; w <= Number(workers); w += 1) supprimer(nomBase(runId, w), port);
}

/**
 * Supprime les bases qu'aucune passe vivante ne réclame plus.
 *
 * Le critère est l'**absence de connexion**, pas l'âge : une base née il y a
 * deux heures sous une passe encore en cours ne doit pas disparaître sous
 * elle, et une base abandonnée il y a dix secondes n'a aucune raison de
 * survivre.
 */
function purge() {
  const { port } = parsePostgresUrl(gabarit(), 'DATABASE_URL_TEST');
  const sortie = psql(
    `SELECT d.datname FROM pg_database d
      WHERE d.datname LIKE '${PREFIXE}%'
        AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datname = d.datname)`,
    { port },
  );

  const bases = sortie.split('\n').filter((ligne) => ligne.trim().length > 0);
  for (const base of bases) supprimer(base.trim(), port);
  console.log(`${bases.length} base(s) de tests abandonnée(s) supprimée(s).`);
}

const [commande, ...args] = process.argv.slice(2);

if (commande === 'prepare') prepare(args[0], args[1] ?? 1);
else if (commande === 'drop') drop(args[0], args[1] ?? 1);
else if (commande === 'purge') purge();
else fail('Usage : test-db.mjs prepare|drop <runId> <workers>  |  test-db.mjs purge');
