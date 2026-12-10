import { BACKUP_CODE_ALPHABET, MFA_BACKUP_CODE_COUNT } from '@hrp/shared';
import { empreinteCode, genererCodesDeSecours, normaliserCodeDeSecours } from './mfa.service';

/**
 * Codes de secours (HRP-015, CA-4).
 *
 * Deux exigences opposées se rencontrent ici : le code doit être recopiable à
 * la main depuis un papier, et rester hors de portée d'une recherche
 * exhaustive.
 */
describe('Codes de secours', () => {
  describe('génération', () => {
    it('en produit huit, au format XXXXX-XXXXX', () => {
      const codes = genererCodesDeSecours();

      expect(codes).toHaveLength(MFA_BACKUP_CODE_COUNT);
      for (const code of codes) {
        expect(code).toMatch(/^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/);
      }
    });

    it('n’emploie que des caractères non ambigus', () => {
      const tous = genererCodesDeSecours(50).join('').replace(/-/g, '');

      for (const caractere of tous) {
        expect(BACKUP_CODE_ALPHABET).toContain(caractere);
      }
      // Les caractères qu'une lecture manuscrite confond.
      expect(tous).not.toMatch(/[01ILOU]/);
    });

    it('ne se répète pas d’une série à l’autre', () => {
      const premiers = new Set(genererCodesDeSecours());
      const seconds = genererCodesDeSecours();

      expect(seconds.some((code) => premiers.has(code))).toBe(false);
    });
  });

  describe('normalisation', () => {
    it('accepte la forme canonique', () => {
      expect(normaliserCodeDeSecours('ABCDE-FGHJK')).toBe('ABCDE-FGHJK');
    });

    it('tolère minuscules, espaces et tiret absent — le code est recopié à la main', () => {
      expect(normaliserCodeDeSecours('abcde-fghjk')).toBe('ABCDE-FGHJK');
      expect(normaliserCodeDeSecours('ABCDEFGHJK')).toBe('ABCDE-FGHJK');
      expect(normaliserCodeDeSecours(' ABCDE FGHJK ')).toBe('ABCDE-FGHJK');
    });

    it('refuse ce qui ne peut pas être un code de secours', () => {
      expect(normaliserCodeDeSecours('123456')).toBeNull();
      expect(normaliserCodeDeSecours('ABCDE-FGHJ')).toBeNull();
      expect(normaliserCodeDeSecours('ABCDE-FGHJKL')).toBeNull();
      // `0`, `1`, `I`, `O` et `U` sont hors alphabet : un code qui en contient
      // n'a pas été produit par nous.
      expect(normaliserCodeDeSecours('ABCDE-FGH0K')).toBeNull();
    });
  });

  describe('empreinte', () => {
    it('est stable quelle que soit la présentation saisie', () => {
      expect(empreinteCode('abcde fghjk')).toBe(empreinteCode('ABCDE-FGHJK'));
    });

    it('diffère pour deux codes distincts', () => {
      expect(empreinteCode('ABCDE-FGHJK')).not.toBe(empreinteCode('ABCDE-FGHJM'));
    });

    it('ne laisse pas le code apparaître en clair', () => {
      expect(empreinteCode('ABCDE-FGHJK')).not.toContain('ABCDE');
      expect(empreinteCode('ABCDE-FGHJK')).toMatch(/^[0-9a-f]{64}$/);
    });
  });
});
