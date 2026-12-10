import type { z } from 'zod';
import { SECRET_ENV_KEYS } from './env.schema';

/**
 * Erreur de configuration : liste les variables fautives et la contrainte
 * violée. N'expose jamais la valeur reçue — une URL de connexion contient un
 * mot de passe (CA-4).
 */
export class EnvValidationError extends Error {
  public readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(
      [
        'Configuration invalide — démarrage interrompu.',
        ...issues.map((issue) => `  • ${issue}`),
        '',
        'Renseignez les variables manquantes dans .env (gabarit : .env.example).',
      ].join('\n'),
    );
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const key = issue.path.join('.') || '(racine)';
  if (issue.code === 'invalid_type' && issue.input === undefined) {
    return `${key} : variable obligatoire absente`;
  }
  return `${key} : ${issue.message}`;
}

/**
 * Valide `source` contre `schema` et renvoie la configuration typée.
 * En cas d'échec, lève une `EnvValidationError` immédiatement : l'application
 * ne doit jamais découvrir une variable manquante plus tard, à l'exécution.
 */
export function loadEnv<TSchema extends z.ZodType>(
  schema: TSchema,
  source: Record<string, string | undefined> = process.env,
): z.infer<TSchema> {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(result.error.issues.map(describeIssue));
  }
  return result.data as z.infer<TSchema>;
}

/**
 * Copie de la configuration propre à la journalisation : les valeurs secrètes
 * sont remplacées par un marqueur.
 */
export function redactEnv(env: Record<string, unknown>): Record<string, unknown> {
  const secrets = new Set<string>(SECRET_ENV_KEYS);
  return Object.fromEntries(
    Object.entries(env).map(([key, value]) => [key, secrets.has(key) ? '[masqué]' : value]),
  );
}
