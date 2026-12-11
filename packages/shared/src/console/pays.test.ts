import { describe, expect, it } from 'vitest';
import { estFuseauConnu, slugDepuisNom } from './creation.schema';
import { PAYS, nomDuPays, paysDepuisSaisie, suggestionPourPays } from './pays';

describe('PAYS', () => {
  it('ne porte que des lignes valides : code unique, devise ISO, fuseau connu, nom français', () => {
    const codes = new Set<string>();
    for (const pays of PAYS) {
      expect(pays.code, pays.code).toMatch(/^[A-Z]{2}$/);
      expect(codes.has(pays.code), `${pays.code} en double`).toBe(false);
      codes.add(pays.code);
      expect(pays.devise, pays.code).toMatch(/^[A-Z]{3}$/);
      expect(estFuseauConnu(pays.fuseau), `${pays.code} : ${pays.fuseau}`).toBe(true);
      // Un code que `Intl` ne nomme pas s'afficherait tel quel dans la liste.
      expect(nomDuPays(pays.code), pays.code).not.toBe(pays.code);
    }
    expect(PAYS.length).toBeGreaterThan(200);
  });

  it('suggère la devise et le fuseau de la capitale', () => {
    expect(suggestionPourPays('tn')).toEqual({ code: 'TN', devise: 'TND', fuseau: 'Africa/Tunis' });
    expect(suggestionPourPays('FR')).toMatchObject({ devise: 'EUR', fuseau: 'Europe/Paris' });
    expect(suggestionPourPays('ZZ')).toBeUndefined();
  });
});

describe('paysDepuisSaisie', () => {
  it('reconnaît un code ou un nom, casse et accents indifférents', () => {
    expect(paysDepuisSaisie('TN')?.code).toBe('TN');
    expect(paysDepuisSaisie('ma')?.code).toBe('MA');
    expect(paysDepuisSaisie('tunisie')?.code).toBe('TN');
    expect(paysDepuisSaisie('  Algérie ')?.code).toBe('DZ');
    expect(paysDepuisSaisie('algerie')?.code).toBe('DZ');
  });

  it('ne devine pas sur une saisie partielle', () => {
    expect(paysDepuisSaisie('tun')).toBeUndefined();
    expect(paysDepuisSaisie('')).toBeUndefined();
  });
});

describe('slugDepuisNom', () => {
  it('tire un identifiant d’URL du nom', () => {
    expect(slugDepuisNom('Médina Textile SARL')).toBe('medina-textile-sarl');
    expect(slugDepuisNom('  L’Atelier & Co. ')).toBe('l-atelier-co');
  });

  it('borne la longueur sans finir sur un tiret', () => {
    const slug = slugDepuisNom(`${'a'.repeat(62)} b`) ?? '';
    expect(slug.length).toBeLessThanOrEqual(63);
    expect(slug).not.toMatch(/-$/);
  });

  it('ne propose rien pour un nom sans lettre latine', () => {
    expect(slugDepuisNom('شركة')).toBeUndefined();
    expect(slugDepuisNom('-')).toBeUndefined();
  });
});
