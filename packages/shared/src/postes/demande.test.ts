import { describe, expect, it } from 'vitest';
import {
  CHAMPS_STRUCTURANTS_DEMANDE_POSTE,
  GESTES_OUVERTURE,
  STATUTS_DEMANDE_POSTE,
  STATUTS_OUVRABLES,
  TRANSITIONS_DEMANDE_POSTE,
  centimes,
  comptesEcartesDeLaDecision,
  fourchetteCoherente,
  modifiable,
  transitionDemandePoste,
  verdictDecisionPoste,
  type StatutDemandePoste,
} from './demande';

/**
 * La machine à états d'une demande de poste (`HRP-106`, `RG-POS-01`).
 *
 * `CA-1` est éprouvée **ici** et non seulement à travers l'API : c'est une
 * table, elle s'éprouve comme une table (`HRP-054`, même argument). La suite
 * d'intégration la rejoue ensuite par le contrôleur, qui est le seul chemin
 * qui compte (`HRP-080`, `CA-6`).
 */
describe('machine à états d’une demande de poste — HRP-106', () => {
  it('RG-POS-01 — aucun état non validé n’ouvre un poste (CA-1)', () => {
    const ouvrables = STATUTS_DEMANDE_POSTE.filter((statut) =>
      GESTES_OUVERTURE.some((geste) => transitionDemandePoste(statut, geste) !== null),
    );

    // Et uniquement ceux-là : « validée », et « ouverte en interne » qui peut
    // encore s'ouvrir en externe. Un brouillon, une demande en validation ou
    // une demande close n'ouvrent rien.
    expect(ouvrables).toEqual(['VALIDEE', 'OUVERTE_INTERNE']);
    expect(STATUTS_OUVRABLES).toEqual(ouvrables);
  });

  it('refuse l’ouverture depuis un brouillon et depuis la validation', () => {
    for (const statut of ['BROUILLON', 'EN_VALIDATION'] as const) {
      for (const geste of GESTES_OUVERTURE) {
        expect(transitionDemandePoste(statut, geste)).toBeNull();
      }
    }
  });

  it('CA-3 — un refus ramène la demande en brouillon, il ne la termine pas', () => {
    expect(transitionDemandePoste('EN_VALIDATION', 'refuser')).toBe('BROUILLON');
  });

  it('CA-2 — approuver une étape laisse la demande en validation', () => {
    expect(transitionDemandePoste('EN_VALIDATION', 'approuver_etape')).toBe('EN_VALIDATION');
    expect(transitionDemandePoste('EN_VALIDATION', 'approuver')).toBe('VALIDEE');
  });

  it('laisse « pourvue » et « close » en lecture seule', () => {
    for (const statut of ['POURVUE', 'CLOSE'] as const) {
      expect(Object.keys(TRANSITIONS_DEMANDE_POSTE[statut])).toEqual([]);
    }
  });

  it('déclare une ligne pour chaque statut — une table totale, pas une négation', () => {
    const declares = Object.keys(TRANSITIONS_DEMANDE_POSTE) as StatutDemandePoste[];
    expect(declares.sort()).toEqual([...STATUTS_DEMANDE_POSTE].sort());
  });

  it('ne mène jamais vers un état inconnu', () => {
    for (const depuis of STATUTS_DEMANDE_POSTE) {
      for (const arrivee of Object.values(TRANSITIONS_DEMANDE_POSTE[depuis])) {
        expect(STATUTS_DEMANDE_POSTE).toContain(arrivee);
      }
    }
  });

  it('CA-4 — seul le brouillon est modifiable', () => {
    const ouverts = STATUTS_DEMANDE_POSTE.filter(modifiable);
    expect(ouverts).toEqual(['BROUILLON']);
    expect(CHAMPS_STRUCTURANTS_DEMANDE_POSTE).toContain('budgetMax');
    expect(CHAMPS_STRUCTURANTS_DEMANDE_POSTE).toContain('departementId');
  });
});

describe('CA-5 — le demandeur n’est jamais le valideur', () => {
  it('écarte le déposant **et** le manager recruteur', () => {
    expect(
      comptesEcartesDeLaDecision({
        demandeurUserId: 'rh-1',
        managerRecruteurUserId: 'manager-1',
      }),
    ).toEqual(['rh-1', 'manager-1']);
  });

  it('n’écarte pas un compte absent', () => {
    expect(
      comptesEcartesDeLaDecision({ demandeurUserId: null, managerRecruteurUserId: 'manager-1' }),
    ).toEqual(['manager-1']);
  });

  it('refuse la partie prenante avant même de regarder l’étape', () => {
    // Le manager recruteur est aussi le compte que l'étape désigne : c'est la
    // situation qu'une configuration maladroite produit, et la règle absolue
    // l'emporte sur la désignation (`HRP-085`, même ordre).
    expect(
      verdictDecisionPoste({
        acteurUserId: 'manager-1',
        ecartes: ['manager-1'],
        designes: ['manager-1'],
        membreDeLaPopulation: true,
      }),
    ).toBe('PARTIE_PRENANTE');
  });

  it('autorise la personne nommée par l’étape', () => {
    expect(
      verdictDecisionPoste({
        acteurUserId: 'n2',
        ecartes: ['manager-1'],
        designes: ['n2'],
        membreDeLaPopulation: false,
      }),
    ).toBe('AUTORISE');
  });

  it('autorise un membre de la population quand l’étape ne nomme personne', () => {
    expect(
      verdictDecisionPoste({
        acteurUserId: 'rh-2',
        ecartes: ['manager-1'],
        designes: [],
        membreDeLaPopulation: true,
      }),
    ).toBe('AUTORISE');
  });

  it('distingue « pas son étape » de « partie prenante »', () => {
    expect(
      verdictDecisionPoste({
        acteurUserId: 'autre-manager',
        ecartes: ['manager-1'],
        designes: ['n2'],
        membreDeLaPopulation: false,
      }),
    ).toBe('PAS_SON_ETAPE');
  });
});

describe('fourchette budgétaire', () => {
  it('compte en centimes entiers, jamais en flottants', () => {
    expect(centimes('1234.56')).toBe(123_456);
    expect(centimes('1234,5')).toBe(123_450);
    expect(centimes('1234')).toBe(123_400);
  });

  it('accepte une fourchette ordonnée et refuse l’inverse', () => {
    expect(fourchetteCoherente('30000', '45000')).toBe(true);
    expect(fourchetteCoherente('45000', '30000')).toBe(false);
    expect(fourchetteCoherente('30000.00', '30000')).toBe(true);
  });

  it('ne juge pas une fourchette incomplète — un brouillon se construit', () => {
    expect(fourchetteCoherente(null, '45000')).toBe(true);
    expect(fourchetteCoherente('45000', null)).toBe(true);
  });

  it('ne se laisse pas tromper par la comparaison de chaînes', () => {
    // « 9000 » > « 45000 » dans l'ordre alphabétique : c'est exactement
    // l'erreur que la comparaison en centimes évite.
    expect(fourchetteCoherente('9000', '45000')).toBe(true);
  });
});
