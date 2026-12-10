import { describe, expect, it } from 'vitest';
import {
  anneesDAnciennete,
  droitAnnuelDemiJournees,
  palierPourAnciennete,
  versionApplicable,
} from './acquisition';
import type { PalierAnciennete } from './politique.schema';

/**
 * Choix de version et barème d'ancienneté (HRP-056, CA-2 et CA-5).
 *
 * Éprouvés **sans base** : ce sont des comparaisons de dates et un parcours de
 * liste, et les monter sur une entreprise réelle n'apprendrait rien de plus
 * tout en rendant l'échec plus long à lire.
 */

const V1 = { version: 1, dateEffet: '2026-01-01', valeurDemiJournees: 40 };
const V2 = { version: 2, dateEffet: '2026-09-01', valeurDemiJournees: 44 };

describe('versionApplicable', () => {
  it('rend la version en vigueur à la date demandée', () => {
    expect(versionApplicable([V1, V2], '2026-06-30')).toBe(V1);
    expect(versionApplicable([V1, V2], '2026-09-01')).toBe(V2);
  });

  it('ignore une version qui n’a pas encore pris effet', () => {
    // Une politique votée en novembre pour janvier ne s'applique pas en
    // novembre : c'est ce qui conserve l'historique de `CA-2`.
    expect(versionApplicable([V1, V2], '2026-08-31')).toBe(V1);
  });

  it('ne rend rien tant qu’aucune version n’a pris effet', () => {
    expect(versionApplicable([V2], '2026-01-15')).toBeNull();
    expect(versionApplicable([], '2026-01-15')).toBeNull();
  });

  it('tranche par le numéro de version à date d’effet égale', () => {
    const corrigee = { version: 3, dateEffet: '2026-09-01' };
    expect(versionApplicable([V2, corrigee], '2026-12-01')).toBe(corrigee);
  });

  it('ne dépend pas de l’ordre de la liste', () => {
    expect(versionApplicable([V2, V1], '2026-06-30')).toBe(V1);
  });
});

describe('anneesDAnciennete', () => {
  it('compte les années révolues', () => {
    expect(anneesDAnciennete('2020-03-01', '2026-02-28')).toBe(5);
    expect(anneesDAnciennete('2020-03-01', '2026-03-01')).toBe(6);
  });

  it('rend zéro avant la date d’embauche', () => {
    expect(anneesDAnciennete('2027-01-01', '2026-01-01')).toBe(0);
  });

  it('attend le 1ᵉʳ mars pour un 29 février, hors année bissextile', () => {
    expect(anneesDAnciennete('2024-02-29', '2027-02-28')).toBe(2);
    expect(anneesDAnciennete('2024-02-29', '2027-03-01')).toBe(3);
  });
});

const BAREME: PalierAnciennete[] = [
  { ansMin: 0, demiJournees: 40 },
  { ansMin: 5, demiJournees: 44 },
  { ansMin: 10, demiJournees: 48 },
];

describe('palierPourAnciennete', () => {
  it('rend le dernier palier atteint', () => {
    expect(palierPourAnciennete(BAREME, 0)?.demiJournees).toBe(40);
    expect(palierPourAnciennete(BAREME, 4)?.demiJournees).toBe(40);
    expect(palierPourAnciennete(BAREME, 5)?.demiJournees).toBe(44);
    expect(palierPourAnciennete(BAREME, 30)?.demiJournees).toBe(48);
  });

  it('ne suppose pas le barème trié', () => {
    const melange = [...BAREME].reverse();
    expect(palierPourAnciennete(melange, 7)?.demiJournees).toBe(44);
  });

  it('ne rend rien si aucun palier n’est atteint', () => {
    expect(palierPourAnciennete([{ ansMin: 3, demiJournees: 40 }], 1)).toBeNull();
  });
});

describe('droitAnnuelDemiJournees', () => {
  const contexte = { dateEmbauche: '2018-04-01', ala: '2026-06-30' };

  it('rend le forfait tel quel', () => {
    expect(
      droitAnnuelDemiJournees(
        { mode: 'FORFAIT_ANNUEL', valeurDemiJournees: 44, bareme: [] },
        contexte,
      ),
    ).toBe(44);
  });

  it('annualise une acquisition mensuelle', () => {
    expect(
      droitAnnuelDemiJournees({ mode: 'MENSUEL', valeurDemiJournees: 4, bareme: [] }, contexte),
    ).toBe(48);
  });

  it('tient compte de la date d’embauche en mode ancienneté (CA-5)', () => {
    const regle = { mode: 'ANCIENNETE' as const, valeurDemiJournees: 0, bareme: BAREME };

    // Huit ans d'ancienneté au 30 juin 2026 : le palier des cinq ans.
    expect(droitAnnuelDemiJournees(regle, contexte)).toBe(44);
    // Le même employé, deux ans plus tôt : le palier de départ.
    expect(droitAnnuelDemiJournees(regle, { ...contexte, ala: '2022-06-30' })).toBe(40);
  });

  it('rend zéro quand le barème ne couvre pas l’ancienneté', () => {
    expect(
      droitAnnuelDemiJournees(
        { mode: 'ANCIENNETE', valeurDemiJournees: 0, bareme: [{ ansMin: 20, demiJournees: 50 }] },
        contexte,
      ),
    ).toBe(0);
  });
});
