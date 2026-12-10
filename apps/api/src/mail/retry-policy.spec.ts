import { MAX_ATTEMPTS, RETRY_DELAYS_MS, peutReessayer, prochaineTentative } from './retry-policy';

/**
 * Politique de nouvelles tentatives (HRP-029, CA-1).
 *
 * Fonctions pures : éprouvées sans base, sans horloge et sans transport.
 */
describe('politique de nouvelles tentatives', () => {
  const maintenant = new Date('2026-11-16T10:00:00.000Z');

  it('autorise trois tentatives au total', () => {
    expect(MAX_ATTEMPTS).toBe(3);
    expect(peutReessayer(0)).toBe(true);
    expect(peutReessayer(1)).toBe(true);
    expect(peutReessayer(2)).toBe(true);
    expect(peutReessayer(3)).toBe(false);
  });

  it('espace les tentatives de plus en plus', () => {
    const premier = prochaineTentative(1, maintenant);
    const second = prochaineTentative(2, maintenant);

    expect(premier).not.toBeNull();
    expect(second).not.toBeNull();

    const attente1 = premier!.getTime() - maintenant.getTime();
    const attente2 = second!.getTime() - maintenant.getTime();

    expect(attente1).toBe(RETRY_DELAYS_MS[0]);
    expect(attente2).toBeGreaterThan(attente1);
  });

  /**
   * Insister sans fin masquerait la panne au lieu de la signaler — et
   * enverrait, des heures plus tard, un lien de réinitialisation déjà expiré.
   */
  it('abandonne après la troisième tentative', () => {
    expect(prochaineTentative(3, maintenant)).toBeNull();
    expect(prochaineTentative(10, maintenant)).toBeNull();
  });

  it('n’attend jamais moins qu’une minute', () => {
    for (const attente of RETRY_DELAYS_MS) {
      expect(attente).toBeGreaterThanOrEqual(60_000);
    }
  });
});
