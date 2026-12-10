import { describe, expect, it } from 'vitest';
import { formatCurrency, formatDate, formatDateTime, formatNumber, formatPercent } from './format';

// CA-2 : dates, nombres et montants suivent les conventions françaises.
describe('formatDate', () => {
  it('affiche une date au format JJ/MM/AAAA', () => {
    expect(formatDate('2026-03-09T10:00:00Z', 'Africa/Tunis')).toBe('09/03/2026');
  });

  it('accepte un objet Date', () => {
    expect(formatDate(new Date('2026-12-31T12:00:00Z'), 'Africa/Tunis')).toBe('31/12/2026');
  });

  it('refuse une date invalide plutôt que d’afficher « Invalid Date »', () => {
    expect(() => formatDate('pas-une-date')).toThrow(TypeError);
  });
});

// CA-4 : l'affichage suit le fuseau du site de l'employé, pas celui du serveur.
describe('fuseau horaire', () => {
  it('affiche le même instant dans deux fuseaux différents', () => {
    const instant = '2026-03-09T23:30:00Z';
    expect(formatDate(instant, 'Africa/Tunis')).toBe('10/03/2026');
    expect(formatDate(instant, 'America/New_York')).toBe('09/03/2026');
  });

  it('décale l’heure selon le fuseau', () => {
    const instant = '2026-06-15T08:00:00Z';
    expect(formatDateTime(instant, 'Africa/Tunis')).toBe('15/06/2026 09:00');
    expect(formatDateTime(instant, 'UTC')).toBe('15/06/2026 08:00');
  });
});

describe('formatNumber', () => {
  it('utilise la virgule comme séparateur décimal', () => {
    expect(formatNumber(1234.5)).toContain(',5');
  });

  it('groupe les milliers sans point', () => {
    expect(formatNumber(1234567)).not.toContain('.');
  });

  it('respecte le nombre de décimales demandé', () => {
    expect(formatNumber(2, 2)).toBe('2,00');
  });
});

describe('formatCurrency', () => {
  it('accepte une chaîne décimale exacte sans passer par un flottant', () => {
    const formatted = formatCurrency('1500.75');
    expect(formatted).toContain('1');
    expect(formatted).toContain(',75');
  });

  it('affiche la devise demandée', () => {
    expect(formatCurrency(100, 'EUR')).toContain('€');
  });
});

describe('formatPercent', () => {
  it('affiche une pondération entière en pourcentage', () => {
    expect(formatPercent(30)).toMatch(/^30\s?%$/u);
  });

  it('affiche une pondération totale de 100', () => {
    expect(formatPercent(100)).toMatch(/^100\s?%$/u);
  });
});
