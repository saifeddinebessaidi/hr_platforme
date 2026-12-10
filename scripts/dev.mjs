#!/usr/bin/env node
/**
 * Démarrage local unique (HRP-009, CA-2).
 *
 * Un seul processus parent lance le web et l'API. Chaque ligne de journal est
 * préfixée par son origine, et `Ctrl+C` arrête proprement les deux — y compris
 * les processus que `pnpm` lance lui-même.
 */
import { runAll } from './lib/runner.mjs';

console.log('Démarrage du web et de l’API. Ctrl+C pour tout arrêter.\n');

runAll([
  { nom: 'api', filtre: '@hrp/api', script: 'dev' },
  { nom: 'web', filtre: '@hrp/web', script: 'dev' },
]);
