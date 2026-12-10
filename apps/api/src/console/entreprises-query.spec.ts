import { whereEntreprises, ORDRE_ENTREPRISES } from './entreprises-query';

/**
 * Construction de la requête de recherche (HRP-019, CA-3).
 *
 * Éprouvée sans base : c'est une fonction pure, et c'est tout l'intérêt de
 * l'avoir écrite ainsi. Le compteur affiché et la page affichée sortent du
 * même `where` — ces cas valent donc pour les deux.
 */
describe('Recherche et filtres de la console opérateur', () => {
  it('ne pose aucune clause sans critère', () => {
    expect(whereEntreprises({})).toEqual({});
  });

  it('cherche à la fois dans le nom et dans l’identifiant légal', () => {
    expect(whereEntreprises({ recherche: 'medina' })).toEqual({
      OR: [
        { name: { contains: 'medina', mode: 'insensitive' } },
        { legalId: { contains: 'medina', mode: 'insensitive' } },
      ],
    });
  });

  it('filtre sur le statut', () => {
    expect(whereEntreprises({ statut: 'SUSPENDED' })).toEqual({ status: 'SUSPENDED' });
  });

  it('combine recherche et statut', () => {
    const where = whereEntreprises({ recherche: 'A-000', statut: 'ACTIVE' });

    expect(where).toHaveProperty('status', 'ACTIVE');
    expect(where).toHaveProperty('OR');
  });

  /**
   * Un terme vide ne doit pas produire `contains: ''` : cette clause est vraie
   * partout, elle ne coûte qu'une passe inutile — mais surtout, l'écrire
   * laisserait croire qu'un filtre est actif alors qu'il ne l'est pas.
   */
  it.each([undefined, '', '   '])('ignore un terme absent ou blanc (« %s »)', (terme) => {
    expect(whereEntreprises({ recherche: terme })).toEqual({});
  });

  it('ampute les espaces plutôt que de les chercher', () => {
    expect(whereEntreprises({ recherche: '  medina  ' })).toEqual(
      whereEntreprises({ recherche: 'medina' }),
    );
  });

  /**
   * Le terme part en paramètre de requête, jamais en concaténation : un nom
   * d'entreprise contenant `%`, `_` ou une apostrophe est cherché tel quel et
   * ne peut rien casser.
   */
  it('transporte un terme à caractères spéciaux sans le transformer', () => {
    const terme = "100 %_d'Énergie";
    const where = whereEntreprises({ recherche: terme }) as {
      OR: { name: { contains: string } }[];
    };

    expect(where.OR[0]?.name.contains).toBe(terme);
  });

  /**
   * Deux entreprises homonymes — un doublon que `HRP-020` autorise sur
   * confirmation — sortiraient sinon dans un ordre que PostgreSQL ne garantit
   * pas, et la même ligne pourrait apparaître sur deux pages.
   */
  it('ordonne par nom puis par identifiant, pour une pagination stable', () => {
    expect(ORDRE_ENTREPRISES).toEqual([{ name: 'asc' }, { id: 'asc' }]);
  });
});
