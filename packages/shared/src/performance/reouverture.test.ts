import { describe, expect, it } from 'vitest';
import { STATUTS_EVALUATION } from './campagne.schema';
import {
  MOTIF_REOUVERTURE_MIN,
  REOUVERTURES,
  composerCycles,
  defaitsParReouverture,
  evaluationVisibleParEvalue,
  reouvertureSchema,
  statutApresReouverture,
  verdictReouverture,
  type EvenementCycle,
} from './reouverture';

/**
 * Réouverture d'une évaluation (HRP-087, `RG-EVA-06`, `CA-EVA-04`).
 *
 * Tout ce qui se décide **sans la base** se décide ici : la destination du
 * pas en arrière, ce qu'il efface, l'obligation du motif, la visibilité de
 * l'évalué et la composition des cycles. Le service, lui, n'a plus qu'à
 * écrire (`HRP-061`, même partage).
 */

describe('Le pas en arrière — CA-3', () => {
  it('ramène une évaluation finalisée à soumise', () => {
    expect(statutApresReouverture('FINALISEE')).toBe('SOUMISE');
  });

  it('ramène une évaluation soumise au brouillon — la promesse de HRP-082', () => {
    expect(statutApresReouverture('SOUMISE')).toBe('BROUILLON');
  });

  it('ramène une non réalisée à faire — la promesse de HRP-086', () => {
    expect(statutApresReouverture('NON_REALISEE')).toBe('A_FAIRE');
  });

  it.each(['A_FAIRE', 'BROUILLON'] as const)(
    'ne rouvre pas « %s » : rien n’a été arrêté',
    (statut) => {
      expect(statutApresReouverture(statut)).toBeNull();
      expect(verdictReouverture(statut)).toBe('RIEN_A_ROUVRIR');
    },
  );

  it('est une table totale : un statut ajouté demain demandera une décision', () => {
    expect(Object.keys(REOUVERTURES).sort()).toEqual([...STATUTS_EVALUATION].sort());
  });

  it('ne rouvre jamais vers un statut plus avancé', () => {
    // Le pas en arrière est un pas **en arrière** : la destination précède
    // toujours le départ dans l'ordre de la machine à états.
    const rang = (statut: string) => STATUTS_EVALUATION.indexOf(statut as never);
    for (const [depart, arrivee] of Object.entries(REOUVERTURES)) {
      if (arrivee === null) continue;
      expect(rang(arrivee)).toBeLessThan(rang(depart));
    }
  });
});

describe('Ce que la réouverture défait', () => {
  it('efface l’horodatage de finalisation, et lui seul', () => {
    expect(defaitsParReouverture('FINALISEE')).toEqual({ finalisation: true, soumission: false });
  });

  it('efface la soumission et le score figé quand c’est la soumission qu’on défait', () => {
    expect(defaitsParReouverture('SOUMISE')).toEqual({ finalisation: false, soumission: true });
  });

  it('n’efface rien d’une évaluation jamais rendue : il n’y avait rien d’écrit', () => {
    expect(defaitsParReouverture('NON_REALISEE')).toEqual({
      finalisation: false,
      soumission: false,
    });
  });
});

describe('Le motif — CA-2', () => {
  it('exige vingt caractères', () => {
    expect(reouvertureSchema.safeParse({ motif: 'erreur' }).success).toBe(false);
    expect(reouvertureSchema.safeParse({ motif: 'x'.repeat(MOTIF_REOUVERTURE_MIN) }).success).toBe(
      true,
    );
  });

  it('compte les caractères après nettoyage : les espaces ne sont pas un motif', () => {
    expect(reouvertureSchema.safeParse({ motif: `${' '.repeat(40)}erreur` }).success).toBe(false);
  });

  it('refuse un statut d’arrivée choisi par l’appelant', () => {
    const corps = { motif: 'Note du critère 3 saisie à l’envers', statut: 'BROUILLON' };
    expect(reouvertureSchema.safeParse(corps).success).toBe(false);
  });
});

describe('La visibilité de l’évalué — CA-3, RG-EVA-08', () => {
  it('ne montre qu’une évaluation finalisée', () => {
    expect(evaluationVisibleParEvalue('FINALISEE', { visibleParEmploye: true })).toBe(true);
    // Rouverte, elle repasse en soumise — et cesse d'être visible sans
    // qu'aucun drapeau ait été remis à faux.
    expect(evaluationVisibleParEvalue('SOUMISE', { visibleParEmploye: true })).toBe(false);
  });

  it('respecte la politique de campagne', () => {
    expect(evaluationVisibleParEvalue('FINALISEE', { visibleParEmploye: false })).toBe(false);
  });
});

describe('Les cycles — CA-4, CA-5', () => {
  const finalisation = (le: string, acteur: string, score: number): EvenementCycle => ({
    type: 'FINALISATION',
    le,
    acteurUserId: acteur,
    scoreCentiemes: score,
    motif: null,
    statutApres: null,
  });

  const reouverture = (le: string, acteur: string, motif: string): EvenementCycle => ({
    type: 'REOUVERTURE',
    le,
    acteurUserId: acteur,
    scoreCentiemes: null,
    motif,
    statutApres: 'SOUMISE',
  });

  it('rend le score avant, le motif, le score après et les deux acteurs — CA-4', () => {
    const cycles = composerCycles([
      finalisation('2028-02-01T09:00:00.000Z', 'rh-1', 400),
      reouverture('2028-02-03T09:00:00.000Z', 'rh-2', 'Note du critère 3 saisie à l’envers'),
      finalisation('2028-02-05T09:00:00.000Z', 'rh-1', 450),
    ]);

    expect(cycles).toHaveLength(2);
    expect(cycles[0]).toMatchObject({
      rang: 1,
      scoreCentiemes: 400,
      finaliseePar: 'rh-1',
      rouvertePar: 'rh-2',
      motif: 'Note du critère 3 saisie à l’envers',
      statutApres: 'SOUMISE',
    });
    expect(cycles[1]).toMatchObject({ rang: 2, scoreCentiemes: 450, finaliseePar: 'rh-1' });
    // Le cycle courant n'est pas refermé : il tient encore.
    expect(cycles[1]?.rouverteLe).toBeNull();
  });

  it('conserve chaque cycle dans l’ordre — CA-5', () => {
    const cycles = composerCycles([
      finalisation('2028-02-01T09:00:00.000Z', 'rh-1', 400),
      reouverture('2028-02-02T09:00:00.000Z', 'rh-1', 'Première correction, critère 3'),
      finalisation('2028-02-03T09:00:00.000Z', 'rh-1', 450),
      reouverture('2028-02-04T09:00:00.000Z', 'rh-2', 'Seconde correction, critère 5'),
      finalisation('2028-02-05T09:00:00.000Z', 'rh-2', 475),
    ]);

    expect(cycles.map((cycle) => cycle.rang)).toEqual([1, 2, 3]);
    expect(cycles.map((cycle) => cycle.scoreCentiemes)).toEqual([400, 450, 475]);
    expect(cycles.map((cycle) => cycle.motif)).toEqual([
      'Première correction, critère 3',
      'Seconde correction, critère 5',
      null,
    ]);
  });

  it('rend un cycle sans finalisation quand on rouvre une évaluation soumise', () => {
    const cycles = composerCycles([
      {
        ...reouverture('2028-02-02T09:00:00.000Z', 'rh-1', 'Le manager s’est trompé de ligne'),
        statutApres: 'BROUILLON',
      },
    ]);

    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toMatchObject({ finaliseeLe: null, statutApres: 'BROUILLON' });
  });

  it('ne rend aucun cycle sur une évaluation que personne n’a arrêtée', () => {
    expect(composerCycles([])).toEqual([]);
  });
});
