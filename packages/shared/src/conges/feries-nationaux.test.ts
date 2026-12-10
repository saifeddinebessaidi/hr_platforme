import { describe, expect, it } from 'vitest';
import { aUnCalendrierNational, dimancheDePaques, joursFeriesNationaux } from './feries-nationaux';

/**
 * Catalogue de jours fériés nationaux (HRP-057, CA-3).
 *
 * Calculé hors ligne : aucun appel réseau, et des dates vérifiables à la main
 * sur plusieurs années — un algorithme pascal juste une année sur deux ne se
 * verrait pas autrement.
 */

describe('dimancheDePaques', () => {
  it('donne les dates connues', () => {
    expect(dimancheDePaques(2024)).toBe('2024-03-31');
    expect(dimancheDePaques(2025)).toBe('2025-04-20');
    expect(dimancheDePaques(2026)).toBe('2026-04-05');
    expect(dimancheDePaques(2027)).toBe('2027-03-28');
    expect(dimancheDePaques(2038)).toBe('2038-04-25');
  });
});

describe('joursFeriesNationaux', () => {
  it('rend les fêtes civiles tunisiennes, triées', () => {
    const { jours, joursNonGeneres } = joursFeriesNationaux('TN', 2026);

    expect(jours[0]).toEqual({ date: '2026-01-01', libelle: "Jour de l'An", chome: true });
    expect(jours.map((jour) => jour.date)).toEqual([...jours.map((jour) => jour.date)].sort());
    expect(jours.some((jour) => jour.date === '2026-03-20')).toBe(true);

    // Les fêtes lunaires ne sont pas inventées : elles sont nommées comme
    // restant à saisir.
    expect(joursNonGeneres).toContain('conges.feries.aidElFitr');
  });

  it('calcule les fêtes mobiles françaises depuis Pâques', () => {
    const { jours, joursNonGeneres } = joursFeriesNationaux('FR', 2026);
    const dates = new Map(jours.map((jour) => [jour.libelle, jour.date]));

    expect(dates.get('Lundi de Pâques')).toBe('2026-04-06');
    expect(dates.get('Ascension')).toBe('2026-05-14');
    expect(dates.get('Lundi de Pentecôte')).toBe('2026-05-25');
    expect(joursNonGeneres).toEqual([]);
  });

  it('rend une liste vide pour un pays sans catalogue, sans échouer', () => {
    expect(joursFeriesNationaux('DE', 2026)).toEqual({ jours: [], joursNonGeneres: [] });
    expect(aUnCalendrierNational('DE')).toBe(false);
    expect(aUnCalendrierNational('tn')).toBe(true);
  });
});
