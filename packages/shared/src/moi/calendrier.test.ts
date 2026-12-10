import { describe, expect, it } from 'vitest';
import {
  construireMonMois,
  monCalendrierQuerySchema,
  projeterAbsenceCollegue,
  projeterMonAbsence,
  type LigneAbsence,
} from './calendrier';

/**
 * Les deux projections du calendrier (HRP-072, `RG-CON-05`, `TST-004`).
 *
 * Le test qui porte le ticket est le premier : une ligne **complète** entre
 * dans `projeterAbsenceCollegue`, et aucun type n'en sort. C'est la seule
 * façon d'éprouver la règle sans base — et de s'en apercevoir le jour où
 * quelqu'un ajoutera un champ à la ligne.
 */

const ligne = (modifications: Partial<LigneAbsence> = {}): LigneAbsence => ({
  demandeId: 'd-1',
  employeId: 'e-2',
  nom: 'Nour Ben Ali',
  typeCode: 'MALADIE',
  typeLibelle: 'Congé maladie',
  typeCouleur: '#b71c1c',
  debut: '2027-06-07',
  fin: '2027-06-09',
  statut: 'VALIDEE',
  demiJournees: 6,
  ...modifications,
});

describe('projeterAbsenceCollegue — CA-1, RG-CON-05', () => {
  it('ne rend aucun type, même en le recevant', () => {
    const projetee = projeterAbsenceCollegue(ligne());

    expect(projetee).toEqual({
      employeId: 'e-2',
      nom: 'Nour Ben Ali',
      debut: '2027-06-07',
      fin: '2027-06-09',
    });
  });

  it('ne laisse passer aucune clé de type, de statut ni de motif', () => {
    const projetee = projeterAbsenceCollegue(ligne()) as unknown as Record<string, unknown>;

    for (const interdite of [
      'typeCode',
      'typeLibelle',
      'typeCouleur',
      'statut',
      'motif',
      'demiJournees',
      'demandeId',
    ]) {
      expect(projetee, `clé interdite rendue : ${interdite}`).not.toHaveProperty(interdite);
    }
  });

  it('ne fait pas voyager le libellé « Absent(e) »', () => {
    // C'est un texte d'interface : il se traduit à l'écran (`HRP-006`), et le
    // faire voyager mettrait une phrase française dans la charge utile.
    expect(JSON.stringify(projeterAbsenceCollegue(ligne()))).not.toContain('Absent');
  });
});

describe('projeterMonAbsence — CA-3', () => {
  it('garde le type et le statut : ce sont les miens', () => {
    expect(projeterMonAbsence(ligne())).toEqual({
      demandeId: 'd-1',
      typeCode: 'MALADIE',
      typeLibelle: 'Congé maladie',
      typeCouleur: '#b71c1c',
      debut: '2027-06-07',
      fin: '2027-06-09',
      statut: 'VALIDEE',
      demiJournees: 6,
    });
  });

  it('garde aussi une demande en attente', () => {
    expect(projeterMonAbsence(ligne({ statut: 'EN_ATTENTE' })).statut).toBe('EN_ATTENTE');
  });

  it('ne rend pas le dossier : c’est le mien, la question ne se pose pas', () => {
    expect(projeterMonAbsence(ligne())).not.toHaveProperty('employeId');
  });
});

describe('construireMonMois — CA-5, CA-6', () => {
  const miennes = [projeterMonAbsence(ligne({ debut: '2027-06-07', fin: '2027-06-08' }))];
  const collegues = [
    projeterAbsenceCollegue(ligne({ employeId: 'e-2', debut: '2027-06-08', fin: '2027-06-10' })),
    projeterAbsenceCollegue(ligne({ employeId: 'e-3', debut: '2027-06-08', fin: '2027-06-08' })),
  ];
  const feries = [{ date: '2027-06-09', libelle: 'Fête de la République' }];

  const jours = construireMonMois({
    debut: '2027-06-07',
    fin: '2027-06-10',
    miennes,
    collegues,
    feries,
  });

  it('découpe chaque absence en jours', () => {
    expect(jours.map((jour) => jour.date)).toEqual([
      '2027-06-07',
      '2027-06-08',
      '2027-06-09',
      '2027-06-10',
    ]);
    expect(jours[0]?.miennes).toEqual(['d-1']);
    expect(jours[1]?.collegues).toEqual(['e-2', 'e-3']);
    expect(jours[3]?.miennes).toEqual([]);
  });

  it('rend le férié **à côté** des absences, jamais à leur place — CA-5', () => {
    const neuf = jours[2];
    expect(neuf?.ferie).toBe('Fête de la République');
    // L'absence du collègue court toujours ce jour-là : l'effacer ferait
    // disparaître un congé que quelqu'un a bel et bien posé.
    expect(neuf?.collegues).toEqual(['e-2']);
  });

  it('ne compte un collègue qu’une fois par jour', () => {
    const doublons = construireMonMois({
      debut: '2027-06-08',
      fin: '2027-06-08',
      miennes: [],
      collegues: [
        projeterAbsenceCollegue(
          ligne({ employeId: 'e-2', debut: '2027-06-08', fin: '2027-06-08' }),
        ),
        projeterAbsenceCollegue(
          ligne({ employeId: 'e-2', debut: '2027-06-08', fin: '2027-06-08' }),
        ),
      ],
      feries: [],
    });
    expect(doublons[0]?.collegues).toEqual(['e-2']);
  });

  it('ne laisse passer aucun type dans la grille', () => {
    expect(JSON.stringify(jours)).not.toContain('MALADIE');
  });
});

describe('monCalendrierQuerySchema', () => {
  it('accepte un mois et rien d’autre', () => {
    expect(monCalendrierQuerySchema.safeParse({ mois: '2027-06' }).success).toBe(true);
    expect(monCalendrierQuerySchema.safeParse({}).success).toBe(true);
  });

  it('refuse un sélecteur de population — RG-SEC-02', () => {
    // Ignoré en silence, il laisserait croire à son auteur qu'il a changé de
    // population.
    expect(monCalendrierQuerySchema.safeParse({ departementId: 'd-1' }).success).toBe(false);
  });

  it('refuse un mois mal formé', () => {
    expect(monCalendrierQuerySchema.safeParse({ mois: '2027-13' }).success).toBe(false);
  });
});
