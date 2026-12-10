import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Supprime les bases de la passe (`HRP-100`).
 *
 * Elle ne s'exécute pas quand la passe est tuée — c'est pourquoi `prepare`
 * supprime avant de créer et pourquoi `purge` existe : le nettoyage ne peut
 * pas reposer sur une étape que le gestionnaire de mémoire peut emporter.
 *
 * Un échec de nettoyage **ne fait pas échouer la suite** : une base oubliée
 * est un déchet, pas un résultat de test, et masquer un rapport vert derrière
 * un `DROP DATABASE` malheureux ferait chercher une régression là où il n'y
 * en a pas.
 */
export default async function globalTeardown(): Promise<void> {
  const runId = process.env['HRP_TEST_RUN_ID'];
  const workers = process.env['HRP_TEST_WORKERS'] ?? '1';
  if (runId === undefined) return;

  try {
    execFileSync(
      'node',
      [resolve(__dirname, '../../../scripts/test-db.mjs'), 'drop', runId, workers],
      { stdio: 'inherit' },
    );
  } catch (erreur) {
    console.warn(`Nettoyage des bases de tests incomplet : ${String(erreur)}`);
  }
}
