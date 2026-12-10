#!/usr/bin/env node
/**
 * Registre des constats du test d'intrusion (`HRP-137`, `CA-2` à `CA-4`,
 * `NFR-SEC-04`).
 *
 * La prestation est menée par un tiers, hors du poste ; ce qui revient dans le
 * dépôt est un **registre versionné** (`docs/securite/intrusion/constats.json`),
 * relu comme du code, que ce script confronte aux règles de `lib/constats.mjs`
 * et aux fichiers de test qu'il cite. Il est **bloquant dans `verify`** : une
 * critique ouverte, une élevée sans décision, une acceptation périmée ou une
 * correction sans test font échouer la commande.
 *
 * **Le contrôle s'éprouve lui-même avant de lire le registre.** Un registre
 * vide — l'état d'aujourd'hui — rend le même résultat sous des règles
 * correctes et sous des règles fausses ; chaque passage commence donc par une
 * série de constats fabriqués dont le verdict est connu, et s'arrête si l'un
 * d'eux n'obtient pas le sien (`HRP-074`, `HRP-085`, `HRP-101`).
 *
 * **Aucune prestation n'est un état, pas une faute.** Le script le dit — la
 * condition de mise en production n'est pas tenue — sans échouer : rendre
 * `verify` rouge jusqu'à la prestation l'aurait fait contourner pendant toute
 * la construction.
 *
 * Usage :
 *   node scripts/constats-intrusion.mjs
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './lib/env-file.mjs';
import { SCENARIOS, examinerRegistre, verdictConstat } from './lib/constats.mjs';

const REGISTRE = join(REPO_ROOT, 'docs', 'securite', 'intrusion', 'constats.json');
const PERIMETRE = join(REPO_ROOT, 'docs', 'securite', 'intrusion', 'perimetre.md');

function fail(message) {
  process.stderr.write(`\n✖ ${message}\n\n`);
  process.exit(1);
}

function lireFichier(chemin) {
  try {
    return readFileSync(join(REPO_ROOT, chemin), 'utf8');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Épreuves — le contrôle sur des constats dont le verdict est connu
// ---------------------------------------------------------------------------

const AUJOURDHUI_EPREUVE = '2027-03-01';
const TEST_FABRIQUE = 'fabrique/non-regression.spec.ts';
const contexteEpreuve = {
  aujourdhui: AUJOURDHUI_EPREUVE,
  prestations: new Set(['P1']),
  lireFichier: (chemin) =>
    chemin === TEST_FABRIQUE ? "it('PEN-2027-001 — refusé', () => {})" : null,
};
const base = { id: 'PEN-2027-001', prestation: 'P1', scenario: 'ISOLATION_TENANT' };
const acceptation = {
  par: 'Direction',
  le: '2027-02-01',
  revoirLe: '2027-08-01',
  motif: 'Exploitation exigeant un accès administrateur préalable.',
};
const correction = { ticket: 'HRP-200', livreLe: '2027-02-15', tests: [TEST_FABRIQUE] };

const EPREUVES = [
  [{ ...base, severite: 'critique', statut: 'ouvert' }, 'critique-ouverte'],
  [{ ...base, severite: 'critique', statut: 'accepte', acceptation }, 'critique-ouverte'],
  [{ ...base, severite: 'critique', statut: 'corrige', correction }, null],
  [{ ...base, severite: 'elevee', statut: 'ouvert' }, 'elevee-ouverte'],
  [{ ...base, severite: 'elevee', statut: 'accepte', acceptation }, null],
  [
    {
      ...base,
      severite: 'elevee',
      statut: 'accepte',
      acceptation: { ...acceptation, motif: 'trop court' },
    },
    'acceptation',
  ],
  [
    { ...base, severite: 'elevee', statut: 'accepte', acceptation: { ...acceptation, par: '' } },
    'acceptation',
  ],
  [
    {
      ...base,
      severite: 'elevee',
      statut: 'accepte',
      acceptation: { ...acceptation, revoirLe: '2027-02-20' },
    },
    'acceptation-perimee',
  ],
  [
    {
      ...base,
      severite: 'elevee',
      statut: 'accepte',
      acceptation: { ...acceptation, revoirLe: '2029-02-01' },
    },
    'acceptation',
  ],
  [{ ...base, severite: 'moyenne', statut: 'ouvert' }, null],
  [
    { ...base, severite: 'moyenne', statut: 'corrige', correction: { ...correction, tests: [] } },
    'test-absent',
  ],
  [
    {
      ...base,
      severite: 'faible',
      statut: 'corrige',
      correction: { ...correction, tests: ['absent.spec.ts'] },
    },
    'test-absent',
  ],
  [{ ...base, id: 'PEN-2027-002', severite: 'faible', statut: 'corrige', correction }, 'test-muet'],
  [{ ...base, severite: 'grave', statut: 'ouvert' }, 'forme'],
  [{ ...base, severite: 'moyenne', statut: 'ouvert', scenario: 'DEVINE' }, 'forme'],
  [{ ...base, severite: 'moyenne', statut: 'ouvert', prestation: 'P9' }, 'forme'],
  [{ ...base, id: 'PEN-1', severite: 'moyenne', statut: 'ouvert' }, 'forme'],
];

for (const [constat, attendu] of EPREUVES) {
  const verdict = verdictConstat(constat, contexteEpreuve);
  const obtenu = verdict?.regle ?? null;
  if (obtenu !== attendu) {
    fail(
      `Le contrôle des constats ne se vérifie pas lui-même : ${JSON.stringify(constat)} ` +
        `devait rendre « ${attendu ?? 'en règle'} », il rend « ${obtenu ?? 'en règle'} ».`,
    );
  }
}

// ---------------------------------------------------------------------------
// Le périmètre nomme chaque scénario
// ---------------------------------------------------------------------------

const perimetre = lireFichier(PERIMETRE.slice(REPO_ROOT.length + 1));
if (perimetre === null) fail('docs/securite/intrusion/perimetre.md introuvable.');
const absents = SCENARIOS.filter((s) => !perimetre.includes(`\`${s}\``));
if (absents.length > 0) {
  fail(`Le périmètre ne décrit pas ces scénarios du registre : ${absents.join(', ')}.`);
}

// ---------------------------------------------------------------------------
// Le registre
// ---------------------------------------------------------------------------

let registre;
try {
  registre = JSON.parse(readFileSync(REGISTRE, 'utf8'));
} catch (erreur) {
  fail(`Registre des constats illisible : ${erreur.message}`);
}

const aujourdhui = new Date().toISOString().slice(0, 10);
const { refus, prestationsTerminees, conditionProduction } = examinerRegistre(registre, {
  aujourdhui,
  lireFichier,
});

const constats = registre.constats ?? [];
const parSeverite = Object.groupBy(constats, (c) => c.severite);
console.log(
  `  ${EPREUVES.length} épreuves passées · ${(registre.prestations ?? []).length} prestation(s), ` +
    `${prestationsTerminees} terminée(s) · ${constats.length} constat(s)` +
    (constats.length > 0
      ? ` (${Object.entries(parSeverite)
          .map(([s, l]) => `${s} ${l.length}`)
          .join(', ')})`
      : ''),
);

if (refus.length > 0) {
  for (const r of refus) console.error(`  \u001b[31m✖\u001b[0m ${r.message}`);
  fail(`${refus.length} constat(s) bloquant(s) dans docs/securite/intrusion/constats.json.`);
}

if (!conditionProduction) {
  console.log(
    '  \u001b[33m•\u001b[0m Aucun test d’intrusion terminé : la condition de mise en production ' +
      '(NFR-SEC-04) n’est pas tenue.',
  );
}
console.log('\n✓ Registre des constats en règle.');
