#!/usr/bin/env node
/**
 * Applique les migrations à **toutes** les bases, puis dit la version de
 * chacune (`HRP-136`, `CA-2`).
 *
 * La base partagée d'abord, puis chaque base dédiée déclarée dans
 * l'environnement (`DATABASE_URL__<CLE>`). Un échec n'arrête pas les autres :
 * une base en retard est refusée par l'application (`CA-3`) et seule
 * l'entreprise qu'elle porte attend ; s'arrêter laisserait en retard toutes
 * celles qui suivent. Le code de sortie, lui, dit l'échec.
 *
 * Usage : `pnpm --filter @hrp/api db:migrate:bases [--etat]`
 *   --etat   n'applique rien, affiche seulement le tableau.
 */
import { execFileSync } from 'node:child_process';
import { maskUrl } from '../../../scripts/lib/env-file.mjs';
import {
  basesDeclarees,
  connecter,
  environnement,
  migrationsAppliquees,
  migrationsDuDepot,
  nomDeBase,
  shared,
} from './lib/bases.mjs';

const env = environnement();
const etatSeulement = process.argv.includes('--etat');
const bases = basesDeclarees(env);
const echecs = [];

if (!etatSeulement) {
  for (const base of bases) {
    console.log(`\n▸ Migration de la base ${nomDeBase(base.cle)} : ${maskUrl(base.url)}`);
    try {
      execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
        stdio: 'inherit',
        // Prisma lit DATABASE_URL : on lui présente cette base, et elle seule.
        env: { ...process.env, DATABASE_URL: base.url },
      });
    } catch {
      echecs.push(nomDeBase(base.cle));
      console.error(`✖ Échec sur la base ${nomDeBase(base.cle)} : elle reste en retard.`);
    }
  }
}

// Le catalogue de permissions est un miroir du code (`HRP-016`) que l'amorçage
// réapplique à la base partagée ; les bases dédiées le reçoivent d'elle. Sans
// cela, la première permission ajoutée après une bascule n'existerait pas dans
// la base dédiée, et l'attribuer à un rôle y violerait une clé étrangère.
if (!etatSeulement && bases.length > 1 && !echecs.includes(nomDeBase(null))) {
  const partagee = await connecter(bases[0].url);
  const catalogue = (
    await partagee.query(`SELECT coalesce(json_agg(p), '[]'::json) AS lignes FROM permission p`)
  ).rows[0].lignes;
  await partagee.end();

  for (const base of bases.slice(1)) {
    if (echecs.includes(nomDeBase(base.cle))) continue;
    try {
      const client = await connecter(base.url);
      try {
        await client.query(
          `INSERT INTO permission (code, domain, label, sensitive, created_at, updated_at)
           SELECT code, domain, label, sensitive, created_at, updated_at
           FROM json_populate_recordset(NULL::permission, $1::json)
           ON CONFLICT (code) DO UPDATE
             SET domain = EXCLUDED.domain, label = EXCLUDED.label,
                 sensitive = EXCLUDED.sensitive, updated_at = EXCLUDED.updated_at`,
          [JSON.stringify(catalogue)],
        );
      } finally {
        await client.end();
      }
      console.log(
        `▸ Catalogue de permissions reporté sur la base ${base.cle} (${catalogue.length}).`,
      );
    } catch (erreur) {
      echecs.push(nomDeBase(base.cle));
      console.error(`✖ Catalogue non reporté sur la base ${base.cle} : ${erreur.message}`);
    }
  }
}

const attendues = migrationsDuDepot();
console.log(`\nVersion attendue : ${attendues.at(-1) ?? '—'} (${attendues.length} migrations)\n`);

const lignes = [];
for (const base of bases) {
  let etat = 'INJOIGNABLE';
  let appliquees = [];
  let manquantes = 0;
  try {
    const client = await connecter(base.url);
    try {
      appliquees = await migrationsAppliquees(client);
    } finally {
      await client.end();
    }
    const comparaison = shared.comparerMigrations(attendues, appliquees);
    etat = comparaison.etat;
    manquantes = comparaison.manquantes.length;
  } catch {
    // Injoignable : l'état le dit.
  }
  if (etat !== 'A_JOUR' && !echecs.includes(nomDeBase(base.cle))) echecs.push(nomDeBase(base.cle));
  lignes.push({
    base: nomDeBase(base.cle),
    etat,
    appliquees: appliquees.length,
    manquantes,
    derniere: [...appliquees].sort().at(-1) ?? '—',
  });
}
console.table(lignes);

if (echecs.length > 0) {
  console.error(
    `\n✖ Bases non à jour : ${echecs.join(', ')}. L'application refusera de les servir.`,
  );
  process.exit(1);
}
console.log('\n✔ Toutes les bases sont à jour.');
