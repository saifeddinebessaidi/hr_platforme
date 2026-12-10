#!/usr/bin/env node
/**
 * Registre des traitements — rendu et contrôle (`HRP-137`, `CA-5`, `CA-6`).
 *
 * La déclaration vit dans `packages/shared/src/conformite/` ; ce script rend
 * `docs/conformite/registre-traitements.md` depuis elle et, sans option,
 * **vérifie** que le document versionné est celui que le code produirait.
 *
 * Deux causes d'échec, et deux seulement :
 *  • le document ne correspond plus à la déclaration — on a changé un
 *    traitement, un sous-traitant ou une durée sans régénérer ;
 *  • une anomalie **bloquante** — un sous-traitant en service sans contrat ni
 *    région, une catégorie de rétention qu'aucun traitement ne cite.
 * Les points « à documenter » sont affichés sans faire échouer : ils décrivent
 * un travail à venir, pas une faute (`HRP-079`, même arbitrage).
 *
 * La déclaration est en TypeScript : elle est chargée par `tsx`, déjà présent
 * pour le seed, plutôt que par le paquet compilé — un `dist` périmé aurait
 * fait vérifier le document contre une version ancienne du registre.
 *
 * Usage :
 *   pnpm conformite               # contrôle
 *   pnpm conformite -- --ecrire   # régénère le document
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { REPO_ROOT } from './lib/env-file.mjs';

const DOCUMENT = join(REPO_ROOT, 'docs', 'conformite', 'registre-traitements.md');
const SOURCE = join(REPO_ROOT, 'packages', 'shared', 'src', 'conformite', 'registre.ts');

const requireApi = createRequire(join(REPO_ROOT, 'apps', 'api', 'package.json'));
const { require: requireTs } = requireApi('tsx/cjs/api');
const { rendreRegistre, anomaliesRegistre } = requireTs(SOURCE, import.meta.url);

const attendu = `${rendreRegistre()}\n`;
const ecrire = process.argv.includes('--ecrire');

if (ecrire) {
  mkdirSync(dirname(DOCUMENT), { recursive: true });
  writeFileSync(DOCUMENT, attendu);
  console.log(`✓ ${DOCUMENT.slice(REPO_ROOT.length + 1)} régénéré.`);
}

function lireDocument() {
  try {
    return readFileSync(DOCUMENT, 'utf8');
  } catch {
    return null;
  }
}
const actuel = lireDocument();

const anomalies = anomaliesRegistre();
const bloquantes = anomalies.filter((a) => a.niveau === 'BLOQUANT');

for (const anomalie of anomalies) {
  const marque = anomalie.niveau === 'BLOQUANT' ? '\u001b[31m✖\u001b[0m' : '\u001b[33m•\u001b[0m';
  console.log(`  ${marque} ${anomalie.message}`);
}

let echec = false;
if (actuel !== attendu) {
  console.error(
    '\n✖ docs/conformite/registre-traitements.md ne correspond plus à la déclaration ' +
      '(packages/shared/src/conformite/). Régénérer : pnpm conformite -- --ecrire',
  );
  echec = true;
}
if (bloquantes.length > 0) {
  console.error(`\n✖ ${bloquantes.length} anomalie(s) bloquante(s) dans le registre.`);
  echec = true;
}

if (echec) process.exit(1);
console.log(
  `\n✓ Registre à jour — ${anomalies.length - bloquantes.length} point(s) à documenter, aucun bloquant.`,
);
