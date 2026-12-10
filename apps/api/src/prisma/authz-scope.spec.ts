import { applyAuthzScope, SCOPE_FILTERED_OPERATIONS } from './authz-scope';

/**
 * Pose de la condition de portée sur les arguments Prisma (HRP-017).
 *
 * Jumeau de `tenant-scope.spec.ts` : la règle est posée à un seul endroit, et
 * ce qui la vérifie doit être aussi exhaustif qu'elle.
 */
describe('Application de la portée aux arguments Prisma', () => {
  const fragment = { employeId: { in: ['e1', 'e2'] } };

  it('laisse l’appel intact quand la portée n’ajoute rien', () => {
    const resultat = applyAuthzScope({
      operation: 'findMany',
      args: { where: { statut: 'EN_ATTENTE' } },
      fragment: null,
    });

    expect(resultat).toEqual({ args: { where: { statut: 'EN_ATTENTE' } }, scoped: false });
  });

  it.each(SCOPE_FILTERED_OPERATIONS)('filtre « %s »', (operation) => {
    const { args, scoped } = applyAuthzScope({ operation, args: {}, fragment });

    expect(scoped).toBe(true);
    expect(args).toEqual({ where: { AND: [fragment] } });
  });

  it('ne touche pas une création : elle n’a pas de `where`', () => {
    const { args, scoped } = applyAuthzScope({
      operation: 'create',
      args: { data: { employeId: 'e9' } },
      fragment,
    });

    expect(scoped).toBe(false);
    expect(args).toEqual({ data: { employeId: 'e9' } });
  });

  /**
   * Le point qui fait la différence entre un 404 et une erreur serveur : un
   * `findUnique` porte son champ unique à la racine du `where`. Recouvrir
   * cette racine ferait échouer la requête au lieu de la restreindre.
   */
  it('conserve le champ unique à la racine', () => {
    const { args } = applyAuthzScope({
      operation: 'findUnique',
      args: { where: { id: 'd1' } },
      fragment,
    });

    expect(args).toEqual({ where: { id: 'd1', AND: [fragment] } });
  });

  it('s’ajoute au filtre de tenant sans l’effacer', () => {
    const { args } = applyAuthzScope({
      operation: 'findMany',
      args: { where: { tenantId: 't1' } },
      fragment,
    });

    expect(args).toEqual({ where: { tenantId: 't1', AND: [fragment] } });
  });

  it('se cumule à un `AND` déjà présent', () => {
    const { args } = applyAuthzScope({
      operation: 'findMany',
      args: { where: { AND: [{ statut: 'VALIDEE' }] } },
      fragment,
    });

    expect(args).toEqual({ where: { AND: [{ statut: 'VALIDEE' }, fragment] } });
  });
});
