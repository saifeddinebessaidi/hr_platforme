import { describe, expect, it } from 'vitest';
import {
  arbitrerLesCibles,
  regleApplicablePourEmploye,
  regleVisePopulation,
  type RegleCiblee,
} from './priorite';

/**
 * Priorité entre règles d'acquisition qui se chevauchent (HRP-057, CA-6).
 *
 * Éprouvée **sans base** : c'est un tri par spécificité et une comparaison de
 * dates, et la monter sur une entreprise réelle n'apprendrait rien de plus.
 */

const SITE = '01940000-0000-7000-8000-0000000000s1';
const DEPARTEMENT = '01940000-0000-7000-8000-0000000000d1';
const GRADE = '01940000-0000-7000-8000-0000000000g1';

const POPULATION = { siteId: SITE, departementId: DEPARTEMENT, gradeId: GRADE };

const regle = (
  cible: RegleCiblee['cible'],
  cibleId: string | null,
  dateEffet: string,
  version = 1,
): RegleCiblee => ({ cible, cibleId, dateEffet, version });

describe('regleVisePopulation', () => {
  it('vise tout le monde quand la cible est « tous »', () => {
    expect(regleVisePopulation({ cible: 'TOUS', cibleId: null }, POPULATION)).toBe(true);
  });

  it('ne vise que la population exacte, sans héritage', () => {
    expect(regleVisePopulation({ cible: 'SITE', cibleId: SITE }, POPULATION)).toBe(true);
    expect(regleVisePopulation({ cible: 'SITE', cibleId: 'autre' }, POPULATION)).toBe(false);
  });

  it('ne vise pas un employé sans rattachement', () => {
    expect(
      regleVisePopulation(
        { cible: 'GRADE', cibleId: GRADE },
        { siteId: null, departementId: null, gradeId: null },
      ),
    ).toBe(false);
  });
});

describe('regleApplicablePourEmploye', () => {
  it('fait gagner la plus spécifique : grade, puis département, puis site, puis tous', () => {
    const regles = [
      regle('TOUS', null, '2026-01-01'),
      regle('SITE', SITE, '2026-01-01'),
      regle('DEPARTEMENT', DEPARTEMENT, '2026-01-01'),
      regle('GRADE', GRADE, '2026-01-01'),
    ];

    expect(regleApplicablePourEmploye(regles, POPULATION, '2026-06-01')?.cible).toBe('GRADE');
    expect(regleApplicablePourEmploye(regles.slice(0, 3), POPULATION, '2026-06-01')?.cible).toBe(
      'DEPARTEMENT',
    );
    expect(regleApplicablePourEmploye(regles.slice(0, 2), POPULATION, '2026-06-01')?.cible).toBe(
      'SITE',
    );
  });

  it('ignore une population dont aucune version n’a encore pris effet', () => {
    // Le piège : prendre d'abord la population la plus spécifique puis y
    // chercher une version laisserait l'employé sans règle du tout.
    const regles = [regle('TOUS', null, '2026-01-01'), regle('GRADE', GRADE, '2027-01-01')];

    expect(regleApplicablePourEmploye(regles, POPULATION, '2026-06-01')?.cible).toBe('TOUS');
    expect(regleApplicablePourEmploye(regles, POPULATION, '2027-06-01')?.cible).toBe('GRADE');
  });

  it('choisit la dernière version en vigueur dans la population retenue', () => {
    const regles = [regle('SITE', SITE, '2026-01-01', 1), regle('SITE', SITE, '2026-09-01', 2)];

    expect(regleApplicablePourEmploye(regles, POPULATION, '2026-06-01')?.version).toBe(1);
    expect(regleApplicablePourEmploye(regles, POPULATION, '2026-10-01')?.version).toBe(2);
  });

  it('ne rend rien quand aucune règle ne vise l’employé', () => {
    expect(
      regleApplicablePourEmploye([regle('SITE', 'autre', '2026-01-01')], POPULATION, '2026-06-01'),
    ).toBeNull();
  });
});

describe('arbitrerLesCibles', () => {
  it('dit ce qu’une règle supplante et ce qui la supplante', () => {
    const arbitrage = arbitrerLesCibles({ cible: 'DEPARTEMENT', cibleId: DEPARTEMENT }, [
      { cible: 'TOUS', cibleId: null },
      { cible: 'SITE', cibleId: SITE },
      { cible: 'GRADE', cibleId: GRADE },
    ]);

    expect(arbitrage.supplante.map((cible) => cible.cible)).toEqual(['TOUS', 'SITE']);
    expect(arbitrage.supplanteePar.map((cible) => cible.cible)).toEqual(['GRADE']);
  });

  it('ignore les populations de même spécificité : elles ne se chevauchent pas', () => {
    // Un employé n'a qu'un site : deux règles de site ne se disputent personne.
    const arbitrage = arbitrerLesCibles({ cible: 'SITE', cibleId: SITE }, [
      { cible: 'SITE', cibleId: 'autre' },
      { cible: 'SITE', cibleId: SITE },
    ]);

    expect(arbitrage.supplante).toEqual([]);
    expect(arbitrage.supplanteePar).toEqual([]);
  });
});
