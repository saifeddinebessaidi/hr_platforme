import { describe, expect, it } from 'vitest';
import { STATUTS_EVALUATION } from './campagne.schema';
import {
  ENTRETIEN_OUVERT_PAR_STATUT,
  STATUTS_ACTION,
  STATUTS_ACTION_OUVERTS,
  VERDICTS_ENTRETIEN,
  actionDeveloppementSchema,
  actionEnRetard,
  avancementActionSchema,
  entretienOuvert,
  entretienSchema,
  verdictEntretien,
} from './entretien';

const DESIGNATION = {
  evalueId: 'emp-1',
  managerActuelId: 'mgr-2',
  evaluateurId: 'mgr-1',
};

describe('HRP-091 — CA-7, quand un entretien peut exister', () => {
  it('couvre tous les statuts, sans négation', () => {
    expect(Object.keys(ENTRETIEN_OUVERT_PAR_STATUT).sort()).toEqual([...STATUTS_EVALUATION].sort());
  });

  it('n’ouvre que la finalisée', () => {
    expect(STATUTS_EVALUATION.filter(entretienOuvert)).toEqual(['FINALISEE']);
  });

  it('une évaluation sans suite n’a pas d’entretien', () => {
    // `NON_REALISEE` et `ANNULEE` sont des fins de parcours : « tout sauf
    // brouillon » les aurait ouvertes.
    expect(entretienOuvert('NON_REALISEE')).toBe(false);
    expect(entretienOuvert('ANNULEE')).toBe(false);
  });
});

describe('HRP-091 — CA-1, CA-5 : qui conduit, qui lit', () => {
  it('le manager du jour conduit', () => {
    expect(verdictEntretien(DESIGNATION, 'mgr-2')).toBe('CONDUCTEUR');
  });

  it('l’évaluateur figé conduit aussi : une mutation ne referme pas un entretien', () => {
    expect(verdictEntretien(DESIGNATION, 'mgr-1')).toBe('CONDUCTEUR');
  });

  it('l’évalué lit, il ne rédige pas', () => {
    expect(verdictEntretien(DESIGNATION, 'emp-1')).toBe('EVALUE');
  });

  it('l’évalué l’emporte sur tout, même s’il était son propre manager', () => {
    // `RG-EVA-02` exclut la situation et un `CHECK` la refuse (`HRP-085`) ;
    // « pas censé exister » n'est pas une décision (`HRP-088`).
    expect(verdictEntretien({ evalueId: 'x', managerActuelId: 'x', evaluateurId: 'x' }, 'x')).toBe(
      'EVALUE',
    );
  });

  it('quiconque d’autre est un tiers', () => {
    expect(verdictEntretien(DESIGNATION, 'rh-1')).toBe('TIERS');
  });

  it('un évalué sans manager ni évaluateur ne laisse personne conduire', () => {
    const orphelin = { evalueId: 'emp-1', managerActuelId: null, evaluateurId: null };
    expect(verdictEntretien(orphelin, 'mgr-2')).toBe('TIERS');
  });

  it('ne rend que des verdicts déclarés', () => {
    for (const acteur of ['emp-1', 'mgr-1', 'mgr-2', 'rh-1']) {
      expect(VERDICTS_ENTRETIEN).toContain(verdictEntretien(DESIGNATION, acteur));
    }
  });
});

describe('HRP-091 — CA-4, le retard', () => {
  const action = (statut: (typeof STATUTS_ACTION)[number], echeance = '2028-03-01') => ({
    echeance,
    statut,
  });

  it('l’échéance est atteinte, pas dépassée', () => {
    expect(actionEnRetard(action('A_FAIRE'), '2028-03-01')).toBe(true);
    expect(actionEnRetard(action('A_FAIRE'), '2028-02-29')).toBe(false);
  });

  it('une action faite n’est jamais en retard', () => {
    expect(actionEnRetard(action('FAITE'), '2029-01-01')).toBe(false);
  });

  it('une action abandonnée non plus : ce n’est pas un reproche à son responsable', () => {
    expect(actionEnRetard(action('ABANDONNEE'), '2029-01-01')).toBe(false);
  });

  it('les statuts ouverts sont déclarés, pas déduits par négation', () => {
    expect(STATUTS_ACTION_OUVERTS.every((statut) => STATUTS_ACTION.includes(statut))).toBe(true);
    expect(STATUTS_ACTION.filter((statut) => actionEnRetard(action(statut), '2029-01-01'))).toEqual(
      [...STATUTS_ACTION_OUVERTS],
    );
  });
});

describe('HRP-091 — ce que les corps acceptent', () => {
  it('CA-1 : des notes vides ne consignent rien', () => {
    expect(entretienSchema.safeParse({ tenuLe: '2028-03-01', notes: '  ' }).success).toBe(false);
  });

  it('CA-2 : aucun champ de notes privées ne se glisse à côté', () => {
    expect(
      entretienSchema.safeParse({
        tenuLe: '2028-03-01',
        notes: 'Point sur l’année.',
        notesPrivees: 'À ne pas montrer',
      }).success,
    ).toBe(false);
  });

  it('CA-3 : libellé, responsable et échéance sont tous exigés', () => {
    expect(
      actionDeveloppementSchema.safeParse({
        libelle: 'Formation SQL avancé',
        responsableId: '01a23b21-b29f-71fc-8b75-52f703a3feb1',
        echeance: '2028-06-30',
      }).success,
    ).toBe(true);
    expect(
      actionDeveloppementSchema.safeParse({
        libelle: 'Formation SQL avancé',
        echeance: '2028-06-30',
      }).success,
    ).toBe(false);
  });

  it('CA-3 : le statut ne se pose pas à la création — il naît à faire', () => {
    expect(
      actionDeveloppementSchema.safeParse({
        libelle: 'Formation',
        responsableId: '01a23b21-b29f-71fc-8b75-52f703a3feb1',
        echeance: '2028-06-30',
        statut: 'FAITE',
      }).success,
    ).toBe(false);
  });

  it('l’avancement n’accepte qu’un statut connu', () => {
    expect(avancementActionSchema.safeParse({ statut: 'EN_COURS' }).success).toBe(true);
    expect(avancementActionSchema.safeParse({ statut: 'REPORTEE' }).success).toBe(false);
  });
});
