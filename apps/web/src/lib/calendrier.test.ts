import { describe, expect, it } from 'vitest';
import { ajouterJours, decalerMois, lireDate, semainesDuMois } from './calendrier';

describe('dates du sélecteur', () => {
  it.each([
    ['25/12/2026', '2026-12-25'],
    ['1/2/2027', '2027-02-01'],
    ['25-12-2026', '2026-12-25'],
    ['25122026', '2026-12-25'],
    ['2026-12-25', '2026-12-25'],
  ])('lit %s', (texte, iso) => expect(lireDate(texte)).toBe(iso));

  it.each(['31/02/2027', '29/02/2027', '25/12', '12/25/2026', '01/01/0202', ''])(
    'refuse « %s »',
    (texte) => expect(lireDate(texte)).toBeNull(),
  );

  it('ramène au dernier jour du mois, et passe les années', () => {
    expect(decalerMois('2027-01-31', 1)).toBe('2027-02-28');
    expect(decalerMois('2026-12-15', 1)).toBe('2027-01-15');
    expect(decalerMois('2027-01-15', -1)).toBe('2026-12-15');
    expect(ajouterJours('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('commence les semaines le lundi et couvre tout le mois', () => {
    const semaines = semainesDuMois('2027-02');
    expect(semaines).toHaveLength(4);
    expect(semaines[0]?.[0]).toBe('2027-02-01');
    expect(semainesDuMois('2026-12').flat()).toEqual(
      expect.arrayContaining(['2026-11-30', '2026-12-01', '2026-12-31']),
    );
  });
});
