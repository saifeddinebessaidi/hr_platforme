import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Prépare une base de tests **par travailleur** avant la suite (`HRP-100`).
 *
 * Elle s'exécute une fois, dans le processus principal, **avant** que Jest ne
 * forke ses travailleurs : les variables posées ici sont donc héritées par
 * chacun d'eux, ce qui évite d'avoir à leur transmettre quoi que ce soit.
 *
 * L'identifiant d'exécution est le **PID de la passe**. Il n'a pas à être
 * joli, il a à être unique entre deux passes simultanées — c'est tout ce qui
 * manquait pour qu'une session puisse lancer la suite pendant qu'une autre la
 * lance aussi.
 */
export default async function globalSetup(config: { maxWorkers: number }): Promise<void> {
  const runId = String(process.pid);
  const workers = Math.max(1, config.maxWorkers);

  process.env['HRP_TEST_RUN_ID'] = runId;
  process.env['HRP_TEST_WORKERS'] = String(workers);

  execFileSync(
    'node',
    [resolve(__dirname, '../../../scripts/test-db.mjs'), 'prepare', runId, String(workers)],
    { stdio: 'inherit' },
  );
}
