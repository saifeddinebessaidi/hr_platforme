#!/usr/bin/env node
/**
 * Commande de vérification avant de clore un ticket (HRP-004, CA-2).
 *
 * Enchaîne lint, vérification de types, tests et couverture. L'échec de
 * n'importe quelle étape fait échouer la commande — et les étapes suivantes
 * s'exécutent quand même, pour donner la liste complète des problèmes en une
 * seule passe plutôt qu'un aller-retour par erreur.
 */
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from './lib/env-file.mjs';

/**
 * Budget de durée de la suite, en minutes (`HRP-100`, `CA-6`).
 *
 * Une suite qui dépasse dix minutes n'est plus lancée avant de clore un
 * ticket — elle est contournée, et c'est la vérification elle-même qu'on
 * perd. Le budget est donc **bloquant**, comme les seuils de couverture :
 * un contrôle qu'on peut ignorer n'en est pas un.
 */
const BUDGET_TESTS_MINUTES = 10;

const ETAPES = [
  { nom: 'Format', commande: ['pnpm', ['run', 'format:check']] },
  { nom: 'Lint', commande: ['pnpm', ['run', 'lint']] },
  { nom: 'Types', commande: ['pnpm', ['run', 'typecheck']] },
  // Avant les tests : il lit des fichiers, ne touche à rien, et répond en une
  // seconde à « un scénario de la documentation a-t-il perdu son test ? »
  { nom: 'Scénarios documentés', commande: ['node', ['scripts/couverture-scenarios.mjs']] },
  // Hors ligne, et bloquante sur une vulnérabilité critique ou haute
  // (`HRP-101`, `CA-8`). `pnpm audit` enverrait l'arbre de dépendances au
  // registre npm, ce que la règle « aucune donnée du projet ne sort du
  // poste » interdit.
  { nom: 'Dépendances', commande: ['node', ['scripts/audit-dependances.mjs']] },
  // `HRP-137` : le registre des traitements rendu depuis le code est à jour,
  // et aucun constat d'intrusion critique, élevé sans décision ou corrigé
  // sans test ne reste au registre. Lecture de fichiers seulement.
  { nom: 'Registre des traitements', commande: ['node', ['scripts/conformite.mjs']] },
  { nom: 'Constats d’intrusion', commande: ['node', ['scripts/constats-intrusion.mjs']] },
  {
    nom: 'Tests et couverture',
    commande: ['pnpm', ['run', 'test:cov']],
    budgetMinutes: BUDGET_TESTS_MINUTES,
  },
];

const resultats = [];

for (const { nom, commande, budgetMinutes } of ETAPES) {
  console.log(`\n\u001b[1m▸ ${nom}\u001b[0m`);
  const [bin, args] = commande;
  const debut = Date.now();
  const { status } = spawnSync(bin, args, { cwd: REPO_ROOT, stdio: 'inherit', shell: false });
  const minutes = (Date.now() - debut) / 60_000;

  const horsBudget = budgetMinutes !== undefined && minutes > budgetMinutes;
  if (horsBudget) {
    console.error(
      `\n✖ ${nom} : ${minutes.toFixed(1)} min, au-delà du budget de ${budgetMinutes} min (CA-6).`,
    );
  }
  resultats.push({ nom, ok: status === 0 && !horsBudget, minutes });
}

console.log('\n\u001b[1mRésumé\u001b[0m');
for (const { nom, ok, minutes } of resultats) {
  const duree = minutes < 1 ? `${(minutes * 60).toFixed(0)} s` : `${minutes.toFixed(1)} min`;
  console.log(`  ${ok ? '\u001b[32m✓\u001b[0m' : '\u001b[31m✖\u001b[0m'} ${nom} — ${duree}`);
}

const echecs = resultats.filter((r) => !r.ok);
if (echecs.length > 0) {
  console.error(`\n✖ ${echecs.length} étape(s) en échec : ${echecs.map((r) => r.nom).join(', ')}`);
  process.exit(1);
}

console.log('\n✓ Tout est au vert.');
