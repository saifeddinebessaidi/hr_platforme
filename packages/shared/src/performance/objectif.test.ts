import { describe, expect, it } from 'vitest';
import {
  CRITERE_REUSSITE_MIN,
  ISSUES_OBJECTIF,
  STATUTS_OBJECTIF,
  cloturerObjectifSchema,
  creerObjectifSchema,
  jalonEchu,
  mettreAJourObjectifSchema,
  modifierObjectifSchema,
  objectifClos,
  objectifDeLaPeriode,
  propositionALaCloture,
} from './objectif';

const BASE = {
  intitule: 'Réduire les retours',
  critereReussite: 'Taux de retour sous 2 %',
  echeance: '2027-06-30',
};

describe('HRP-126 CA-1 — critère de réussite et échéance obligatoires', () => {
  it('accepte un objectif complet, jalons vides par défaut', () => {
    const lu = creerObjectifSchema.parse(BASE);
    expect(lu.jalons).toEqual([]);
  });

  it('refuse un critère absent ou trop court pour être suivi', () => {
    const { critereReussite: _critere, ...sansCritere } = BASE;
    expect(creerObjectifSchema.safeParse(sansCritere).success).toBe(false);
    expect(
      creerObjectifSchema.safeParse({
        ...BASE,
        critereReussite: 'x'.repeat(CRITERE_REUSSITE_MIN - 1),
      }).success,
    ).toBe(false);
    // Les espaces ne comptent pas : « OK » entouré de blancs reste « OK ».
    expect(
      creerObjectifSchema.safeParse({ ...BASE, critereReussite: '    OK      ' }).success,
    ).toBe(false);
  });

  it("refuse une échéance absente ou qui n'est pas une date civile", () => {
    const { echeance: _echeance, ...sansEcheance } = BASE;
    expect(creerObjectifSchema.safeParse(sansEcheance).success).toBe(false);
    expect(creerObjectifSchema.safeParse({ ...BASE, echeance: '30/06/2027' }).success).toBe(false);
  });

  it('la compétence visée voyage avec son niveau, ou pas du tout', () => {
    expect(
      creerObjectifSchema.safeParse({
        ...BASE,
        competenceVisee: { competenceId: '01930000-0000-7000-8000-000000000001' },
      }).success,
    ).toBe(false);
  });

  it('refuse un champ inconnu plutôt que de l’ignorer', () => {
    expect(creerObjectifSchema.safeParse({ ...BASE, employeId: 'x' }).success).toBe(false);
    expect(modifierObjectifSchema.safeParse({ statut: 'ATTEINT' }).success).toBe(false);
  });
});

describe('HRP-126 CA-3 — mise à jour', () => {
  it("l'avancement est un pourcentage entier, de 0 à 100", () => {
    expect(mettreAJourObjectifSchema.safeParse({ avancement: 35 }).success).toBe(true);
    expect(mettreAJourObjectifSchema.safeParse({ avancement: 35.4 }).success).toBe(false);
    expect(mettreAJourObjectifSchema.safeParse({ avancement: 101 }).success).toBe(false);
  });
});

describe('HRP-126 — clôture : une issue déclarée', () => {
  it('les issues sont tous les statuts sauf « en cours »', () => {
    expect([...ISSUES_OBJECTIF]).toEqual(STATUTS_OBJECTIF.filter((s) => s !== 'EN_COURS'));
    expect(cloturerObjectifSchema.safeParse({ issue: 'EN_COURS' }).success).toBe(false);
  });

  it('CA-8 — seul « en cours » se réécrit', () => {
    expect(objectifClos('EN_COURS')).toBe(false);
    for (const issue of ISSUES_OBJECTIF) expect(objectifClos(issue)).toBe(true);
  });

  it('CA-5 — une compétence n’est proposée que pour un objectif atteint qui en visait une', () => {
    expect(propositionALaCloture('ATTEINT', true)).toBe('PROPOSEE');
    expect(propositionALaCloture('ATTEINT', false)).toBeNull();
    expect(propositionALaCloture('NON_ATTEINT', true)).toBeNull();
    expect(propositionALaCloture('ABANDONNE', true)).toBeNull();
  });
});

describe('HRP-126 CA-4 — jalon échu', () => {
  it("échu la veille au plus tard ; le jour même, il ne l'est pas encore", () => {
    expect(jalonEchu({ statut: 'A_FAIRE', echeance: '2027-01-10' }, '2027-01-10')).toBe(false);
    expect(jalonEchu({ statut: 'A_FAIRE', echeance: '2027-01-10' }, '2027-01-11')).toBe(true);
  });

  it('un jalon atteint ou constaté non atteint n’est plus « échu »', () => {
    expect(jalonEchu({ statut: 'ATTEINT', echeance: '2020-01-01' }, '2027-01-11')).toBe(false);
    expect(jalonEchu({ statut: 'NON_ATTEINT', echeance: '2020-01-01' }, '2027-01-11')).toBe(false);
  });
});

describe('HRP-126 CA-6 — objectif de la période évaluée', () => {
  const periode = { debut: '2027-01-01', fin: '2027-12-31' };

  it('fixé avant la fin et échéant après le début : il la recoupe, bornes comprises', () => {
    expect(objectifDeLaPeriode({ fixeLe: '2027-03-01', echeance: '2027-12-01' }, periode)).toBe(
      true,
    );
    expect(objectifDeLaPeriode({ fixeLe: '2027-12-31', echeance: '2027-01-01' }, periode)).toBe(
      true,
    );
  });

  it('fixé après la période, ou échu avant elle : hors champ', () => {
    expect(objectifDeLaPeriode({ fixeLe: '2028-01-01', echeance: '2028-06-01' }, periode)).toBe(
      false,
    );
    expect(objectifDeLaPeriode({ fixeLe: '2026-01-01', echeance: '2026-12-31' }, periode)).toBe(
      false,
    );
  });
});
