import { describe, expect, it } from 'vitest';
import {
  aDesCriteresEcartes,
  comparerPeriodes,
  criteresDepuisLeDetail,
  rupturesDeModele,
  type CritereEvalue,
  type PeriodeEvaluee,
} from './historique';

/**
 * Historique de performance (HRP-094, `EXI-PER-09`).
 *
 * Deux questions portent cette suite : **le changement de version se
 * voit-il** (`CA-3`), et **les critères communs s'apparient-ils** alors que
 * versionner une grille duplique leurs identifiants (`HRP-075`) ?
 */

const critere = (
  libelle: string,
  noteCentiemes: number | null,
  options: { ponderation?: number; nonApplicable?: boolean } = {},
): CritereEvalue => ({
  libelle,
  ponderationCentiemes: options.ponderation ?? 5_000,
  noteCentiemes,
  nonApplicable: options.nonApplicable ?? false,
});

const periode = (modifications: Partial<PeriodeEvaluee> = {}): PeriodeEvaluee => ({
  evaluationId: 'e-1',
  campagneId: 'c-1',
  campagne: 'Entretiens 2026',
  periodeDebut: '2026-01-01',
  periodeFin: '2026-12-31',
  modeleId: 'm-1',
  modele: 'Entretien annuel',
  modeleVersion: 1,
  echelleMaximum: 5,
  scoreCentiemes: 400,
  pourcentageDixiemes: 800,
  evaluateur: 'Leïla Ben Salah',
  finaliseeLe: '2027-01-15',
  redistribue: false,
  criteres: [critere('Qualité du travail', 400), critere('Autonomie', 400)],
  ...modifications,
});

describe('rupturesDeModele — HRP-094, CA-3', () => {
  it('marque la période dont la grille diffère de la précédente', () => {
    const ruptures = rupturesDeModele([
      periode({ evaluationId: 'e-1', modeleId: 'm-1' }),
      periode({ evaluationId: 'e-2', modeleId: 'm-1' }),
      periode({ evaluationId: 'e-3', modeleId: 'm-2' }),
      periode({ evaluationId: 'e-4', modeleId: 'm-2' }),
    ]);

    expect(ruptures).toEqual(['e-3']);
  });

  it('ne marque jamais la première : il n’y a rien avant elle', () => {
    expect(rupturesDeModele([periode()])).toEqual([]);
    expect(rupturesDeModele([])).toEqual([]);
  });
});

describe('comparerPeriodes — HRP-094, CA-2', () => {
  it('rend l’évolution par critère à grille égale', () => {
    const avant = periode({
      evaluationId: 'e-1',
      criteres: [critere('Qualité du travail', 300), critere('Autonomie', 400)],
    });
    const apres = periode({
      evaluationId: 'e-2',
      pourcentageDixiemes: 900,
      criteres: [critere('Qualité du travail', 400), critere('Autonomie', 350)],
    });

    const comparaison = comparerPeriodes(avant, apres);

    expect(comparaison.memeModele).toBe(true);
    expect(comparaison.avertissements).toEqual([]);
    expect(comparaison.ecartPourcentageDixiemes).toBe(100);
    expect(comparaison.criteres).toEqual([
      {
        libelle: 'Qualité du travail',
        avantCentiemes: 300,
        apresCentiemes: 400,
        ecartCentiemes: 100,
        etat: 'COMPARABLE',
      },
      {
        libelle: 'Autonomie',
        avantCentiemes: 400,
        apresCentiemes: 350,
        // Un recul est négatif : l'écart est `après − avant`.
        ecartCentiemes: -50,
        etat: 'COMPARABLE',
      },
    ]);
  });

  it('signale un critère sans objet plutôt que de le compter comme un recul — CA-6', () => {
    const comparaison = comparerPeriodes(
      periode({ criteres: [critere('Encadrement', 400)] }),
      periode({
        evaluationId: 'e-2',
        criteres: [critere('Encadrement', null, { nonApplicable: true })],
      }),
    );

    expect(comparaison.criteres[0]).toMatchObject({
      etat: 'NON_APPLICABLE',
      ecartCentiemes: null,
    });
  });

  it('distingue « non noté » de « sans objet »', () => {
    const comparaison = comparerPeriodes(
      periode({ criteres: [critere('Autonomie', 400)] }),
      periode({ evaluationId: 'e-2', criteres: [critere('Autonomie', null)] }),
    );

    expect(comparaison.criteres[0]?.etat).toBe('NON_NOTE');
  });
});

describe('comparerPeriodes — HRP-094, CA-3', () => {
  it('apparie par libellé : versionner une grille duplique les identifiants', () => {
    // Les deux grilles n'ont aucun critère en commun par `id` ; c'est le
    // libellé qui les rapproche, aux accents et à la casse près.
    const avant = periode({
      modeleId: 'm-1',
      criteres: [critere('Qualité du travail', 300), critere('Ponctualité', 500)],
    });
    const apres = periode({
      evaluationId: 'e-2',
      modeleId: 'm-2',
      modeleVersion: 2,
      criteres: [critere('QUALITE DU TRAVAIL', 400), critere('Esprit d’équipe', 450)],
    });

    const comparaison = comparerPeriodes(avant, apres);

    expect(comparaison.memeModele).toBe(false);
    expect(comparaison.avertissements).toEqual(['MODELE_DIFFERENT']);
    expect(comparaison.criteres).toHaveLength(1);
    expect(comparaison.criteres[0]).toMatchObject({
      // Le nom d'aujourd'hui, celui de la période récente.
      libelle: 'QUALITE DU TRAVAIL',
      ecartCentiemes: 100,
    });
    expect(comparaison.seulementAvant).toEqual(['Ponctualité']);
    expect(comparaison.seulementApres).toEqual(['Esprit d’équipe']);
  });

  it('refuse d’apparier un libellé ambigu plutôt que de comparer au hasard', () => {
    const avant = periode({
      criteres: [critere('Qualité', 300), critere('qualité', 500)],
    });
    const apres = periode({ evaluationId: 'e-2', criteres: [critere('Qualité', 400)] });

    const comparaison = comparerPeriodes(avant, apres);

    expect(comparaison.criteres).toEqual([]);
    expect(comparaison.seulementAvant).toEqual(['Qualité', 'qualité']);
    expect(comparaison.seulementApres).toEqual(['Qualité']);
  });

  it('ne soustrait pas deux notes posées sur deux échelles', () => {
    const avant = periode({ echelleMaximum: 5, criteres: [critere('Autonomie', 400)] });
    const apres = periode({
      evaluationId: 'e-2',
      modeleId: 'm-2',
      echelleMaximum: 10,
      pourcentageDixiemes: 850,
      criteres: [critere('Autonomie', 800)],
    });

    const comparaison = comparerPeriodes(avant, apres);

    expect(comparaison.avertissements).toEqual(['MODELE_DIFFERENT', 'ECHELLE_DIFFERENTE']);
    expect(comparaison.criteres[0]).toMatchObject({
      avantCentiemes: 400,
      apresCentiemes: 800,
      ecartCentiemes: null,
      etat: 'COMPARABLE',
    });
    // Le pourcentage, lui, se compare : il est sans unité des deux côtés.
    expect(comparaison.ecartPourcentageDixiemes).toBe(50);
  });
});

describe('criteresDepuisLeDetail — HRP-094, HRP-083', () => {
  const detail = {
    redistribue: true,
    contributions: [
      { libelle: 'Autonomie', ponderationCentiemes: 3_000, noteCentiemes: 400 },
      { libelle: 'Qualité', ponderationCentiemes: 5_000, noteCentiemes: 350 },
    ],
    criteresExclus: [{ libelle: 'Encadrement', ponderationCentiemes: 2_000 }],
    criteresManquants: [{ libelle: 'Initiative', ponderationCentiemes: 1_000 }],
  };

  it('réunit les trois listes du détail figé, pondération décroissante', () => {
    expect(criteresDepuisLeDetail(detail)).toEqual([
      { libelle: 'Qualité', ponderationCentiemes: 5_000, noteCentiemes: 350, nonApplicable: false },
      {
        libelle: 'Autonomie',
        ponderationCentiemes: 3_000,
        noteCentiemes: 400,
        nonApplicable: false,
      },
      {
        libelle: 'Encadrement',
        ponderationCentiemes: 2_000,
        noteCentiemes: null,
        nonApplicable: true,
      },
      {
        libelle: 'Initiative',
        ponderationCentiemes: 1_000,
        noteCentiemes: null,
        nonApplicable: false,
      },
    ]);
  });

  it('rend une liste vide plutôt que d’inventer ce qui ne se relit pas', () => {
    expect(criteresDepuisLeDetail(null)).toEqual([]);
    expect(criteresDepuisLeDetail({ contributions: 'trois' })).toEqual([]);
  });

  it('dit si des critères ont été écartés — CA-6', () => {
    expect(aDesCriteresEcartes(detail)).toBe(true);
    expect(aDesCriteresEcartes({ contributions: [] })).toBe(false);
  });
});
