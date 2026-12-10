import { describe, expect, it } from 'vitest';
import {
  DELAI_ESCALADE_JOURS,
  DELAI_TRAITEMENT_JOURS,
  SEUIL_TENSION_POURCENT,
  bornesDuMois,
  calendrierQuerySchema,
  DEPARTEMENTS_PAR_CALENDRIER,
  construireLaGrille,
  estJourTendu,
  joursDeChevauchement,
  joursDeLaPeriode,
  joursEcoules,
  retardDeLaDemande,
} from './calendrier';

describe('bornesDuMois', () => {
  it('rend le premier et le dernier jour', () => {
    expect(bornesDuMois('2027-06')).toEqual({ debut: '2027-06-01', fin: '2027-06-30' });
    expect(bornesDuMois('2027-07')).toEqual({ debut: '2027-07-01', fin: '2027-07-31' });
  });

  it('connaît les années bissextiles sans les compter', () => {
    // Le dernier jour se trouve en reculant depuis le premier du mois suivant.
    expect(bornesDuMois('2028-02').fin).toBe('2028-02-29');
    expect(bornesDuMois('2027-02').fin).toBe('2027-02-28');
  });

  it('franchit décembre', () => {
    expect(bornesDuMois('2027-12')).toEqual({ debut: '2027-12-01', fin: '2027-12-31' });
  });
});

describe('joursDeLaPeriode et joursEcoules', () => {
  it('inclut les deux bornes', () => {
    expect(joursDeLaPeriode('2027-06-07', '2027-06-09')).toEqual([
      '2027-06-07',
      '2027-06-08',
      '2027-06-09',
    ]);
    expect(joursDeLaPeriode('2027-06-07', '2027-06-07')).toEqual(['2027-06-07']);
  });

  it('compte les jours sans passer par l’heure locale', () => {
    // Un changement d'heure ne doit pas produire 1,96 jour arrondi à 2.
    expect(joursEcoules('2027-03-27', '2027-03-29')).toBe(2);
    expect(joursEcoules('2026-12-30', '2027-01-02')).toBe(3);
    expect(joursEcoules('2027-06-07', '2027-06-07')).toBe(0);
  });
});

describe('estJourTendu — CA-4', () => {
  it('ne signale pas un seuil tout juste atteint', () => {
    // Trois absents sur dix font exactement 30 % : `CA-4` dit « plus de ».
    expect(SEUIL_TENSION_POURCENT).toBe(30);
    expect(estJourTendu(3, 10)).toBe(false);
    expect(estJourTendu(4, 10)).toBe(true);
  });

  it('tranche juste là où un flottant hésiterait', () => {
    // 1/3 dépasse 30 %, 2/7 non — deux cas qu'une division approchée rate.
    expect(estJourTendu(1, 3)).toBe(true);
    expect(estJourTendu(2, 7)).toBe(false);
  });

  it('ne signale rien quand personne ne travaille', () => {
    // Diviser par zéro aurait signalé tous les jours du mois.
    expect(estJourTendu(0, 0)).toBe(false);
    expect(estJourTendu(3, 0)).toBe(false);
  });
});

describe('retardDeLaDemande — CA-1', () => {
  it('reste calme avant le délai de traitement', () => {
    expect(retardDeLaDemande('2027-06-07', '2027-06-08')).toBe('AUCUN');
  });

  it('relance au bout de 48 h, escalade au bout de cinq jours', () => {
    expect(DELAI_TRAITEMENT_JOURS).toBe(2);
    expect(DELAI_ESCALADE_JOURS).toBe(5);
    expect(retardDeLaDemande('2027-06-07', '2027-06-09')).toBe('RELANCE');
    expect(retardDeLaDemande('2027-06-07', '2027-06-11')).toBe('RELANCE');
    expect(retardDeLaDemande('2027-06-07', '2027-06-12')).toBe('ESCALADE');
  });

  it('accepte un horodatage complet et n’en garde que le jour', () => {
    // La demande porte un instant ISO ; le retard est une affaire de jours.
    expect(retardDeLaDemande('2027-06-07T23:59:00.000Z', '2027-06-09')).toBe('RELANCE');
  });
});

describe('construireLaGrille — CA-4, CA-7', () => {
  const FERIE = [{ date: '2027-06-03', libelle: 'Fête du Travail' }];

  it('découpe une absence en jours, bornes comprises', () => {
    const jours = construireLaGrille({
      debut: '2027-06-01',
      fin: '2027-06-05',
      absences: [{ employeId: 'e-1', debut: '2027-06-02', fin: '2027-06-04' }],
      feries: [],
      effectif: 10,
    });

    expect(jours.map((jour) => jour.absents)).toEqual([[], ['e-1'], ['e-1'], ['e-1'], []]);
  });

  it('ne compte un dossier qu’une fois par jour', () => {
    // Deux absences qui se touchent sont une personne, pas deux : le
    // dénominateur de `CA-4` compte des gens.
    const jours = construireLaGrille({
      debut: '2027-06-01',
      fin: '2027-06-02',
      absences: [
        { employeId: 'e-1', debut: '2027-06-01', fin: '2027-06-01' },
        { employeId: 'e-1', debut: '2027-06-01', fin: '2027-06-02' },
      ],
      feries: [],
      effectif: 2,
    });

    expect(jours[0]?.absents).toEqual(['e-1']);
  });

  it('borne la grille au mois, pas à l’absence', () => {
    // Une absence à cheval sur deux mois ne déborde pas de la grille.
    const jours = construireLaGrille({
      debut: '2027-06-01',
      fin: '2027-06-02',
      absences: [{ employeId: 'e-1', debut: '2027-05-20', fin: '2027-07-10' }],
      feries: [],
      effectif: 4,
    });

    expect(jours).toHaveLength(2);
    expect(jours.every((jour) => jour.absents.length === 1)).toBe(true);
  });

  it('distingue le jour férié sans effacer les absences — CA-7', () => {
    const jours = construireLaGrille({
      debut: '2027-06-02',
      fin: '2027-06-04',
      absences: [{ employeId: 'e-1', debut: '2027-06-02', fin: '2027-06-04' }],
      feries: FERIE,
      effectif: 2,
    });

    // Le férié est rendu **à côté** de l'absence : la retirer aurait fait
    // disparaître du calendrier un congé pourtant posé.
    expect(jours[1]?.ferie).toBe('Fête du Travail');
    expect(jours[1]?.absents).toEqual(['e-1']);
    expect(jours[0]?.ferie).toBeNull();
  });

  it('signale les jours tendus, et eux seuls — CA-4', () => {
    const jours = construireLaGrille({
      debut: '2027-06-01',
      fin: '2027-06-02',
      absences: [
        { employeId: 'e-1', debut: '2027-06-01', fin: '2027-06-02' },
        { employeId: 'e-2', debut: '2027-06-02', fin: '2027-06-02' },
      ],
      feries: [],
      effectif: 4,
    });

    expect(jours[0]?.tendu).toBe(false); // 1 sur 4 — 25 %
    expect(jours[1]?.tendu).toBe(true); // 2 sur 4 — 50 %
  });

  it('nomme les jours de chevauchement — CA-4', () => {
    const jours = construireLaGrille({
      debut: '2027-06-01',
      fin: '2027-06-03',
      absences: [
        { employeId: 'e-1', debut: '2027-06-01', fin: '2027-06-02' },
        { employeId: 'e-2', debut: '2027-06-02', fin: '2027-06-03' },
      ],
      feries: [],
      effectif: 20,
    });

    expect(joursDeChevauchement(jours)).toEqual(['2027-06-02']);
  });
});

describe('calendrierQuerySchema', () => {
  it('rend toujours les départements en liste, dédoublonnée', () => {
    const id = '0190a8f0-0000-7000-8000-000000000001';
    const autre = '0190a8f0-0000-7000-8000-000000000002';
    expect(calendrierQuerySchema.parse({ departementId: id }).departementId).toEqual([id]);
    expect(calendrierQuerySchema.parse({ departementId: [id, autre, id] }).departementId).toEqual([
      id,
      autre,
    ]);
    expect(calendrierQuerySchema.parse({}).departementId).toBeUndefined();
    expect(
      calendrierQuerySchema.safeParse({
        departementId: Array.from(
          { length: DEPARTEMENTS_PAR_CALENDRIER + 1 },
          (_, i) => `0190a8f0-0000-7000-8000-${String(i).padStart(12, '0')}`,
        ),
      }).success,
    ).toBe(false);
  });

  it('accepte un mois bien formé et rien d’autre', () => {
    expect(calendrierQuerySchema.safeParse({ mois: '2027-06' }).success).toBe(true);
    expect(calendrierQuerySchema.safeParse({ mois: '2027-13' }).success).toBe(false);
    expect(calendrierQuerySchema.safeParse({ mois: '2027-6' }).success).toBe(false);
    expect(calendrierQuerySchema.safeParse({ mois: '2027-06-01' }).success).toBe(false);
  });

  it('laisse le mois absent — le serveur prend le mois courant', () => {
    expect(calendrierQuerySchema.safeParse({}).success).toBe(true);
  });
});
