#!/usr/bin/env node
/**
 * Analyse des dépendances, **hors ligne** (`HRP-101`, `CA-2`, `CA-8`).
 *
 * Le ticket demandait `pnpm audit` dans `verify`. Ce n'est pas possible ici,
 * et le dire est la première conclusion de la revue plutôt qu'un détail
 * d'implémentation : `pnpm audit` **envoie l'arbre de dépendances au registre
 * npm**, et la règle permanente du projet — « aucune donnée du projet ne sort
 * du poste » — couvre l'arbre de dépendances autant que le schéma ou un jeu de
 * démonstration. On ne contourne pas une règle de confidentialité pour servir
 * un critère d'acceptation.
 *
 * Le remplacement garde ce qui compte dans `CA-8` — **un contrôle bloquant
 * dans `verify`** — et déplace la connexion au registre hors du poste et hors
 * de la boucle de développement :
 *
 *  • les avis connus vivent dans un fichier **versionné**
 *    (`docs/securite/avis-dependances.json`), relu comme du code ;
 *  • ce script les confronte au verrou `pnpm-lock.yaml`, sans réseau ;
 *  • une vulnérabilité **critique ou haute** sans dérogation écrite fait
 *    échouer la commande.
 *
 * **La fraîcheur du fichier est elle-même une assertion**, et c'est la
 * décision qui porte ce script. Un registre d'avis qu'on ne rafraîchit pas
 * trouve zéro vulnérabilité pour toujours — exactement le contrôle qui passe
 * au vert sans rien vérifier que le projet refuse partout ailleurs
 * (`HRP-074`, `HRP-085`). Passé le délai, le script échoue en demandant une
 * revue, pas une vulnérabilité.
 *
 * Usage :
 *   node scripts/audit-dependances.mjs
 *   node scripts/audit-dependances.mjs --json
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './lib/env-file.mjs';

const VERROU = join(REPO_ROOT, 'pnpm-lock.yaml');
const AVIS = join(REPO_ROOT, 'docs', 'securite', 'avis-dependances.json');

/** Les niveaux qui bloquent. Une **liste**, pas « tout sauf faible ». */
const SEVERITES_BLOQUANTES = new Set(['critique', 'haute']);

/**
 * Au-delà, le registre d'avis est réputé périmé et le contrôle échoue.
 *
 * Quatre-vingt-dix jours : assez long pour ne pas faire du rafraîchissement
 * une corvée hebdomadaire, assez court pour qu'un avis publié avant la recette
 * pilote soit vu. La revue complète, elle, est datée dans
 * `docs/securite/revue-owasp-r1.md`.
 */
const FRAICHEUR_MAX_JOURS = 90;

function fail(message) {
  process.stderr.write(`\n✖ ${message}\n\n`);
  process.exit(1);
}

/**
 * Les paquets du verrou, version comprise.
 *
 * Le verrou est lu **par expression régulière et non par un analyseur YAML** :
 * les clés recherchées ont une forme fixe (`'nom@version':`), et ajouter une
 * dépendance d'analyse YAML à l'outillage de sécurité aurait agrandi la
 * surface qu'il est censé mesurer.
 */
export function paquetsDuVerrou(contenu) {
  const paquets = new Map();

  for (const ligne of contenu.split('\n')) {
    const trouvaille = ligne.match(/^ {2}'?((?:@[^/@]+\/)?[^@'\s]+)@([^':\s(]+)'?(?:\([^)]*\))?:/);
    if (!trouvaille) continue;

    const [, nom, version] = trouvaille;
    if (!paquets.has(nom)) paquets.set(nom, new Set());
    paquets.get(nom).add(version);
  }
  return paquets;
}

/**
 * Compare deux versions sémantiques.
 *
 * Seuls `major.minor.patch` sont comparés : une pré-version (`-rc.1`) est
 * traitée comme sa version de base, ce qui est **conservateur dans le bon
 * sens** — elle sera signalée si la version de base l'est.
 *
 * @returns négatif si `a < b`, zéro si égales, positif si `a > b`.
 */
export function comparerVersions(a, b) {
  const parties = (v) =>
    String(v)
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);

  const [ga, gb] = [parties(a), parties(b)];
  for (let i = 0; i < 3; i += 1) {
    const ecart = (ga[i] ?? 0) - (gb[i] ?? 0);
    if (ecart !== 0) return ecart;
  }
  return 0;
}

/**
 * Une version installée est-elle touchée par un avis ?
 *
 * L'avis décrit l'intervalle à la façon dont les bases publiques le font :
 * « à partir de `introduitDans` (inclus), corrigé dans `corrigeDans`
 * (exclu) ». `introduitDans` est facultatif — beaucoup d'avis ne nomment que
 * la version corrigée.
 */
export function versionTouchee(version, avis) {
  if (avis.corrigeDans && comparerVersions(version, avis.corrigeDans) >= 0) return false;
  if (avis.introduitDans && comparerVersions(version, avis.introduitDans) < 0) return false;
  return true;
}

/** Les constats, avis par avis et version par version. */
export function analyser(paquets, registre, aujourdHui = new Date()) {
  const constats = [];

  for (const avis of registre.avis ?? []) {
    const versions = paquets.get(avis.paquet);
    if (versions === undefined) continue;

    for (const version of versions) {
      if (!versionTouchee(version, avis)) continue;

      const derogation = (registre.derogations ?? []).find((d) => d.paquet === avis.paquet);
      const perimee = derogation !== undefined && new Date(derogation.reexamenLe) < aujourdHui;

      constats.push({
        paquet: avis.paquet,
        version,
        severite: avis.severite,
        reference: avis.reference,
        resume: avis.resume,
        // Une dérogation dont la date de réexamen est passée **ne couvre
        // plus rien** : c'est une décision qui portait sur un moment, pas une
        // dispense perpétuelle.
        couvert: derogation !== undefined && !perimee,
        derogationPerimee: perimee,
      });
    }
  }
  return constats;
}

/** Âge du registre, en jours. */
function ageEnJours(rafraichiLe, aujourdHui) {
  return Math.floor((aujourdHui.getTime() - new Date(rafraichiLe).getTime()) / 86_400_000);
}

/**
 * Le contrôle se vérifie lui-même, à chaque passage.
 *
 * Le registre d'avis est vide aujourd'hui, et un apparieur fautif rendrait
 * alors « zéro vulnérabilité » aussi bien qu'un apparieur correct — les deux
 * résultats sont identiques, et c'est précisément la situation que le projet
 * refuse ailleurs (`HRP-074`, `HRP-085`, `HRP-090`). On lui donne donc un
 * paquet fabriqué, vulnérable et couvert, avant de le lâcher sur le vrai
 * verrou. Le coût est de quelques microsecondes ; le bénéfice est qu'un
 * « rien à signaler » veut dire quelque chose.
 */
function autoVerification() {
  const paquets = new Map([['paquet-fictif', new Set(['1.2.3', '2.0.0'])]]);
  const registre = {
    avis: [
      {
        paquet: 'paquet-fictif',
        severite: 'critique',
        corrigeDans: '2.0.0',
        reference: 'FICTIF-001',
        resume: 'Avis fabriqué pour éprouver l’apparieur.',
      },
    ],
    derogations: [],
  };

  const constats = analyser(paquets, registre, new Date('2026-01-01'));
  const versions = constats.map((c) => c.version);

  // La 1.2.3 est touchée, la 2.0.0 ne l'est pas : si l'une des deux manque,
  // l'apparieur est faux et tout « zéro constat » est sans valeur.
  if (versions.length !== 1 || versions[0] !== '1.2.3') {
    fail(
      `Auto-vérification de l'apparieur en échec : attendu ['1.2.3'], obtenu [${versions.join(', ')}].\n` +
        "Tant qu'elle échoue, le résultat de l'analyse ne veut rien dire.",
    );
  }

  // Et une dérogation périmée ne couvre plus : sans cela, une dérogation
  // écrite une fois dispenserait du paquet pour toujours.
  const perimee = analyser(
    paquets,
    { ...registre, derogations: [{ paquet: 'paquet-fictif', reexamenLe: '2025-01-01' }] },
    new Date('2026-01-01'),
  );
  if (perimee[0]?.couvert !== false) {
    fail('Auto-vérification en échec : une dérogation périmée couvre encore un avis.');
  }
}

function main() {
  const json = process.argv.includes('--json');
  const aujourdHui = new Date();

  autoVerification();

  let registre;
  try {
    registre = JSON.parse(readFileSync(AVIS, 'utf8'));
  } catch (erreur) {
    fail(`Registre d'avis illisible (${AVIS}) : ${String(erreur)}`);
  }

  const paquets = paquetsDuVerrou(readFileSync(VERROU, 'utf8'));
  if (paquets.size < 100) {
    // Garde-fou du garde-fou : un verrou mal lu rendrait zéro paquet, donc
    // zéro vulnérabilité, pour toujours.
    fail(`Seulement ${String(paquets.size)} paquet(s) lus dans pnpm-lock.yaml : lecture suspecte.`);
  }

  const constats = analyser(paquets, registre, aujourdHui);
  const bloquants = constats.filter((c) => SEVERITES_BLOQUANTES.has(c.severite) && !c.couvert);
  const age = ageEnJours(registre.rafraichiLe, aujourdHui);

  if (json) {
    console.log(JSON.stringify({ age, paquets: paquets.size, constats, bloquants }, null, 2));
  } else {
    console.log(
      `${String(paquets.size)} paquets analysés · registre d'avis rafraîchi il y a ${String(age)} jour(s) · ` +
        `${String(constats.length)} constat(s), dont ${String(bloquants.length)} bloquant(s).`,
    );
    for (const c of constats) {
      const etat = c.couvert
        ? 'dérogation'
        : c.derogationPerimee
          ? 'DÉROGATION PÉRIMÉE'
          : 'à traiter';
      console.log(`  [${c.severite}] ${c.paquet}@${c.version} — ${c.reference} (${etat})`);
    }
  }

  if (age > FRAICHEUR_MAX_JOURS) {
    fail(
      `Le registre d'avis date de ${String(age)} jours (budget : ${String(FRAICHEUR_MAX_JOURS)}).\n` +
        'Un registre périmé ne trouve rien, indéfiniment. Rafraîchir docs/securite/avis-dependances.json\n' +
        'puis remettre son champ `rafraichiLe` à jour. Voir docs/securite/revue-owasp-r1.md § A06.',
    );
  }

  if (bloquants.length > 0) {
    fail(
      `${String(bloquants.length)} vulnérabilité(s) critique(s) ou haute(s) sans dérogation écrite.\n` +
        'Mettre à jour le paquet, ou inscrire une dérogation datée dans le registre.',
    );
  }

  console.log('\n✓ Aucune vulnérabilité critique ou haute non justifiée.');
}

if (process.argv[1] && process.argv[1].endsWith('audit-dependances.mjs')) main();
