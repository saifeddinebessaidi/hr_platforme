import { describe, expect, it } from 'vitest';
import {
  SOURCES_VALIDEUR,
  estSaPropreDemande,
  resoudreValideur,
  type CandidatsValideur,
} from './valideur';

const MOI = 'u-moi';

function candidats(partiel: Partial<CandidatsValideur> = {}): CandidatsValideur {
  return {
    demandeurUserId: MOI,
    managerUserId: 'u-manager',
    delegueUserId: null,
    rhUserIds: ['u-rh-1', 'u-rh-2'],
    ...partiel,
  };
}

describe('resoudreValideur — CA-1 : le manager direct', () => {
  it('désigne le manager direct, et le prévient', () => {
    expect(resoudreValideur(candidats())).toEqual({
      source: 'MANAGER',
      userId: 'u-manager',
      aPrevenir: ['u-manager'],
    });
  });

  it('passe aux RH quand le manager n’a pas de compte', () => {
    // Un dossier de manager sans compte ne reçoit rien : le désigner
    // laisserait la demande dans une file que personne n'ouvre.
    expect(resoudreValideur(candidats({ managerUserId: null })).source).toBe('RH');
  });
});

describe('resoudreValideur — CA-3 : l’employé sans manager', () => {
  it('désigne les RH, sans nommer personne', () => {
    const resolution = resoudreValideur(candidats({ managerUserId: null }));

    // Une population, pas un nom tiré au sort : charger l'un des quatre sans
    // qu'il l'ait su dédouanerait les trois autres.
    expect(resolution.userId).toBeNull();
    expect(resolution.aPrevenir).toEqual(['u-rh-1', 'u-rh-2']);
  });

  it('laisse la demande sans valideur plutôt que de la refuser', () => {
    // Le premier jour d'une entreprise : ni manager, ni responsable RH.
    expect(resoudreValideur(candidats({ managerUserId: null, rhUserIds: [] }))).toEqual({
      source: 'RH',
      userId: null,
      aPrevenir: [],
    });
  });
});

describe('resoudreValideur — CA-2, CA-4 : nul ne valide sa propre demande', () => {
  it('écarte le manager quand le demandeur est son propre manager', () => {
    expect(resoudreValideur(candidats({ managerUserId: MOI })).source).toBe('RH');
  });

  it('remonte au N+1 du manager, puisque c’est lui son manager direct', () => {
    // Le manager qui pose un congé : son dossier porte son propre manager,
    // et c'est celui-là qui est désigné. La cascade ne connaît que
    // « le manager du demandeur », qui qu'il soit.
    const resolution = resoudreValideur({
      demandeurUserId: 'u-manager',
      managerUserId: 'u-directrice',
      delegueUserId: null,
      rhUserIds: ['u-rh-1'],
    });

    expect(resolution).toEqual({
      source: 'MANAGER',
      userId: 'u-directrice',
      aPrevenir: ['u-directrice'],
    });
  });

  it('écarte le demandeur de la population RH — TST-012', () => {
    // Le piège : un compte cumulant Manager et Responsable RH. Il ne doit
    // pas se retrouver dans sa propre file par l'autre bout de la cascade.
    const resolution = resoudreValideur({
      demandeurUserId: MOI,
      managerUserId: null,
      delegueUserId: null,
      rhUserIds: ['u-rh-1', MOI],
    });

    expect(resolution.aPrevenir).toEqual(['u-rh-1']);
  });

  it('ne prévient personne quand le seul responsable RH est le demandeur', () => {
    const resolution = resoudreValideur({
      demandeurUserId: MOI,
      managerUserId: null,
      delegueUserId: null,
      rhUserIds: [MOI],
    });

    expect(resolution).toEqual({ source: 'RH', userId: null, aPrevenir: [] });
  });

  it('écarte aussi le délégué — le filtre est posé sur chaque candidat', () => {
    // La raison du tamis unique : une branche écrite pour le seul manager
    // aurait laissé passer le délégué le jour où `HRP-127` le livrera.
    expect(resoudreValideur(candidats({ managerUserId: null, delegueUserId: MOI })).source).toBe(
      'RH',
    );
  });
});

describe('resoudreValideur — la délégation', () => {
  it('prend le remplaçant quand le manager manque', () => {
    expect(
      resoudreValideur(candidats({ managerUserId: null, delegueUserId: 'u-remplacant' })),
    ).toEqual({ source: 'DELEGUE', userId: 'u-remplacant', aPrevenir: ['u-remplacant'] });
  });

  it('ne consulte pas le remplaçant quand le manager est là', () => {
    expect(resoudreValideur(candidats({ delegueUserId: 'u-remplacant' })).source).toBe('MANAGER');
  });

  it('ne produit que des sources du vocabulaire', () => {
    const sources: readonly string[] = SOURCES_VALIDEUR;
    for (const cas of [
      candidats(),
      candidats({ managerUserId: null }),
      candidats({ managerUserId: null, delegueUserId: 'u-remplacant' }),
    ]) {
      expect(sources).toContain(resoudreValideur(cas).source);
    }
  });

  it('dédoublonne la population RH', () => {
    const resolution = resoudreValideur(
      candidats({ managerUserId: null, rhUserIds: ['u-rh-1', 'u-rh-1', 'u-rh-2'] }),
    );
    expect(resolution.aPrevenir).toEqual(['u-rh-1', 'u-rh-2']);
  });
});

describe('estSaPropreDemande — la règle absolue', () => {
  it('reconnaît le demandeur', () => {
    expect(estSaPropreDemande(MOI, MOI)).toBe(true);
  });

  it('laisse passer un tiers', () => {
    expect(estSaPropreDemande(MOI, 'u-manager')).toBe(false);
  });

  it('ne confond pas deux absences', () => {
    // Un dossier sans compte et un appelant sans session ne sont pas « la
    // même personne » : deux `null` ne se reconnaissent pas.
    expect(estSaPropreDemande(null, null)).toBe(false);
    expect(estSaPropreDemande(null, MOI)).toBe(false);
    expect(estSaPropreDemande(MOI, null)).toBe(false);
  });
});
