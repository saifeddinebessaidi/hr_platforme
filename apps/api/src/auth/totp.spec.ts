import { TOTP_PERIOD_SECONDS } from '@hrp/shared';
import {
  codeTotp,
  decoderBase32,
  encoderBase32,
  genererSecret,
  pasCourant,
  uriOtpauth,
  verifierTotp,
} from './totp';

/**
 * TOTP — RFC 6238 (HRP-015, CA-3).
 *
 * L'implémentation est maison : elle doit donc être confrontée aux **vecteurs
 * de la RFC elle-même**, et pas seulement à elle-même. Un algorithme à usage
 * unique qui ne s'accorde qu'avec son propre test produirait des codes qu'aucune
 * application d'authentification ne reconnaîtrait.
 */

/** Secret des vecteurs de la RFC : « 12345678901234567890 » en ASCII. */
const SECRET_RFC = encoderBase32(Buffer.from('12345678901234567890', 'ascii'));

describe('TOTP', () => {
  describe('vecteurs de la RFC 6238', () => {
    // La RFC publie des codes à 8 chiffres ; nous en produisons 6, soit les
    // six derniers — la troncature est la même, le modulo seul diffère.
    const VECTEURS: ReadonlyArray<readonly [number, string]> = [
      [59, '287082'],
      [1111111109, '081804'],
      [1111111111, '050471'],
      [1234567890, '005924'],
      [2000000000, '279037'],
      [20000000000, '353130'],
    ];

    it.each(VECTEURS)('à T=%i secondes, le code est %s', (secondes, attendu) => {
      const pas = Math.floor(secondes / TOTP_PERIOD_SECONDS);
      expect(codeTotp(SECRET_RFC, pas)).toBe(attendu);
    });
  });

  describe('vérification et dérive d’horloge', () => {
    const maintenant = new Date('2026-11-17T10:00:00.000Z');
    const secret = genererSecret();

    it('accepte le code du pas courant', () => {
      const code = codeTotp(secret, pasCourant(maintenant));
      expect(verifierTotp(secret, code, maintenant)).toBe(pasCourant(maintenant));
    });

    it('tolère une dérive d’un intervalle en avance comme en retard', () => {
      const pas = pasCourant(maintenant);

      expect(verifierTotp(secret, codeTotp(secret, pas - 1), maintenant)).toBe(pas - 1);
      expect(verifierTotp(secret, codeTotp(secret, pas + 1), maintenant)).toBe(pas + 1);
    });

    it('refuse au-delà de la fenêtre de tolérance', () => {
      const pas = pasCourant(maintenant);

      expect(verifierTotp(secret, codeTotp(secret, pas - 2), maintenant)).toBeNull();
      expect(verifierTotp(secret, codeTotp(secret, pas + 2), maintenant)).toBeNull();
    });

    it('refuse un code mal formé sans lever', () => {
      expect(verifierTotp(secret, '', maintenant)).toBeNull();
      expect(verifierTotp(secret, '12345', maintenant)).toBeNull();
      expect(verifierTotp(secret, 'abcdef', maintenant)).toBeNull();
      expect(verifierTotp(secret, '1234567', maintenant)).toBeNull();
    });

    it('refuse le code d’un autre secret', () => {
      const autre = genererSecret();
      expect(verifierTotp(secret, codeTotp(autre, pasCourant(maintenant)), maintenant)).toBeNull();
    });
  });

  describe('base32', () => {
    it('fait l’aller-retour sur des octets quelconques', () => {
      for (const taille of [1, 5, 10, 20, 32]) {
        const octets = Buffer.from(
          Array.from({ length: taille }, (_, index) => (index * 37 + 11) % 256),
        );
        expect(decoderBase32(encoderBase32(octets))).toEqual(octets);
      }
    });

    it('tolère minuscules, espaces et remplissage à la lecture', () => {
      const secret = encoderBase32(Buffer.from('12345678901234567890', 'ascii'));
      const recopie = `${secret.toLowerCase().slice(0, 4)} ${secret.toLowerCase().slice(4)}==`;

      expect(decoderBase32(recopie)).toEqual(decoderBase32(secret));
    });

    it('refuse un caractère hors alphabet', () => {
      expect(() => decoderBase32('ABC1')).toThrow();
    });
  });

  it('produit une URI otpauth lisible par une application d’authentification', () => {
    const uri = new URL(
      uriOtpauth({ secret: SECRET_RFC, compte: 'alice@exemple.tn', emetteur: 'Plateforme RH' }),
    );

    expect(uri.protocol).toBe('otpauth:');
    expect(uri.searchParams.get('secret')).toBe(SECRET_RFC);
    expect(uri.searchParams.get('issuer')).toBe('Plateforme RH');
    expect(uri.searchParams.get('digits')).toBe('6');
    expect(uri.searchParams.get('period')).toBe('30');
    expect(decodeURIComponent(uri.pathname)).toContain('alice@exemple.tn');
  });

  it('tire un secret différent à chaque appel', () => {
    const secrets = new Set(Array.from({ length: 50 }, () => genererSecret()));
    expect(secrets.size).toBe(50);
  });
});
