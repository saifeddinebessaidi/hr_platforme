#!/usr/bin/env node
/**
 * Démarrage des deux applications déjà construites (`pnpm build` au préalable).
 * Même mécanique d'arrêt propre que `scripts/dev.mjs`.
 */
import { runAll } from './lib/runner.mjs';

runAll([
  { nom: 'api', filtre: '@hrp/api', script: 'start' },
  { nom: 'web', filtre: '@hrp/web', script: 'start' },
]);
