/**
 * Garde-fou base de tests / base de développement (HRP-002, CA-3).
 *
 * Sans lui, la suite d'intégration efface le jeu de démonstration à chaque
 * exécution. Le contrôle est volontairement placé ici, dans le paquet partagé :
 * il est appelé par la configuration Jest, par le script de migration de test
 * et par le lanceur de tests du web.
 */

export class TestDatabaseGuardError extends Error {
  constructor(message: string) {
    super(`Garde-fou base de tests : ${message}`);
    this.name = 'TestDatabaseGuardError';
  }
}

interface DatabaseTarget {
  host: string;
  port: string;
  database: string;
}

function describe(url: string, label: string): DatabaseTarget {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new TestDatabaseGuardError(`${label} n'est pas une URL valide.`);
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!database) {
    throw new TestDatabaseGuardError(`${label} ne nomme aucune base de données.`);
  }
  return { host: parsed.hostname || 'localhost', port: parsed.port || '5432', database };
}

/**
 * Vérifie que la base de tests est bien distincte de la base de développement.
 * Lève si `DATABASE_URL_TEST` est absente, invalide, ou désigne la même base
 * que `DATABASE_URL` sur la même instance.
 *
 * @returns l'URL de test validée, à poser dans `DATABASE_URL` pour la suite.
 */
export function assertTestDatabase(
  databaseUrl: string | undefined,
  testDatabaseUrl: string | undefined,
): string {
  if (!testDatabaseUrl) {
    throw new TestDatabaseGuardError(
      'DATABASE_URL_TEST est absente. Les tests refusent de démarrer sans base dédiée.',
    );
  }
  const test = describe(testDatabaseUrl, 'DATABASE_URL_TEST');

  if (databaseUrl) {
    const dev = describe(databaseUrl, 'DATABASE_URL');
    if (dev.host === test.host && dev.port === test.port && dev.database === test.database) {
      throw new TestDatabaseGuardError(
        `DATABASE_URL_TEST désigne la même base que DATABASE_URL (${test.database}). ` +
          'Les tests effaceraient les données de développement.',
      );
    }
  }

  return testDatabaseUrl;
}
