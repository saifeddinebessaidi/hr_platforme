import { currentAuthzScope } from '../authz/authz-context';
import { SCOPED_MODELS, whereDePortee } from '../authz/scope-condition';
import { applyAuthzScope } from './authz-scope';

/**
 * Extension Prisma de portée d'autorisation (HRP-017).
 *
 * Elle s'exécute **après** l'isolation tenant, et les deux répondent à des
 * questions distinctes : l'isolation à « quelle entreprise », celle-ci à
 * « quelles lignes de cette entreprise ». Aucune ne remplace l'autre — un
 * manager de l'entreprise A reste un manager, même filtré sur A.
 *
 * Deux conditions pour qu'elle agisse, et le défaut de l'une suffit à la faire
 * passer son tour :
 *
 *  • une portée d'autorisation est ouverte — c'est la garde qui l'ouvre, donc
 *    une requête HTTP autorisée ; l'amorçage et les travailleurs n'en ont pas ;
 *  • le modèle figure dans `SCOPED_MODELS` — les tables du socle (comptes,
 *    sessions, rôles) n'y figurent pas : elles relèvent de la permission, pas
 *    du périmètre de données.
 */
export function createAuthzHook() {
  return async function allOperations({
    model,
    operation,
    args,
    query,
  }: {
    model: string;
    operation: string;
    args: unknown;
    query: (args: unknown) => Promise<unknown>;
  }): Promise<unknown> {
    const portee = currentAuthzScope();
    const mapping = SCOPED_MODELS[model];

    if (!portee || !mapping) {
      return query(args);
    }

    const fragment = await whereDePortee(portee.condition, mapping);
    const { args: argsFiltres } = applyAuthzScope({
      operation,
      args: (args ?? {}) as Record<string, unknown>,
      fragment,
    });

    return query(argsFiltres);
  };
}
