import { describe, expect, it } from 'vitest';
import { VERDICTS_EVALUATEUR, verdictEvaluateur } from './evaluateur';

/**
 * La règle absolue de `RG-EVA-02` (HRP-085).
 *
 * Elle se décide sur trois identifiants : elle s'éprouve donc sur un tableau
 * de cas, et non à travers un contrôleur, une transaction et une base.
 */

const MOI = 'emp-moi';
const AUTRE = 'emp-autre';

describe('verdictEvaluateur', () => {
  it.each([
    ['mon collaborateur, dont je suis l’évaluateur', AUTRE, MOI, 'EVALUATEUR'],
    ['moi-même', MOI, AUTRE, 'AUTO_EVALUATION'],
    ['quelqu’un que je n’évalue pas', AUTRE, 'emp-tiers', 'TIERS'],
    ['une évaluation sans évaluateur désigné', AUTRE, null, 'TIERS'],
  ] as const)('%s → %s', (_cas, evalueId, evaluateurId, attendu) => {
    expect(verdictEvaluateur(MOI, { evalueId, evaluateurId })).toBe(attendu);
  });

  it('fait primer l’auto-évaluation sur la désignation — règle absolue', () => {
    // La situation n'est pas censée exister : un dossier n'est pas son propre
    // manager (`HRP-037`) et l'évaluateur est figé depuis ce lien
    // (`HRP-078`). Mais « pas censé exister » n'est pas une décision — ici on
    // dit laquelle des deux règles gagne, et une contrainte en base refuse la
    // ligne de toute façon (`HRP-063`, même façon de poser la règle deux fois).
    expect(verdictEvaluateur(MOI, { evalueId: MOI, evaluateurId: MOI })).toBe('AUTO_EVALUATION');
  });

  it('n’a que trois verdicts, déclarés', () => {
    // Une négation — « tout sauf l'évaluateur » — aurait confondu les deux
    // refus, qui n'ont ni le même code HTTP ni la même trace (`HRP-080`).
    expect(VERDICTS_EVALUATEUR).toEqual(['EVALUATEUR', 'AUTO_EVALUATION', 'TIERS']);
  });
});
