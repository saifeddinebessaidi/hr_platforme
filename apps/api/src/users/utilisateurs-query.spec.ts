import { whereUtilisateurs } from './utilisateurs-query';

/**
 * Filtres de l'écran d'administration (HRP-024, CA-1).
 *
 * Éprouvés sans base : un `where` est une valeur, et c'est le seul niveau où
 * l'on peut vérifier qu'un champ de recherche effacé rend bien la liste
 * entière plutôt qu'une page vide.
 */
describe('Filtres des utilisateurs', () => {
  it('ne pose aucune clause sans filtre', () => {
    expect(whereUtilisateurs({})).toEqual({});
  });

  it('traite un terme blanc comme absent', () => {
    expect(whereUtilisateurs({ recherche: '   ' })).toEqual({});
  });

  it('cherche l’adresse sans distinguer la casse', () => {
    expect(whereUtilisateurs({ recherche: 'Leila' })).toEqual({
      email: { contains: 'Leila', mode: 'insensitive' },
    });
  });

  it('n’écrit jamais le tenant : l’isolation s’en charge', () => {
    const where = whereUtilisateurs({ recherche: 'a', statut: 'ACTIVE', role: 'manager' });
    expect(Object.keys(where)).not.toContain('tenantId');
  });

  /** Un compte cumule des rôles : filtrer par « Manager » rend ceux qui le sont aussi. */
  it('retient les comptes qui détiennent le rôle parmi d’autres', () => {
    expect(whereUtilisateurs({ role: 'manager' })).toEqual({
      roleAssignments: { some: { role: { code: 'manager' } } },
    });
  });

  it('cumule les trois filtres', () => {
    expect(whereUtilisateurs({ recherche: 'x', statut: 'DISABLED', role: 'owner' })).toEqual({
      email: { contains: 'x', mode: 'insensitive' },
      status: 'DISABLED',
      roleAssignments: { some: { role: { code: 'owner' } } },
    });
  });
});
