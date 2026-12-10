import { ordreAnnuaire, whereAnnuaire } from './annuaire-query';
import type { AnnuaireQuery } from '@hrp/shared';

/**
 * Construction de la requête d'annuaire (HRP-041, CA-1).
 *
 * Éprouvée sans base : le `where` est ce qui décide à la fois des lignes
 * affichées et du compteur, et une différence entre les deux ne se voit
 * qu'une fois l'utilisateur au téléphone.
 */

const base: AnnuaireQuery = { page: 1, pageSize: 25, tri: 'nom', sens: 'asc' };

describe('whereAnnuaire', () => {
  it('écarte les partis, toujours (CA-4)', () => {
    expect(whereAnnuaire(base)).toEqual({ status: { not: 'LEFT' } });
  });

  it('combine département et site (CA-1)', () => {
    expect(whereAnnuaire({ ...base, departementId: 'd-1', siteId: 's-1' })).toEqual({
      status: { not: 'LEFT' },
      departmentId: 'd-1',
      siteId: 's-1',
    });
  });

  it('normalise le terme cherché avant de le comparer (CA-3)', () => {
    expect(whereAnnuaire({ ...base, recherche: '  BenoÎT ' })).toMatchObject({
      searchText: { contains: 'benoit' },
    });
  });

  it('ignore un terme vide plutôt que de filtrer sur rien', () => {
    expect(whereAnnuaire({ ...base, recherche: '   ' })).not.toHaveProperty('searchText');
  });

  it('n’écrit jamais le tenant : l’extension d’isolation s’en charge', () => {
    expect(Object.keys(whereAnnuaire({ ...base, siteId: 's-1' }))).not.toContain('tenantId');
  });
});

describe('ordreAnnuaire', () => {
  it('termine toujours par l’identifiant, pour un départage stable', () => {
    // Deux homonymes existent ; sans ce critère, la même personne pourrait
    // paraître sur deux pages, ou sur aucune.
    expect(ordreAnnuaire('nom', 'asc')).toEqual([
      { lastName: 'asc' },
      { firstName: 'asc' },
      { id: 'asc' },
    ]);
  });

  it('suit le sens demandé sur les colonnes, jamais sur le départage', () => {
    expect(ordreAnnuaire('poste', 'desc')).toEqual([
      { jobTitle: 'desc' },
      { lastName: 'desc' },
      { id: 'asc' },
    ]);
  });
});
