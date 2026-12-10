import { describe, expect, it } from 'vitest';
import { couvre, decalerMois, jourDuJour, moisValide, semainesDuMois } from './mois';

describe('semainesDuMois', () => {
  it('commence un lundi et finit un dimanche', () => {
    // Décembre 2026 commence un mardi et finit un jeudi.
    const semaines = semainesDuMois('2026-12');
    expect(semaines[0]?.[0]).toEqual({ date: '2026-11-30', dansLeMois: false });
    expect(semaines.at(-1)?.at(-1)).toEqual({ date: '2027-01-03', dansLeMois: false });
    expect(semaines.every((s) => s.length === 7)).toBe(true);
  });

  it('ne déborde pas d’une semaine quand le mois commence un lundi', () => {
    // Février 2027 commence un lundi et finit un dimanche : quatre semaines pile.
    const semaines = semainesDuMois('2027-02');
    expect(semaines).toHaveLength(4);
    expect(semaines.flat().every((c) => c.dansLeMois)).toBe(true);
  });
});

describe('decalerMois', () => {
  it('franchit les années dans les deux sens', () => {
    expect(decalerMois('2026-12', 1)).toBe('2027-01');
    expect(decalerMois('2027-01', -1)).toBe('2026-12');
  });
});

describe('moisValide', () => {
  it('refuse ce qui n’est pas AAAA-MM', () => {
    expect(moisValide('2026-12')).toBe(true);
    expect(moisValide('2026-13')).toBe(false);
    expect(moisValide(null)).toBe(false);
  });
});

describe('couvre', () => {
  it('inclut le premier et le dernier jour', () => {
    const absence = { debut: '2026-12-07', fin: '2026-12-09' };
    expect(couvre(absence, '2026-12-07')).toBe(true);
    expect(couvre(absence, '2026-12-09')).toBe(true);
    expect(couvre(absence, '2026-12-10')).toBe(false);
  });
});

describe('jourDuJour', () => {
  it('rend la date civile du poste', () => {
    expect(jourDuJour(new Date(2026, 11, 9, 23, 30))).toBe('2026-12-09');
  });
});
