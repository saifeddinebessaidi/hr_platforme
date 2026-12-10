import { describe, expect, it } from 'vitest';
import { RYTHME_COMPLET, rythmeTravailSchema, type RythmeTravail } from '../employes/rythme';
import {
  DUREE_ABSENCE_MAX_JOURS,
  calculerJoursDecomptes,
  decompteQuerySchema,
  nombreDeJours,
  periodeAbsenceSchema,
  type EntreeDecompte,
  type JourFerie,
} from './decompte';

/**
 * Décompte d'une absence (HRP-059, `RG-CON-03`).
 *
 * Jeu de cas limites (`HRP-100`, `CA-5`) :
 *
 * | Nature       | Cas éprouvé                                               |
 * | ------------ | --------------------------------------------------------- |
 * | Valeur nulle | après-midi posé sur un jour travaillé le matin → rien      |
 * | Valeur nulle | rythme entièrement chômé → refusé, et non « zéro jour »    |
 * | Borne        | bornes de la période comptées ; fin avant début refusée    |
 * | Borne        | 400 jours exactement acceptés, 401 refusés                  |
 * | Borne        | 29 février, et un changement d'heure traversé sans écart    |
 * | Demi-journée | mi-temps, matin seul, après-midi seul, bornes rognées       |
 * | Arrondi      | sans objet : le décompte est une somme de demi-journées     |
 * | Concurrence  | sans objet : fonction pure, sans accès à la base            |
 *
 * Les deux dernières lignes sont des réponses, pas des oublis : le décompte
 * est une **intersection de deux masques** de demi-journées, qui ne divise
 * jamais, et il ne consulte la base pour rien — le mode `CALENDAIRE` ne lit
 * ni rythme ni calendrier.
 */

/*
 * Repères du calendrier 2026, pour que les cas se relisent :
 *   lundi 5 janvier … vendredi 9 janvier, samedi 10, dimanche 11.
 *   vendredi 2 janvier 2026, lundi 5 janvier 2026.
 */

function entree(partiel: Partial<EntreeDecompte> = {}): EntreeDecompte {
  return {
    debut: '2026-01-05',
    fin: '2026-01-09',
    debutDemiJournee: 'MATIN',
    finDemiJournee: 'APRES_MIDI',
    modeDecompte: 'OUVRE',
    rythme: RYTHME_COMPLET,
    joursFeries: [],
    ...partiel,
  };
}

const MERCREDI_CHOME: RythmeTravail = [2, 2, 0, 2, 2, 0, 0];

describe('nombreDeJours', () => {
  it('compte les bornes', () => {
    expect(nombreDeJours('2026-01-05', '2026-01-05')).toBe(1);
    expect(nombreDeJours('2026-01-05', '2026-01-09')).toBe(5);
  });

  it('franchit un changement d’heure sans perdre ni gagner de jour', () => {
    // Dernier dimanche de mars : le fuseau local change, la date civile non.
    expect(nombreDeJours('2026-03-28', '2026-03-30')).toBe(3);
  });

  it('franchit un 29 février', () => {
    expect(nombreDeJours('2028-02-28', '2028-03-01')).toBe(3);
  });
});

describe('calculerJoursDecomptes — CA-1 : week-end non travaillé', () => {
  it('ne retient que 2 jours du vendredi au lundi', () => {
    const resultat = calculerJoursDecomptes(entree({ debut: '2026-01-02', fin: '2026-01-05' }));

    expect(resultat.demiJournees).toBe(4);
    expect(resultat.jours.map((jour) => jour.motif)).toEqual([
      'TRAVAILLE',
      'REPOS',
      'REPOS',
      'TRAVAILLE',
    ]);
  });

  it('rend le détail de chaque jour traversé, même non retenu', () => {
    const resultat = calculerJoursDecomptes(entree({ debut: '2026-01-02', fin: '2026-01-05' }));

    expect(resultat.jours.map((jour) => jour.date)).toEqual([
      '2026-01-02',
      '2026-01-03',
      '2026-01-04',
      '2026-01-05',
    ]);
  });
});

describe('calculerJoursDecomptes — CA-2 : jour férié', () => {
  const premierMai: JourFerie = { date: '2026-05-01', libelle: 'Fête du Travail' };

  it('ne retient pas un férié au milieu de la période', () => {
    // Mercredi 29 avril → lundi 4 mai : le vendredi 1er mai est férié.
    const resultat = calculerJoursDecomptes(
      entree({ debut: '2026-04-29', fin: '2026-05-04', joursFeries: [premierMai] }),
    );

    expect(resultat.demiJournees).toBe(6);
    const ferie = resultat.jours.find((jour) => jour.date === '2026-05-01');
    expect(ferie).toEqual({
      date: '2026-05-01',
      demiJournees: 0,
      motif: 'FERIE',
      ferie: 'Fête du Travail',
    });
  });

  it('annonce « repos » et non « férié » quand le férié tombe un jour jamais travaillé', () => {
    // Un férié posé un samedi n'est pas un jour perdu : l'annoncer comme tel
    // ferait croire à un rattrapage.
    const resultat = calculerJoursDecomptes(
      entree({
        debut: '2026-01-09',
        fin: '2026-01-12',
        joursFeries: [{ date: '2026-01-10', libelle: 'Férié de samedi' }],
      }),
    );

    expect(resultat.jours[1]?.motif).toBe('REPOS');
    expect(resultat.jours[1]?.ferie).toBeUndefined();
  });

  it('ignore un férié hors de la période', () => {
    const resultat = calculerJoursDecomptes(entree({ joursFeries: [premierMai] }));
    expect(resultat.demiJournees).toBe(10);
  });
});

describe('calculerJoursDecomptes — CA-3 : deux sites, deux calendriers', () => {
  it('rend deux décomptes différents pour la même période', () => {
    const periode = { debut: '2026-01-05', fin: '2026-01-09' } as const;

    const tunis = calculerJoursDecomptes(
      entree({ ...periode, joursFeries: [{ date: '2026-01-07', libelle: 'Férié local' }] }),
    );
    const paris = calculerJoursDecomptes(entree({ ...periode, joursFeries: [] }));

    expect(tunis.demiJournees).toBe(8);
    expect(paris.demiJournees).toBe(10);
  });
});

describe('calculerJoursDecomptes — CA-4 : jours calendaires', () => {
  it('inclut week-ends et jours fériés', () => {
    const resultat = calculerJoursDecomptes(
      entree({
        debut: '2026-01-02',
        fin: '2026-01-05',
        modeDecompte: 'CALENDAIRE',
        joursFeries: [{ date: '2026-01-05', libelle: 'Férié' }],
      }),
    );

    expect(resultat.demiJournees).toBe(8);
    expect(resultat.jours.every((jour) => jour.motif === 'CALENDAIRE')).toBe(true);
  });

  it('ne consulte pas non plus le rythme de travail', () => {
    const resultat = calculerJoursDecomptes(
      entree({
        debut: '2026-01-05',
        fin: '2026-01-09',
        modeDecompte: 'CALENDAIRE',
        rythme: MERCREDI_CHOME,
      }),
    );

    expect(resultat.demiJournees).toBe(10);
  });

  it('respecte tout de même les demi-journées des bornes', () => {
    const resultat = calculerJoursDecomptes(
      entree({
        debut: '2026-01-03',
        fin: '2026-01-04',
        modeDecompte: 'CALENDAIRE',
        debutDemiJournee: 'APRES_MIDI',
      }),
    );

    expect(resultat.demiJournees).toBe(3);
  });
});

describe('calculerJoursDecomptes — CA-5 : temps partiel', () => {
  it('décompte 4 jours pour une semaine complète avec le mercredi chômé', () => {
    const resultat = calculerJoursDecomptes(entree({ rythme: MERCREDI_CHOME }));

    expect(resultat.demiJournees).toBe(8);
    expect(resultat.jours[2]).toEqual({ date: '2026-01-07', demiJournees: 0, motif: 'REPOS' });
  });

  it('compte une demi-journée pour un jour travaillé à mi-temps', () => {
    // `1` se lit « matin » : le vendredi après-midi n'est jamais travaillé.
    const resultat = calculerJoursDecomptes(
      entree({ debut: '2026-01-09', fin: '2026-01-09', rythme: [2, 2, 2, 2, 1, 0, 0] }),
    );

    expect(resultat.demiJournees).toBe(1);
  });

  it('ne retient rien quand on pose l’après-midi d’un jour travaillé le matin seul', () => {
    const resultat = calculerJoursDecomptes(
      entree({
        debut: '2026-01-09',
        fin: '2026-01-09',
        debutDemiJournee: 'APRES_MIDI',
        rythme: [2, 2, 2, 2, 1, 0, 0],
      }),
    );

    expect(resultat.demiJournees).toBe(0);
    expect(resultat.jours[0]?.motif).toBe('TRAVAILLE');
  });

  it('compte le samedi d’un rythme qui le travaille', () => {
    const resultat = calculerJoursDecomptes(
      entree({ debut: '2026-01-10', fin: '2026-01-10', rythme: [0, 2, 2, 2, 2, 2, 0] }),
    );

    expect(resultat.demiJournees).toBe(2);
  });
});

describe('calculerJoursDecomptes — CA-6 : demi-journées', () => {
  it('retient une demi-journée pour un matin seul', () => {
    const resultat = calculerJoursDecomptes(
      entree({ debut: '2026-01-05', fin: '2026-01-05', finDemiJournee: 'MATIN' }),
    );

    expect(resultat.demiJournees).toBe(1);
  });

  it('retient une demi-journée pour un après-midi seul', () => {
    const resultat = calculerJoursDecomptes(
      entree({ debut: '2026-01-05', fin: '2026-01-05', debutDemiJournee: 'APRES_MIDI' }),
    );

    expect(resultat.demiJournees).toBe(1);
  });

  it('rogne les deux bouts d’une période de plusieurs jours', () => {
    const resultat = calculerJoursDecomptes(
      entree({ debutDemiJournee: 'APRES_MIDI', finDemiJournee: 'MATIN' }),
    );

    expect(resultat.demiJournees).toBe(8);
  });

  it('n’applique la borne de début qu’au premier jour', () => {
    const resultat = calculerJoursDecomptes(
      entree({ debut: '2026-01-05', fin: '2026-01-06', debutDemiJournee: 'APRES_MIDI' }),
    );

    expect(resultat.jours.map((jour) => jour.demiJournees)).toEqual([1, 2]);
  });
});

describe('calculerJoursDecomptes — CA-7 : à cheval sur deux exercices', () => {
  it('impute chaque portion sur son année civile', () => {
    // Lundi 28 décembre 2026 → vendredi 1er janvier 2027.
    const resultat = calculerJoursDecomptes(entree({ debut: '2026-12-28', fin: '2027-01-01' }));

    expect(resultat.parExercice).toEqual([
      { annee: 2026, demiJournees: 8 },
      { annee: 2027, demiJournees: 2 },
    ]);
    expect(resultat.demiJournees).toBe(10);
  });

  it('cite une année traversée même si elle ne reçoit rien', () => {
    // Jeudi 31 décembre 2026 → samedi 2 janvier 2027, avec le 1er férié.
    const resultat = calculerJoursDecomptes(
      entree({
        debut: '2026-12-31',
        fin: '2027-01-02',
        joursFeries: [{ date: '2027-01-01', libelle: 'Jour de l’An' }],
      }),
    );

    expect(resultat.parExercice).toEqual([
      { annee: 2026, demiJournees: 2 },
      { annee: 2027, demiJournees: 0 },
    ]);
  });

  it('somme les portions au total', () => {
    const resultat = calculerJoursDecomptes(entree({ debut: '2026-12-28', fin: '2027-01-08' }));
    const somme = resultat.parExercice.reduce((total, part) => total + part.demiJournees, 0);

    expect(somme).toBe(resultat.demiJournees);
  });
});

describe('rythmeTravailSchema', () => {
  it('accepte le rythme complet', () => {
    expect(rythmeTravailSchema.safeParse([...RYTHME_COMPLET]).success).toBe(true);
  });

  it('refuse une semaine qui n’a pas sept jours', () => {
    expect(rythmeTravailSchema.safeParse([2, 2, 2, 2, 2]).success).toBe(false);
  });

  it('refuse une journée de plus de deux demi-journées', () => {
    expect(rythmeTravailSchema.safeParse([3, 2, 2, 2, 2, 0, 0]).success).toBe(false);
  });

  it('refuse un rythme entièrement chômé', () => {
    // Sans quoi une absence vaudrait zéro quelle que soit sa durée.
    expect(rythmeTravailSchema.safeParse([0, 0, 0, 0, 0, 0, 0]).success).toBe(false);
  });
});

describe('periodeAbsenceSchema', () => {
  it('pose le matin et l’après-midi par défaut', () => {
    const analyse = periodeAbsenceSchema.parse({ debut: '2026-01-05', fin: '2026-01-09' });

    expect(analyse.debutDemiJournee).toBe('MATIN');
    expect(analyse.finDemiJournee).toBe('APRES_MIDI');
  });

  it('refuse une fin antérieure au début', () => {
    const analyse = periodeAbsenceSchema.safeParse({ debut: '2026-01-09', fin: '2026-01-05' });
    expect(analyse.success).toBe(false);
  });

  it('refuse un même jour qui finirait avant de commencer', () => {
    const analyse = periodeAbsenceSchema.safeParse({
      debut: '2026-01-05',
      fin: '2026-01-05',
      debutDemiJournee: 'APRES_MIDI',
      finDemiJournee: 'MATIN',
    });

    expect(analyse.success).toBe(false);
  });

  it('refuse une absence plus longue que la borne', () => {
    const analyse = periodeAbsenceSchema.safeParse({ debut: '2026-01-01', fin: '2028-01-01' });
    expect(analyse.success).toBe(false);
  });

  it('accepte une absence exactement à la borne', () => {
    const fin = new Date(Date.UTC(2026, 0, 1) + (DUREE_ABSENCE_MAX_JOURS - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);

    expect(periodeAbsenceSchema.safeParse({ debut: '2026-01-01', fin }).success).toBe(true);
  });
});

describe('decompteQuerySchema', () => {
  it('porte le type de congé et applique les mêmes contrôles', () => {
    const typeCongeId = '0193f2a0-0000-7000-8000-000000000001';

    expect(
      decompteQuerySchema.safeParse({ typeCongeId, debut: '2026-01-05', fin: '2026-01-09' })
        .success,
    ).toBe(true);
    expect(
      decompteQuerySchema.safeParse({ typeCongeId, debut: '2026-01-09', fin: '2026-01-05' })
        .success,
    ).toBe(false);
  });
});
