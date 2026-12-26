import { describe, expect, it } from 'vitest';
import { bornesEmbauche, dateEmbaucheAdmise } from './embauche';

describe('Date d’embauche saisie à la main', () => {
  const AUJOURDHUI = '2026-12-26';

  it.each([
    ['1949-12-31', false],
    ['1950-01-01', true],
    ['2015-03-01', true],
    ['2026-12-25', true],
    ['2026-12-26', true],
    ['2027-12-31', true],
    ['2028-01-01', false],
  ])('%s → %s', (date, admise) => {
    expect(dateEmbaucheAdmise(date, AUJOURDHUI)).toBe(admise);
  });

  it('annonce les bornes que la règle applique', () => {
    expect(bornesEmbauche(AUJOURDHUI)).toEqual({ min: '1950-01-01', max: '2027-12-31' });
  });
});
