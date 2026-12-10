import { randomBytes } from 'node:crypto';
import { resetEnvCache } from '../../config/env';
import { chiffrer, dechiffrer, egalEnTempsConstant, resetSecretBoxCache } from './secret-box';

/**
 * Chiffrement des secrets au repos (HRP-015).
 *
 * Ce qui est vérifié ici tient en trois points : le secret revient intact, il
 * n'apparaît jamais en clair dans ce qui est stocké, et toute altération de la
 * valeur stockée est **détectée** plutôt que silencieusement acceptée.
 */
describe('Scellement de secrets', () => {
  const CLE_INITIALE = process.env['MFA_ENCRYPTION_KEY'];

  beforeAll(() => {
    process.env['MFA_ENCRYPTION_KEY'] = randomBytes(32).toString('hex');
    resetEnvCache();
    resetSecretBoxCache();
  });

  afterAll(() => {
    if (CLE_INITIALE === undefined) delete process.env['MFA_ENCRYPTION_KEY'];
    else process.env['MFA_ENCRYPTION_KEY'] = CLE_INITIALE;
    resetEnvCache();
    resetSecretBoxCache();
  });

  it('fait l’aller-retour', () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    expect(dechiffrer(chiffrer(secret))).toBe(secret);
  });

  it('ne laisse jamais le clair apparaître dans la valeur scellée', () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    expect(chiffrer(secret)).not.toContain(secret);
  });

  it('produit une valeur différente à chaque fois — le vecteur est tiré au sort', () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    expect(chiffrer(secret)).not.toBe(chiffrer(secret));
  });

  it('refuse une valeur altérée plutôt que de rendre n’importe quoi', () => {
    const scelle = chiffrer('JBSWY3DPEHPK3PXP');
    const [version, iv, etiquette, charge] = scelle.split('.') as [string, string, string, string];

    // Un octet changé dans la charge : l'étiquette d'authentification ne
    // correspond plus. Sans AES-GCM, la substitution passerait inaperçue.
    const altere = `${charge.slice(0, -2)}${charge.slice(-2) === 'AA' ? 'AB' : 'AA'}`;
    expect(() => dechiffrer([version, iv, etiquette, altere].join('.'))).toThrow();
  });

  it('refuse une valeur scellée avec une autre clé', () => {
    const scelle = chiffrer('JBSWY3DPEHPK3PXP');

    process.env['MFA_ENCRYPTION_KEY'] = randomBytes(32).toString('hex');
    resetEnvCache();
    resetSecretBoxCache();

    expect(() => dechiffrer(scelle)).toThrow();
  });

  it('refuse une valeur mal formée', () => {
    expect(() => dechiffrer('pas-du-tout-scelle')).toThrow();
    expect(() => dechiffrer('v9.a.b.c')).toThrow();
  });

  describe('comparaison à temps constant', () => {
    it('reconnaît deux chaînes identiques', () => {
      expect(egalEnTempsConstant('ABCDE-FGHJK', 'ABCDE-FGHJK')).toBe(true);
    });

    it('refuse une différence, y compris de longueur', () => {
      expect(egalEnTempsConstant('ABCDE-FGHJK', 'ABCDE-FGHJM')).toBe(false);
      expect(egalEnTempsConstant('ABCDE', 'ABCDEF')).toBe(false);
    });
  });
});
