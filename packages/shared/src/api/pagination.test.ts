import { describe, expect, it } from 'vitest';
import {
  PAGE_SIZE_DEFAULT,
  PAGE_SIZE_MAX,
  pageCount,
  paginate,
  paginationQuerySchema,
  toSkipTake,
} from './pagination';

describe('paginationQuerySchema', () => {
  it('applique les valeurs par défaut sur une requête vide', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ page: 1, pageSize: PAGE_SIZE_DEFAULT });
  });

  it('accepte des paramètres fournis sous forme de chaînes', () => {
    expect(paginationQuerySchema.parse({ page: '3', pageSize: '50' })).toEqual({
      page: 3,
      pageSize: 50,
    });
  });

  it('refuse une taille de page au-delà du maximum', () => {
    expect(paginationQuerySchema.safeParse({ pageSize: PAGE_SIZE_MAX + 1 }).success).toBe(false);
  });

  it('refuse une page inférieure à 1', () => {
    expect(paginationQuerySchema.safeParse({ page: 0 }).success).toBe(false);
  });
});

describe('toSkipTake', () => {
  it('traduit la première page en un décalage nul', () => {
    expect(toSkipTake({ page: 1, pageSize: 25 })).toEqual({ skip: 0, take: 25 });
  });

  it('traduit une page intermédiaire', () => {
    expect(toSkipTake({ page: 4, pageSize: 25 })).toEqual({ skip: 75, take: 25 });
  });
});

describe('paginate', () => {
  it('renvoie le contrat de collection complet', () => {
    expect(paginate(['a', 'b'], 42, { page: 2, pageSize: 25 })).toEqual({
      items: ['a', 'b'],
      total: 42,
      page: 2,
      pageSize: 25,
    });
  });
});

describe('pageCount', () => {
  it('renvoie 1 page sur une collection vide', () => {
    expect(pageCount(0, 25)).toBe(1);
  });

  it('arrondit au nombre de pages supérieur', () => {
    expect(pageCount(26, 25)).toBe(2);
  });
});
