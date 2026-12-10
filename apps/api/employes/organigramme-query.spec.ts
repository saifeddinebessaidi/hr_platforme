import type { OrganigrammeQuery } from '@hrp/shared';
import { ordreOrganigramme, whereOrganigramme } from './organigramme-query';

/**
 * Composition des filtres de l'organigramme (HRP-049, CA-1 à CA-3).
 *
 * Éprouvée sans base : le `where` décide à la fois des lignes affichées et du
 * compteur, et une différence entre les deux ne se voit qu'une fois
 * l'utilisateur au téléphone.
 */

const base: OrganigrammeQuery = { page: 1, pageSize: 25, tri: 'nom', sens: 'asc' };

describe('whereOrganigramme', () => {
  it('masque les partis par défaut (CA-3)', () => {
    expect(whereOrganigramme(base)).toEqual({ status: { not: 'LEFT' } });
  });

  it('les retrouve quand le statut est demandé explicitement', () => {
    // Le statut demandé remplace le masquage : c'est le seul moyen de les
    // revoir, et il est explicite.
    expect(whereOrganigramme({ ...base, statut: 'LEFT' })).toMatchObject({ status: 'LEFT' });
  });

  it('combine département, site et manager conjointement (CA-1, CA-2)', () => {
    expect(
      whereOrganigramme({ ...base, departementId: 'd-1', siteId: 's-1', managerId: 'm-1' }),
    ).toEqual({
      status: { not: 'LEFT' },
      departmentId: 'd-1',
      siteId: 's-1',
      managerId: 'm-1',
    });
  });

  it('filtre le poste en sous-chaîne, insensible à la casse', () => {
    // Les intitulés sont du texte libre : « dev » doit trouver
    // « Développeuse ».
    expect(whereOrganigramme({ ...base, poste: ' Dev ' })).toMatchObject({
      jobTitle: { contains: 'Dev', mode: 'insensitive' },
    });
  });

  it('ignore un filtre de poste vide', () => {
    expect(whereOrganigramme({ ...base, poste: '   ' })).not.toHaveProperty('jobTitle');
  });

  it('reprend la recherche normalisée de l’annuaire', () => {
    // Même source, même contrôle (`RG-ORG-02`) : le `where` part de celui de
    // l'annuaire plutôt que d'en réécrire un second.
    expect(whereOrganigramme({ ...base, recherche: 'BenoÎT' })).toMatchObject({
      searchText: { contains: 'benoit' },
    });
  });

  it('n’écrit jamais le tenant : l’extension d’isolation s’en charge', () => {
    expect(Object.keys(whereOrganigramme({ ...base, siteId: 's-1' }))).not.toContain('tenantId');
  });
});

describe('ordreOrganigramme', () => {
  it('termine toujours par l’identifiant, pour un départage stable', () => {
    expect(ordreOrganigramme('nom', 'asc')).toEqual([
      { lastName: 'asc' },
      { firstName: 'asc' },
      { id: 'asc' },
    ]);
  });

  it('trie par statut quand on le demande', () => {
    expect(ordreOrganigramme('statut', 'desc')).toEqual([
      { status: 'desc' },
      { lastName: 'desc' },
      { id: 'asc' },
    ]);
  });
});
