import { randomBytes } from 'node:crypto';
import { cleDeSignature, expirationDepuis, signerJeton, verifierJeton } from './liens';

/**
 * Liens signés (HRP-044, CA-2 et CA-4).
 *
 * Éprouvés sans base : une règle de signature se juge sur ses **refus**, et
 * chacun doit pouvoir être produit à la main.
 */

const CLE = cleDeSignature(randomBytes(32));

const charge = {
  fichierId: '01930000-0000-7000-8000-00000000f001',
  tenantId: '01930000-0000-7000-8000-0000000000aa',
  expiration: Math.floor(Date.now() / 1000) + 300,
};

describe('signature des liens', () => {
  it('accepte un jeton qu’elle vient d’émettre', () => {
    expect(verifierJeton(signerJeton(charge, CLE), CLE)).toMatchObject({
      fichierId: charge.fichierId,
      tenantId: charge.tenantId,
    });
  });

  it('refuse un jeton signé par une autre clé', () => {
    const autre = cleDeSignature(randomBytes(32));
    expect(verifierJeton(signerJeton(charge, autre), CLE)).toBeNull();
  });

  it('refuse un jeton dont la charge a été modifiée', () => {
    // Rejouer le jeton d'un autre fichier en changeant l'identifiant : la
    // signature ne suit pas.
    const jeton = signerJeton(charge, CLE);
    const falsifie = jeton.replace(charge.fichierId, '01930000-0000-7000-8000-00000000f002');

    expect(verifierJeton(falsifie, CLE)).toBeNull();
  });

  it('refuse un jeton expiré (CA-2)', () => {
    const perime = { ...charge, expiration: Math.floor(Date.now() / 1000) - 1 };
    expect(verifierJeton(signerJeton(perime, CLE), CLE)).toBeNull();
  });

  it('refuse une expiration repoussée après coup', () => {
    const perime = { ...charge, expiration: Math.floor(Date.now() / 1000) - 1 };
    const jeton = signerJeton(perime, CLE);
    const rallonge = jeton.replace(String(perime.expiration), String(perime.expiration + 100_000));

    // L'expiration est **dans** la signature : la repousser l'invalide.
    expect(verifierJeton(rallonge, CLE)).toBeNull();
  });

  it('refuse une forme inattendue sans rien en dire', () => {
    expect(verifierJeton('', CLE)).toBeNull();
    expect(verifierJeton('a.b.c', CLE)).toBeNull();
    expect(verifierJeton('a.b.c.d.e', CLE)).toBeNull();
  });

  it('porte le tenant, pour que le rejeu croisé se voie (CA-4)', () => {
    const lu = verifierJeton(signerJeton(charge, CLE), CLE);
    expect(lu?.tenantId).toBe(charge.tenantId);
  });

  it('dérive une clé de signature distincte de celle du stockage', () => {
    // Signer et chiffrer avec un seul secret brut finit par faire d'une
    // faiblesse de l'un une faiblesse de l'autre.
    const stockage = randomBytes(32);
    expect(cleDeSignature(stockage).equals(stockage)).toBe(false);
  });

  it('émet un lien de cinq minutes', () => {
    const maintenant = new Date('2026-03-01T10:00:00.000Z');
    expect(expirationDepuis(maintenant)).toBe(maintenant.getTime() / 1000 + 300);
  });
});
