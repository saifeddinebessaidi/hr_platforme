import { describe, expect, it } from 'vitest';
import {
  couleurCongeSchema,
  creerRegleAcquisitionSchema,
  creerTypeCongeSchema,
  definirJoursFeriesSchema,
  incoherencesDeRegle,
  modifierTypeCongeSchema,
  SPECIFICITE_CIBLE,
} from './politique.schema';

/**
 * Contrats de saisie de la politique de congés (HRP-056).
 *
 * L'écran (`HRP-057`) et l'API valident par les mêmes schémas : une règle
 * écrite une seule fois ne peut pas diverger entre les deux.
 */

const TYPE = {
  code: 'cp',
  libelle: 'Congé payé',
  couleur: '#2E7D32',
  decompteLeSolde: true,
  justificatifRequis: false,
  visibleDesCollegues: true,
  reportable: true,
  plafondReportDemiJournees: 10,
  modeDecompte: 'OUVRE' as const,
};

const REGLE = {
  typeCongeId: '01940000-0000-7000-8000-000000000001',
  cible: 'TOUS' as const,
  mode: 'FORFAIT_ANNUEL' as const,
  valeurDemiJournees: 44,
  bareme: [],
  dateEffet: '2026-01-01',
};

describe('creerTypeCongeSchema', () => {
  it('normalise le code en majuscules et la couleur en minuscules', () => {
    const type = creerTypeCongeSchema.parse(TYPE);
    expect(type.code).toBe('CP');
    expect(type.couleur).toBe('#2e7d32');
  });

  it('accepte les cinq indicateurs indépendamment (CA-1)', () => {
    const sansSolde = creerTypeCongeSchema.parse({
      ...TYPE,
      code: 'SANS_SOLDE',
      decompteLeSolde: false,
      justificatifRequis: true,
      visibleDesCollegues: false,
      reportable: false,
      plafondReportDemiJournees: null,
      modeDecompte: 'CALENDAIRE',
    });

    expect(sansSolde.decompteLeSolde).toBe(false);
    expect(sansSolde.justificatifRequis).toBe(true);
    expect(sansSolde.visibleDesCollegues).toBe(false);
    expect(sansSolde.modeDecompte).toBe('CALENDAIRE');
  });

  it('refuse une couleur qui n’est pas hexadécimale', () => {
    expect(couleurCongeSchema.safeParse('vert').success).toBe(false);
    expect(couleurCongeSchema.safeParse('#abc').success).toBe(false);
  });

  it('ne laisse pas renommer le code à la modification', () => {
    expect('code' in modifierTypeCongeSchema.parse({ code: 'AUTRE', libelle: 'Autre' })).toBe(
      false,
    );
  });
});

describe('creerRegleAcquisitionSchema', () => {
  it('accepte une règle pour tous sans entité visée', () => {
    expect(creerRegleAcquisitionSchema.safeParse(REGLE).success).toBe(true);
  });

  it('refuse une cible nommée sans entité, et une entité sans cible', () => {
    expect(creerRegleAcquisitionSchema.safeParse({ ...REGLE, cible: 'SITE' }).success).toBe(false);
    expect(
      creerRegleAcquisitionSchema.safeParse({
        ...REGLE,
        cibleId: '01940000-0000-7000-8000-000000000002',
      }).success,
    ).toBe(false);
  });

  it('exige un barème en mode ancienneté, et l’interdit ailleurs', () => {
    expect(creerRegleAcquisitionSchema.safeParse({ ...REGLE, mode: 'ANCIENNETE' }).success).toBe(
      false,
    );
    expect(
      creerRegleAcquisitionSchema.safeParse({
        ...REGLE,
        bareme: [{ ansMin: 0, demiJournees: 40 }],
      }).success,
    ).toBe(false);
  });

  it('exige un barème strictement croissant partant de zéro', () => {
    const avec = (bareme: { ansMin: number; demiJournees: number }[]) =>
      creerRegleAcquisitionSchema.safeParse({ ...REGLE, mode: 'ANCIENNETE', bareme }).success;

    expect(avec([{ ansMin: 2, demiJournees: 40 }])).toBe(false);
    expect(
      avec([
        { ansMin: 0, demiJournees: 40 },
        { ansMin: 0, demiJournees: 44 },
      ]),
    ).toBe(false);
    expect(
      avec([
        { ansMin: 0, demiJournees: 40 },
        { ansMin: 5, demiJournees: 44 },
      ]),
    ).toBe(true);
  });
});

describe('incoherencesDeRegle', () => {
  it('nomme le champ fautif, pour que l’écran le désigne', () => {
    const problemes = incoherencesDeRegle({
      cible: 'SITE',
      cibleId: null,
      mode: 'FORFAIT_ANNUEL',
      bareme: [],
    });

    expect(problemes).toHaveLength(1);
    expect(problemes[0]?.path).toEqual(['cibleId']);
  });
});

describe('SPECIFICITE_CIBLE', () => {
  it('ordonne du plus large au plus spécifique', () => {
    expect(SPECIFICITE_CIBLE.GRADE).toBeGreaterThan(SPECIFICITE_CIBLE.DEPARTEMENT);
    expect(SPECIFICITE_CIBLE.DEPARTEMENT).toBeGreaterThan(SPECIFICITE_CIBLE.SITE);
    expect(SPECIFICITE_CIBLE.SITE).toBeGreaterThan(SPECIFICITE_CIBLE.TOUS);
  });
});

describe('definirJoursFeriesSchema', () => {
  it('prend la liste entière, jamais un delta', () => {
    const resultat = definirJoursFeriesSchema.parse({
      jours: [
        { date: '2026-01-01', libelle: 'Jour de l’An', chome: true },
        { date: '2026-03-20', libelle: 'Fête de l’Indépendance', chome: false },
      ],
    });

    expect(resultat.jours).toHaveLength(2);
  });

  it('refuse une date qui n’est pas une date civile', () => {
    expect(
      definirJoursFeriesSchema.safeParse({
        jours: [{ date: '01/01/2026', libelle: 'Jour de l’An', chome: true }],
      }).success,
    ).toBe(false);
  });
});
