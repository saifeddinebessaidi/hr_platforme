import { describe, expect, it } from 'vitest';
import {
  EVALUATEURS_CALIBRATION_MAX,
  JUSTIFICATION_CALIBRATION_MIN,
  ajustementCalibrationSchema,
  creerSessionCalibrationSchema,
  decisionValidationSchema,
  distributionCalibration,
  parametresEvaluationSchema,
  resoudreValideurN2,
  retenueAvantFinalisation,
  type LigneDistribution,
} from './calibration';

/**
 * Validation N+2 et calibration (`HRP-135`) — ce qui se décide sans la base :
 * qui valide, ce qui retient une copie, la distribution, et les schémas.
 */

const UUID_A = '01900000-0000-7000-8000-00000000000a';
const UUID_B = '01900000-0000-7000-8000-00000000000b';

describe('resoudreValideurN2 — CA-1, CA-2', () => {
  it('désigne le manager de l’évaluateur quand il a un compte utilisable — CA-1', () => {
    expect(resoudreValideurN2({ employeId: 'n2', compteActif: true }, 'evalue', 'manager')).toEqual(
      { source: 'N2', employeId: 'n2' },
    );
  });

  it('se replie sur les RH sans N+2, ou sans compte utilisable — CA-2', () => {
    expect(resoudreValideurN2(null, 'evalue', 'manager')).toEqual({ source: 'RH' });
    expect(
      resoudreValideurN2({ employeId: 'n2', compteActif: false }, 'evalue', 'manager'),
    ).toEqual({ source: 'RH' });
  });

  it('écarte un N+2 qui serait l’évalué ou l’évaluateur (RG-EVA-02)', () => {
    expect(resoudreValideurN2({ employeId: 'x', compteActif: true }, 'x', 'manager')).toEqual({
      source: 'RH',
    });
    expect(resoudreValideurN2({ employeId: 'x', compteActif: true }, 'evalue', 'x')).toEqual({
      source: 'RH',
    });
  });

  it('accepte une copie sans évaluateur', () => {
    expect(resoudreValideurN2({ employeId: 'n2', compteActif: true }, 'evalue', null)).toEqual({
      source: 'N2',
      employeId: 'n2',
    });
  });
});

describe('retenueAvantFinalisation — CA-6, CA-8', () => {
  it('ne retient rien sans étape N+2 ni séance ouverte : le circuit de R1 — CA-8', () => {
    expect(
      retenueAvantFinalisation({
        validationExigee: false,
        valideeLe: null,
        enCalibrationOuverte: false,
      }),
    ).toBeNull();
  });

  it('retient une copie non encore validée', () => {
    expect(
      retenueAvantFinalisation({
        validationExigee: true,
        valideeLe: null,
        enCalibrationOuverte: false,
      }),
    ).toBe('VALIDATION_ATTENDUE');
  });

  it('la validation attendue passe avant la séance', () => {
    expect(
      retenueAvantFinalisation({
        validationExigee: true,
        valideeLe: null,
        enCalibrationOuverte: true,
      }),
    ).toBe('VALIDATION_ATTENDUE');
  });

  it('retient une copie validée tant qu’une séance est ouverte', () => {
    expect(
      retenueAvantFinalisation({
        validationExigee: true,
        valideeLe: new Date('2027-01-01T00:00:00.000Z'),
        enCalibrationOuverte: true,
      }),
    ).toBe('EN_CALIBRATION');
    expect(
      retenueAvantFinalisation({
        validationExigee: true,
        valideeLe: '2027-01-01T00:00:00.000Z',
        enCalibrationOuverte: false,
      }),
    ).toBeNull();
  });
});

describe('distributionCalibration — CA-3', () => {
  const ligne = (
    evaluateur: string | null,
    departement: string | null,
    score: number | null,
  ): LigneDistribution => ({
    evaluateurId: evaluateur,
    evaluateurNom: evaluateur === null ? '—' : `Manager ${evaluateur}`,
    departementId: departement,
    departementNom: departement === null ? 'Sans département' : `Département ${departement}`,
    scoreCentiemes: score,
  });

  it('rend une distribution vide sans copie', () => {
    expect(distributionCalibration([])).toEqual({
      effectif: 0,
      moyenneCentiemes: null,
      parEvaluateur: [],
      parDepartement: [],
    });
  });

  it('situe chaque manager et chaque département par rapport à la moyenne de la séance', () => {
    const distribution = distributionCalibration([
      ligne('A', 'X', 300),
      ligne('A', 'X', 350),
      ligne('B', 'Y', 450),
      ligne('B', 'X', 400),
    ]);

    // Moyenne de la séance : 1500 / 4 = 375.
    expect(distribution.effectif).toBe(4);
    expect(distribution.moyenneCentiemes).toBe(375);
    expect(distribution.parEvaluateur).toEqual([
      {
        cle: 'A',
        libelle: 'Manager A',
        effectif: 2,
        notees: 2,
        moyenneCentiemes: 325,
        minCentiemes: 300,
        maxCentiemes: 350,
        ecartCentiemes: -50,
      },
      {
        cle: 'B',
        libelle: 'Manager B',
        effectif: 2,
        notees: 2,
        moyenneCentiemes: 425,
        minCentiemes: 400,
        maxCentiemes: 450,
        ecartCentiemes: 50,
      },
    ]);
    // X : (300 + 350 + 400) / 3 = 350 ; Y : 450.
    expect(distribution.parDepartement.map((g) => [g.cle, g.moyenneCentiemes])).toEqual([
      ['X', 350],
      ['Y', 450],
    ]);
    expect(distribution.parDepartement.map((g) => g.ecartCentiemes)).toEqual([-25, 75]);
  });

  it('arrondit en entier, au seul résultat (ADR 0001)', () => {
    // 100 + 101 + 101 = 302 / 3 = 100,67 → 101.
    const distribution = distributionCalibration([
      ligne('A', 'X', 100),
      ligne('A', 'X', 101),
      ligne('A', 'X', 101),
    ]);
    expect(distribution.moyenneCentiemes).toBe(101);
    expect(Number.isInteger(distribution.parEvaluateur[0]?.moyenneCentiemes)).toBe(true);
  });

  it('une copie sans score ne compte pas pour zéro (HRP-083)', () => {
    const distribution = distributionCalibration([ligne('A', 'X', 400), ligne('B', 'X', null)]);
    expect(distribution.effectif).toBe(2);
    expect(distribution.moyenneCentiemes).toBe(400);
    const sansScore = distribution.parEvaluateur.find((g) => g.cle === 'B');
    expect(sansScore).toMatchObject({
      effectif: 1,
      notees: 0,
      moyenneCentiemes: null,
      minCentiemes: null,
      maxCentiemes: null,
      ecartCentiemes: null,
    });
    expect(distribution.parDepartement[0]).toMatchObject({ effectif: 2, notees: 1 });
  });

  it('sans aucun score, aucun écart n’est inventé', () => {
    const distribution = distributionCalibration([ligne('A', 'X', null)]);
    expect(distribution.moyenneCentiemes).toBeNull();
    expect(distribution.parEvaluateur[0]?.ecartCentiemes).toBeNull();
  });

  it('regroupe les copies sans évaluateur ni département sous une clé nulle', () => {
    const distribution = distributionCalibration([
      ligne(null, null, 200),
      ligne(null, null, 400),
      ligne('A', 'X', 300),
    ]);
    const orphelines = distribution.parEvaluateur.find((g) => g.cle === null);
    expect(orphelines).toMatchObject({ libelle: '—', effectif: 2, moyenneCentiemes: 300 });
    expect(distribution.parDepartement.find((g) => g.cle === null)).toMatchObject({
      libelle: 'Sans département',
      effectif: 2,
    });
  });

  it('ne propose aucun ajustement : elle situe, elle ne juge pas (HRP-089)', () => {
    const distribution = distributionCalibration([ligne('A', 'X', 300), ligne('B', 'X', 500)]);
    for (const groupe of distribution.parEvaluateur) {
      expect(Object.keys(groupe).sort()).toEqual(
        [
          'cle',
          'ecartCentiemes',
          'effectif',
          'libelle',
          'maxCentiemes',
          'minCentiemes',
          'moyenneCentiemes',
          'notees',
        ].sort(),
      );
    }
  });
});

describe('schémas — CA-4, CA-8', () => {
  it('paramètres : deux booléens, rien d’autre', () => {
    expect(
      parametresEvaluationSchema.safeParse({ validationN2: true, calibration: false }).success,
    ).toBe(true);
    expect(
      parametresEvaluationSchema.safeParse({ validationN2: true, calibration: false, autre: 1 })
        .success,
    ).toBe(false);
  });

  it('décision : renvoyer exige un motif de vingt caractères, valider non', () => {
    expect(decisionValidationSchema.safeParse({ decision: 'VALIDER' }).success).toBe(true);
    expect(decisionValidationSchema.safeParse({ decision: 'RENVOYER' }).success).toBe(false);
    expect(
      decisionValidationSchema.safeParse({ decision: 'RENVOYER', motif: 'Trop court' }).success,
    ).toBe(false);
    expect(
      decisionValidationSchema.safeParse({
        decision: 'RENVOYER',
        motif: 'Les objectifs ne sont pas commentés.',
      }).success,
    ).toBe(true);
    expect(decisionValidationSchema.safeParse({ decision: 'APPROUVER' }).success).toBe(false);
  });

  it('ajustement : justification obligatoire, score entier — CA-4', () => {
    const base = { evaluationId: UUID_A, scoreCentiemes: 350 };
    expect(
      ajustementCalibrationSchema.safeParse({
        ...base,
        justification: 'x'.repeat(JUSTIFICATION_CALIBRATION_MIN),
      }).success,
    ).toBe(true);
    expect(
      ajustementCalibrationSchema.safeParse({
        ...base,
        justification: 'x'.repeat(JUSTIFICATION_CALIBRATION_MIN - 1),
      }).success,
    ).toBe(false);
    expect(ajustementCalibrationSchema.safeParse(base).success).toBe(false);
    expect(
      ajustementCalibrationSchema.safeParse({
        ...base,
        scoreCentiemes: 350.5,
        justification: 'x'.repeat(JUSTIFICATION_CALIBRATION_MIN),
      }).success,
    ).toBe(false);
  });

  it('session : des managers distincts, au moins un, au plus cinquante', () => {
    const base = { campagneId: UUID_A, nom: 'Séance' };
    expect(
      creerSessionCalibrationSchema.safeParse({ ...base, evaluateurs: [UUID_B] }).success,
    ).toBe(true);
    expect(creerSessionCalibrationSchema.safeParse({ ...base, evaluateurs: [] }).success).toBe(
      false,
    );
    expect(
      creerSessionCalibrationSchema.safeParse({ ...base, evaluateurs: [UUID_B, UUID_B] }).success,
    ).toBe(false);
    const trop = Array.from(
      { length: EVALUATEURS_CALIBRATION_MAX + 1 },
      (_, i) => `01900000-0000-7000-8000-${String(i).padStart(12, '0')}`,
    );
    expect(creerSessionCalibrationSchema.safeParse({ ...base, evaluateurs: trop }).success).toBe(
      false,
    );
  });
});
