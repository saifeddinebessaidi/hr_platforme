#!/usr/bin/env node
/**
 * Bascule d'une entreprise de la base partagée vers sa base dédiée
 * (`HRP-136`, `CA-4`) — sans perte, avec une interruption annoncée.
 *
 * Usage :
 *   pnpm --filter @hrp/api db:basculer -- --entreprise <slug> --base <cle> \
 *     --motif "<au moins dix caractères>" [--conserver-source] [--oui]
 *
 * Déroulé, et pourquoi dans cet ordre :
 *  1. **Vérifications** — la base dédiée est déclarée, vide de toute
 *     entreprise, et porte exactement les migrations de la partagée : une
 *     copie entre deux schémas différents ne se vérifierait pas.
 *  2. **Gel** — l'entreprise passe `MIGRATING` au registre. C'est
 *     l'interruption annoncée : tout processus la refuse en 503
 *     `entreprise-en-maintenance` dès qu'il a relu le registre, et le script
 *     **attend** ce délai (`ATTENTE_PROPAGATION_MS`, deux fois la fraîcheur
 *     du routeur) avant de copier — sans quoi un processus en retard d'une
 *     lecture écrirait encore dans la base qu'on quitte.
 *  3. **Copie** — un instantané `REPEATABLE READ` de la source, inséré dans
 *     une seule transaction de la destination, table par table dans l'ordre
 *     des clés étrangères. Les déclencheurs **utilisateur** de la destination
 *     sont suspendus le temps de la transaction : ils refuseraient sinon une
 *     histoire déjà écrite (une fiche publiée, une évaluation finalisée) ;
 *     les clés étrangères, elles, restent vérifiées.
 *  4. **Vérification d'intégrité** — par table, le nombre de lignes et une
 *     empreinte de leur contenu, des deux côtés. Un écart annule tout : la
 *     destination est rendue vide et l'entreprise revient `SHARED`.
 *  5. **Bascule** — le registre passe `DEDICATED`.
 *  6. **Purge de la source**, sauf `--conserver-source` : une copie laissée
 *     dans la base partagée n'est plus servie, mais les tâches de fond la
 *     verraient encore et échoueraient sur chacune de ses lignes.
 *
 * Les sessions ne sont **pas** copiées : chacun se reconnecte après la
 * bascule, ce qui fait partie de l'interruption annoncée.
 */
import { setTimeout as attendre } from 'node:timers/promises';
import { maskUrl } from '../../../scripts/lib/env-file.mjs';
import {
  connecter,
  environnement,
  migrationsAppliquees,
  migrationsDuDepot,
  shared,
} from './lib/bases.mjs';

/** Deux fois `FRAICHEUR_REGISTRE_MS` (15 s, `routeur-bases.ts`), plus une marge. */
const ATTENTE_PROPAGATION_MS = 2 * 15_000 + 5_000;

/** Même longueur que les motifs de la console (`HRP-021`). */
const MOTIF_MIN = 10;

/**
 * Tables sans `tenant_id`, chacune avec sa décision. Une table qui n'y figure
 * pas **arrête** la bascule : une table ajoutée demain doit être décidée, pas
 * copiée — ou oubliée — par défaut (`HRP-080`, une liste et non une négation).
 */
const TABLES_SANS_ENTREPRISE = {
  _prisma_migrations: { copie: 'ignorer', raison: 'appliquée par migrate deploy' },
  tenant: { copie: 'entreprise', raison: 'la ligne de l’entreprise elle-même' },
  permission: { copie: 'catalogue', raison: 'catalogue commun, cible de clés étrangères' },
  mfa_backup_code: { copie: 'comptes', raison: 'codes de secours des comptes de l’entreprise' },
  session: { copie: 'ignorer', raison: 'chacun se reconnecte après la bascule' },
  mfa_challenge: { copie: 'ignorer', raison: 'épreuve éphémère' },
  password_reset_token: { copie: 'ignorer', raison: 'jeton éphémère' },
  seed_run: { copie: 'ignorer', raison: 'trace d’amorçage de la plateforme' },
};

/** Tables dont les lignes de l'entreprise se purgent avec les comptes, sans être copiées. */
const PURGEES_AVEC_LES_COMPTES = ['session', 'mfa_challenge', 'password_reset_token'];

// ---------------------------------------------------------------------------

function argument(nom) {
  const i = process.argv.indexOf(`--${nom}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

function arreter(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const slug = argument('entreprise');
const cle = argument('base');
const motif = argument('motif')?.trim();
const conserverSource = process.argv.includes('--conserver-source');
const confirme = process.argv.includes('--oui');

if (!slug || !cle) arreter('Usage : --entreprise <slug> --base <cle> --motif "<motif>"');
if (!shared.CLE_BASE_PATTERN.test(cle)) arreter(`Clé de base invalide : « ${cle} ».`);
if (!motif || motif.length < MOTIF_MIN) {
  arreter(`Un motif d’au moins ${MOTIF_MIN} caractères est exigé : il part au journal.`);
}

const env = environnement();
const urlDestination = env[shared.variableDeLaBase(cle)];
if (!urlDestination)
  arreter(`Base « ${cle} » non déclarée : ${shared.variableDeLaBase(cle)} est vide.`);
if (urlDestination === env.DATABASE_URL) arreter('La base dédiée désigne la base partagée.');

const source = await connecter(env.DATABASE_URL);
const destination = await connecter(urlDestination);

// --- 1. Vérifications ------------------------------------------------------

const entreprise = (
  await source.query(`SELECT id, name, hosting_mode, database_key FROM tenant WHERE slug = $1`, [
    slug,
  ])
).rows[0];
if (!entreprise) arreter(`Entreprise « ${slug} » introuvable.`);
if (entreprise.hosting_mode !== 'SHARED') {
  arreter(
    `L’entreprise est déjà en mode ${entreprise.hosting_mode} (base ${entreprise.database_key}).`,
  );
}

const attendues = migrationsDuDepot();
const [cote1, cote2] = [
  await migrationsAppliquees(source),
  await migrationsAppliquees(destination),
];
for (const [nom, appliquees] of [
  ['partagée', cote1],
  [cle, cote2],
]) {
  const comparaison = shared.comparerMigrations(attendues, appliquees);
  if (comparaison.etat !== 'A_JOUR') {
    arreter(
      `La base ${nom} n’est pas à jour (${comparaison.etat}) : lancer db:migrate:bases d’abord.`,
    );
  }
}

const occupee = (await destination.query(`SELECT count(*)::int AS n FROM tenant`)).rows[0].n;
if (occupee > 0) {
  arreter(
    `La base « ${cle} » porte déjà ${occupee} entreprise(s) : une base dédiée n’en porte qu’une.`,
  );
}

const { tables: plan, purge: ordrePurge } = await planDeCopie(source);

console.log(
  `\nBascule de « ${entreprise.name} » (${slug}) vers la base « ${cle} » — ${maskUrl(urlDestination)}`,
);
console.log(`${plan.length} tables à copier.`);
console.log(
  `Interruption annoncée : l’entreprise sera refusée (503) dès le gel, pendant la copie et la vérification.`,
);
if (!confirme) {
  console.log('\nRelancer avec --oui pour exécuter.\n');
  await Promise.all([source.end(), destination.end()]);
  process.exit(0);
}

// --- 2. Gel ----------------------------------------------------------------

await changerMode(source, entreprise.id, 'SHARED', 'MIGRATING', cle, motif);
console.log(`\n▸ Gel posé. Attente de propagation : ${ATTENTE_PROPAGATION_MS / 1000} s.`);
await attendre(ATTENTE_PROPAGATION_MS);

// --- 3 et 4. Copie et vérification -----------------------------------------

try {
  await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await destination.query('BEGIN');

  for (const table of plan) {
    await destination.query(`ALTER TABLE ${ident(table.nom)} DISABLE TRIGGER USER`);
  }

  // Les clés étrangères de la base dédiée sont **différées** le temps de la
  // transaction : des tables se citent en boucle (un département cite son
  // responsable, qui cite son département), et aucun ordre d'insertion ne les
  // satisferait. Elles sont vérifiées toutes avant la validation, puis
  // rendues à leur forme — rien ne sort de la transaction différé.
  const cles = (
    await destination.query(
      `SELECT conrelid::regclass::text AS t, conname AS c FROM pg_constraint
       WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND NOT condeferrable`,
    )
  ).rows;
  for (const { t, c } of cles) {
    await destination.query(
      `ALTER TABLE ${t} ALTER CONSTRAINT ${ident(c)} DEFERRABLE INITIALLY DEFERRED`,
    );
  }
  await destination.query('SET CONSTRAINTS ALL DEFERRED');

  for (const table of plan) {
    const lignes = (
      await source.query(
        `SELECT coalesce(json_agg(t), '[]'::json) AS lignes FROM ${ident(table.nom)} t WHERE ${table.filtre}`,
        table.parametres(entreprise.id),
      )
    ).rows[0].lignes;
    if (lignes.length === 0) continue;

    const colonnes = table.colonnes.map(ident).join(', ');
    await destination.query(
      `INSERT INTO ${ident(table.nom)} (${colonnes})
       SELECT ${colonnes} FROM json_populate_recordset(NULL::${ident(table.nom)}, $1::json)
       ${table.copie === 'catalogue' ? 'ON CONFLICT DO NOTHING' : ''}`,
      [JSON.stringify(lignes)],
    );
    console.log(`  ${table.nom} : ${lignes.length}`);
  }

  // Toutes les clés vérifiées maintenant : une ligne qui cite ce qui n'a pas
  // été copié échoue ici, avant toute validation.
  await destination.query('SET CONSTRAINTS ALL IMMEDIATE');
  for (const { t, c } of cles) {
    await destination.query(`ALTER TABLE ${t} ALTER CONSTRAINT ${ident(c)} NOT DEFERRABLE`);
  }
  for (const table of plan) {
    await destination.query(`ALTER TABLE ${ident(table.nom)} ENABLE TRIGGER USER`);
  }

  const ecarts = [];
  for (const table of plan) {
    const [a, b] = await Promise.all([
      empreinte(source, table, entreprise.id),
      empreinte(destination, table, entreprise.id),
    ]);
    if (a.n !== b.n || a.empreinte !== b.empreinte) ecarts.push(`${table.nom} (${a.n} → ${b.n})`);
  }
  if (ecarts.length > 0) throw new Error(`Intégrité non vérifiée : ${ecarts.join(', ')}`);

  await destination.query('COMMIT');
  await source.query('COMMIT');

  // L'instantané a été pris après le gel : la copie de la ligne d'entreprise
  // dit `MIGRATING`. Dans la base dédiée elle n'est lue par aucun routeur —
  // le registre est dans la partagée —, mais une copie qui contredit le
  // registre est une question qu'on se posera en la relisant.
  await destination.query(`UPDATE tenant SET hosting_mode = 'DEDICATED' WHERE id = $1`, [
    entreprise.id,
  ]);
  console.log('\n▸ Copie vérifiée : nombres et empreintes identiques sur toutes les tables.');
} catch (erreur) {
  await destination.query('ROLLBACK').catch(() => undefined);
  await source.query('ROLLBACK').catch(() => undefined);
  await changerMode(
    source,
    entreprise.id,
    'MIGRATING',
    'SHARED',
    null,
    `Bascule abandonnée : ${erreur.message}`.slice(0, 500),
  );
  await Promise.all([source.end(), destination.end()]);
  arreter(
    `${erreur.message}\nLa base dédiée est restée vide ; l’entreprise est de nouveau servie par la base partagée.`,
  );
}

// --- 5. Bascule ------------------------------------------------------------

await changerMode(source, entreprise.id, 'MIGRATING', 'DEDICATED', cle, motif);
console.log(
  `▸ L’entreprise est servie par la base « ${cle} » dès la prochaine lecture du registre.`,
);

// --- 6. Purge de la source -------------------------------------------------

if (conserverSource) {
  console.log(
    '▸ Source conservée (--conserver-source) : à purger avant que les tâches de fond n’y butent.',
  );
} else {
  try {
    await source.query('BEGIN');
    const aPurger = ordrePurge
      .filter((table) => table.copie !== 'catalogue' && table.nom !== 'tenant')
      .map((table) => ({ ...table }));
    for (const nom of PURGEES_AVEC_LES_COMPTES) {
      aPurger.unshift({
        nom,
        filtre: `user_id IN (SELECT id FROM app_user WHERE tenant_id = $1)`,
        parametres: (id) => [id],
      });
    }
    // Verrou bref sur chaque table, déclencheurs rétablis avant la validation :
    // aucune autre transaction ne les voit jamais suspendus.
    // Les changements de mode restent au registre : ils sont l'histoire de
    // l'hébergement, et la base partagée est l'endroit où on la cherche.
    for (const table of aPurger) {
      if (table.nom === 'journal_audit') {
        table.filtre = `tenant_id = $1 AND action <> 'changer_hebergement'`;
      }
    }
    for (const table of aPurger)
      await source.query(`ALTER TABLE ${ident(table.nom)} DISABLE TRIGGER USER`);
    for (const table of aPurger) {
      await source.query(
        `DELETE FROM ${ident(table.nom)} WHERE ${table.filtre}`,
        table.parametres(entreprise.id),
      );
    }
    for (const table of aPurger)
      await source.query(`ALTER TABLE ${ident(table.nom)} ENABLE TRIGGER USER`);
    await source.query('COMMIT');
    console.log('▸ Source purgée : la ligne du registre reste seule dans la base partagée.');
  } catch (erreur) {
    await source.query('ROLLBACK').catch(() => undefined);
    console.error(
      `⚠ Purge de la source non faite (${erreur.message}) : la bascule reste valide, la copie partagée est à purger.`,
    );
  }
}

await Promise.all([source.end(), destination.end()]);
console.log('\n✔ Bascule terminée.\n');

// ---------------------------------------------------------------------------

function ident(nom) {
  return `"${nom.replaceAll('"', '""')}"`;
}

/**
 * Change le mode au registre et le consigne, dans une transaction.
 *
 * Le passage est **conditionné au mode de départ** (`HRP-062`) : deux bascules
 * lancées en même temps ne gèlent pas deux fois la même entreprise. L'entrée
 * d'audit appartient à l'entreprise et n'a pas d'acteur — c'est un geste
 * d'exploitation, le motif dit pourquoi.
 */
async function changerMode(client, id, depuis, vers, base, raison) {
  await client.query('BEGIN');
  try {
    const { rowCount } = await client.query(
      `UPDATE tenant SET hosting_mode = $3, database_key = $4, hosting_changed_at = now()
       WHERE id = $1 AND hosting_mode = $2`,
      [id, depuis, vers, base],
    );
    if (rowCount !== 1)
      throw new Error(`Le mode n’était plus ${depuis} : une autre bascule est en cours.`);
    await client.query(
      `INSERT INTO journal_audit (id, tenant_id, occurred_at, resource_type, resource_id, action, before, after, reason)
       VALUES (gen_random_uuid(), $1::uuid, now(), 'entreprise', $1::text, 'changer_hebergement', $2, $3, $4)`,
      [id, JSON.stringify({ mode: depuis }), JSON.stringify({ mode: vers, base }), raison],
    );
    await client.query('COMMIT');
  } catch (erreur) {
    await client.query('ROLLBACK');
    arreter(erreur.message);
  }
}

/** Tables à copier, leur filtre et leurs colonnes, dans l'ordre des clés étrangères. */
async function planDeCopie(client) {
  const tables = (
    await client.query(
      `SELECT c.relname AS nom,
              array_agg(a.attname::text ORDER BY a.attnum) FILTER (WHERE a.attgenerated = '') AS colonnes,
              bool_or(a.attname = 'tenant_id') AS porte_entreprise
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       WHERE c.relkind = 'r'
       GROUP BY c.relname`,
    )
  ).rows;

  const retenues = new Map();
  for (const table of tables) {
    const decision = TABLES_SANS_ENTREPRISE[table.nom];
    let copie;
    if (decision) copie = decision.copie;
    else if (table.porte_entreprise) copie = 'lignes';
    else
      arreter(
        `Table « ${table.nom} » sans tenant_id et sans décision : à déclarer dans TABLES_SANS_ENTREPRISE.`,
      );
    if (copie === 'ignorer') continue;

    const filtres = {
      lignes: ['tenant_id = $1', (id) => [id]],
      entreprise: ['id = $1', (id) => [id]],
      catalogue: ['TRUE', () => []],
      comptes: ['user_id IN (SELECT id FROM app_user WHERE tenant_id = $1)', (id) => [id]],
    };
    const [filtre, parametres] = filtres[copie];
    retenues.set(table.nom, {
      nom: table.nom,
      colonnes: table.colonnes,
      copie,
      filtre,
      parametres,
    });
  }

  // Ordre de **purge** : une ligne se supprime avant celle qu'elle cite.
  // Toutes les clés comptent d'abord ; s'il y a un cycle (un département cite
  // son responsable, qui cite son département), on ne garde que les clés
  // `RESTRICT`, les seules qui refusent une suppression — `SET NULL` et
  // `CASCADE` se résolvent d'elles-mêmes. Un cycle de `RESTRICT` arrête.
  //
  // La **copie**, elle, n'a pas d'ordre : les clés de la base dédiée sont
  // différées le temps de la transaction (voir plus haut).
  const liens = (
    await client.query(
      `SELECT conrelid::regclass::text AS de, confrelid::regclass::text AS vers,
              confdeltype = 'r' AS restrictive
       FROM pg_constraint WHERE contype = 'f' AND conrelid <> confrelid`,
    )
  ).rows.map((lien) => ({
    de: lien.de.replaceAll('"', ''),
    vers: lien.vers.replaceAll('"', ''),
    restrictive: lien.restrictive,
  }));

  const tablesRetenues = [...retenues.keys()].sort();
  const ordrePurge =
    ordreDeSuppression(tablesRetenues, liens) ??
    ordreDeSuppression(
      tablesRetenues,
      liens.filter((lien) => lien.restrictive),
    );
  if (!ordrePurge)
    arreter('Cycle de clés RESTRICT entre tables : la purge ne saurait pas les ordonner.');

  return {
    tables: tablesRetenues.map((nom) => retenues.get(nom)),
    purge: ordrePurge.map((nom) => retenues.get(nom)),
  };
}

/**
 * Tables dans un ordre où chacune passe **avant** celles qu'elle cite, ou
 * `null` s'il y a un cycle.
 */
function ordreDeSuppression(noms, liens) {
  const citees = new Map(noms.map((nom) => [nom, new Set()]));
  for (const { de, vers } of liens) {
    if (citees.has(de) && citees.has(vers)) citees.get(de).add(vers);
  }
  // Supprimable : plus aucune table restante ne la cite.
  const ordre = [];
  const restantes = new Set(noms);
  while (restantes.size > 0) {
    const pretes = [...restantes]
      .filter((nom) => ![...restantes].some((autre) => autre !== nom && citees.get(autre).has(nom)))
      .sort();
    if (pretes.length === 0) return null;
    for (const nom of pretes) {
      restantes.delete(nom);
      ordre.push(nom);
    }
  }
  return ordre;
}

/**
 * Nombre de lignes et empreinte de leur contenu.
 *
 * L'empreinte est prise sur la **forme texte de la ligne entière**, triée :
 * l'ordre physique diffère d'une base à l'autre, le contenu ne doit pas. Les
 * deux bases portant les mêmes migrations, les colonnes sont dans le même
 * ordre et la comparaison a un sens.
 */
async function empreinte(client, table, id) {
  const { rows } = await client.query(
    `SELECT count(*)::int AS n,
            md5(coalesce(string_agg(md5(t::text), '' ORDER BY md5(t::text)), '')) AS empreinte
     FROM ${ident(table.nom)} t WHERE ${table.filtre}`,
    table.parametres(id),
  );
  return rows[0];
}
