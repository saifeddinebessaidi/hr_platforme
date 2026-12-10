import { LOCKOUT_THRESHOLD, LOCKOUT_WINDOW_MINUTES } from '@hrp/shared';
import { LOCKOUT_WINDOW_MS, calculerVerrou } from './account-lockout.service';

/**
 * Fenêtre glissante du verrouillage (HRP-015, CA-1 et CA-2).
 *
 * La décision est une fonction pure : elle s'éprouve sans base, en déplaçant
 * l'horloge plutôt qu'en attendant un quart d'heure.
 */
describe('Fenêtre de verrouillage', () => {
  const T0 = new Date('2026-11-17T10:00:00.000Z');
  const plusTard = (minutes: number): Date => new Date(T0.getTime() + minutes * 60 * 1000);

  it('compte le premier échec sans verrouiller', () => {
    const decision = calculerVerrou({ failedLoginCount: 0, lastFailedLoginAt: null }, T0);

    expect(decision.echecs).toBe(1);
    expect(decision.lockedUntil).toBeNull();
  });

  it('accumule les échecs à l’intérieur de la fenêtre', () => {
    let etat = { failedLoginCount: 0, lastFailedLoginAt: null as Date | null };

    for (let essai = 1; essai < LOCKOUT_THRESHOLD; essai += 1) {
      const horodatage = plusTard(essai);
      const decision = calculerVerrou(etat, horodatage);

      expect(decision.echecs).toBe(essai);
      expect(decision.lockedUntil).toBeNull();
      etat = { failedLoginCount: decision.echecs, lastFailedLoginAt: horodatage };
    }
  });

  it('CA-1 — verrouille au seuil, pour la durée de la fenêtre', () => {
    const horodatage = plusTard(4);
    const decision = calculerVerrou(
      { failedLoginCount: LOCKOUT_THRESHOLD - 1, lastFailedLoginAt: plusTard(3) },
      horodatage,
    );

    expect(decision.echecs).toBe(LOCKOUT_THRESHOLD);
    expect(decision.lockedUntil).toEqual(new Date(horodatage.getTime() + LOCKOUT_WINDOW_MS));
  });

  it('CA-2 — repart de zéro lorsque le dernier échec sort de la fenêtre', () => {
    const decision = calculerVerrou(
      { failedLoginCount: LOCKOUT_THRESHOLD - 1, lastFailedLoginAt: T0 },
      plusTard(LOCKOUT_WINDOW_MINUTES + 1),
    );

    expect(decision.echecs).toBe(1);
    expect(decision.lockedUntil).toBeNull();
  });

  it('ne verrouille pas une série lente : quatre échecs espacés restent sans effet', () => {
    let etat = { failedLoginCount: 0, lastFailedLoginAt: null as Date | null };

    for (let essai = 0; essai < 10; essai += 1) {
      // Un échec tous les vingt minutes : jamais deux dans la même fenêtre.
      const horodatage = plusTard(essai * (LOCKOUT_WINDOW_MINUTES + 5));
      const decision = calculerVerrou(etat, horodatage);

      expect(decision.echecs).toBe(1);
      expect(decision.lockedUntil).toBeNull();
      etat = { failedLoginCount: decision.echecs, lastFailedLoginAt: horodatage };
    }
  });

  it('traite la limite de fenêtre comme fermée, pas comme ouverte', () => {
    // Exactement 15 minutes : la fenêtre est révolue. L'inclure prolongerait
    // indéfiniment une série d'échecs régulièrement espacés du seuil exact.
    const decision = calculerVerrou(
      { failedLoginCount: 3, lastFailedLoginAt: T0 },
      plusTard(LOCKOUT_WINDOW_MINUTES),
    );

    expect(decision.echecs).toBe(1);
  });
});
