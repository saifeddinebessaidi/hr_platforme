import { describe, expect, it } from 'vitest';
import { STATUTS_EVALUATION, type StatutEvaluation } from './campagne.schema';
import {
  GESTES_CLOTURE,
  STATUTS_VERROUILLES,
  VERDICTS_FINALISATION,
  evaluationVerrouillee,
  marquageCloture,
  verdictFinalisation,
} from './finalisation';

/**
 * Transitions de finalisation (HRP-086, `RG-EVA-06`).
 *
 * Les deux fonctions sont **totales sur les statuts** : les tables ci-dessous
 * les épuisent, et un statut ajouté demain fait échouer le dernier test de
 * chaque groupe plutôt que de recevoir un comportement par défaut
 * (`HRP-080`, même exigence).
 */

const AUTO = { finalisationAutomatique: true };
const MANUEL = { finalisationAutomatique: false };

describe('verdictFinalisation — CA-1, CA-3', () => {
  it.each([
    ['SOUMISE', 'FINALISABLE'],
    ['FINALISEE', 'DEJA_ARRETEE'],
    ['NON_REALISEE', 'DEJA_ARRETEE'],
    ['A_FAIRE', 'NON_SOUMISE'],
    ['BROUILLON', 'NON_SOUMISE'],
  ] as const)('%s → %s', (statut, verdict) => {
    expect(verdictFinalisation(statut)).toBe(verdict);
  });

  it('couvre tous les statuts, et rend toujours un verdict déclaré', () => {
    for (const statut of STATUTS_EVALUATION) {
      expect(VERDICTS_FINALISATION).toContain(verdictFinalisation(statut));
    }
  });

  it('ne finalise que ce qui a été rendu', () => {
    const finalisables = STATUTS_EVALUATION.filter(
      (statut) => verdictFinalisation(statut) === 'FINALISABLE',
    );
    expect(finalisables).toEqual(['SOUMISE']);
  });
});

describe('evaluationVerrouillee — CA-2', () => {
  it('ferme l’écriture sur une évaluation arrêtée', () => {
    // `HRP-088` — une évaluation annulée par le départ de l'évalué est
    // arrêtée comme les deux autres, mais sans réouverture possible.
    expect(STATUTS_EVALUATION.filter(evaluationVerrouillee)).toEqual([
      'FINALISEE',
      'NON_REALISEE',
      'ANNULEE',
    ]);
    expect(STATUTS_VERROUILLES).toEqual(['FINALISEE', 'NON_REALISEE', 'ANNULEE']);
  });
});

describe('marquageCloture — CA-5, CA-6', () => {
  it.each([
    ['SOUMISE', 'FINALISER'],
    ['A_FAIRE', 'MARQUER_NON_REALISEE'],
    ['BROUILLON', 'MARQUER_NON_REALISEE'],
    ['FINALISEE', 'INCHANGE'],
    ['NON_REALISEE', 'INCHANGE'],
  ] as const)('finalisation automatique : %s → %s', (statut, geste) => {
    expect(marquageCloture(statut, AUTO)).toBe(geste);
  });

  it('sans finalisation automatique, la soumise attend les RH', () => {
    expect(marquageCloture('SOUMISE', MANUEL)).toBe('INCHANGE');
  });

  it('mais une évaluation jamais rendue est marquée quelle que soit la politique', () => {
    // `CA-6` ne dépend d'aucun réglage : non faite est non faite, et c'est ce
    // que le rapport doit compter.
    for (const statut of ['A_FAIRE', 'BROUILLON'] as StatutEvaluation[]) {
      expect(marquageCloture(statut, MANUEL)).toBe('MARQUER_NON_REALISEE');
    }
  });

  it('couvre tous les statuts, et rend toujours un geste déclaré', () => {
    for (const statut of STATUTS_EVALUATION) {
      expect(GESTES_CLOTURE).toContain(marquageCloture(statut, AUTO));
      expect(GESTES_CLOTURE).toContain(marquageCloture(statut, MANUEL));
    }
  });
});
