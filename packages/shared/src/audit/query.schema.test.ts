import { describe, expect, it } from 'vitest';
import { auditQuerySchema, differenceAudit } from './query.schema';

/**
 * Lecture du journal d'audit : filtres et différence (HRP-027).
 *
 * La différence champ par champ est la règle que l'écran `CFG-AUD-001`
 * applique à chaque entrée (`CA-2`). Elle est éprouvée ici, sans navigateur.
 */

describe('différence avant/après (CA-2)', () => {
  it('rend les champs modifiés, avec leurs deux valeurs', () => {
    const lignes = differenceAudit({
      before: { poste: 'Développeuse', site: 'Tunis' },
      after: { poste: 'Développeuse senior', site: 'Tunis' },
      sensitiveFields: [],
    });

    expect(lignes).toEqual([
      { champ: 'poste', avant: 'Développeuse', apres: 'Développeuse senior', masque: false },
    ]);
  });

  it('écarte les champs inchangés : une différence montre ce qui a changé', () => {
    const lignes = differenceAudit({
      before: { poste: 'Développeuse' },
      after: { poste: 'Développeuse' },
      sensitiveFields: [],
    });

    expect(lignes).toEqual([]);
  });

  it('traite une création : aucun avant, tout en après', () => {
    const lignes = differenceAudit({
      before: null,
      after: { poste: 'Développeuse' },
      sensitiveFields: [],
    });

    expect(lignes).toEqual([
      { champ: 'poste', avant: undefined, apres: 'Développeuse', masque: false },
    ]);
  });

  it('traite une suppression : tout en avant, aucun après', () => {
    const lignes = differenceAudit({
      before: { poste: 'Développeuse' },
      after: null,
      sensitiveFields: [],
    });

    expect(lignes[0]).toMatchObject({ champ: 'poste', apres: undefined });
  });

  it('garde un champ sensible même masqué des deux côtés (CA-4)', () => {
    // Les deux valeurs sont identiques une fois masquées ; les écarter
    // reviendrait à cacher que le salaire a changé.
    const lignes = differenceAudit({
      before: { salaire: '•••' },
      after: { salaire: '•••' },
      sensitiveFields: ['salaire'],
    });

    expect(lignes).toEqual([{ champ: 'salaire', avant: '•••', apres: '•••', masque: true }]);
  });

  it('compare des valeurs structurées sans se tromper', () => {
    const lignes = differenceAudit({
      before: { sites: ['Tunis', 'Sfax'] },
      after: { sites: ['Tunis', 'Sfax'] },
      sensitiveFields: [],
    });

    expect(lignes).toEqual([]);
  });

  it('conserve l’ordre : les champs de l’avant d’abord', () => {
    const lignes = differenceAudit({
      before: { a: 1, b: 2 },
      after: { b: 3, c: 4, a: 9 },
      sensitiveFields: [],
    });

    expect(lignes.map((ligne) => ligne.champ)).toEqual(['a', 'b', 'c']);
  });
});

describe('filtres de recherche (CA-1)', () => {
  it('applique la pagination par défaut', () => {
    const resultat = auditQuerySchema.parse({});

    expect(resultat.page).toBe(1);
    expect(resultat.pageSize).toBeGreaterThan(0);
  });

  it('convertit les dates de la chaîne de requête', () => {
    const resultat = auditQuerySchema.parse({ depuis: '2026-01-01', jusqua: '2026-02-01' });

    expect(resultat.depuis).toBeInstanceOf(Date);
    expect(resultat.jusqua?.getUTCMonth()).toBe(1);
  });

  it('refuse un acteur qui n’est pas un identifiant', () => {
    expect(() => auditQuerySchema.parse({ acteur: 'alice' })).toThrow();
  });

  it('refuse une page trop grande : un export déguisé n’est pas une consultation', () => {
    expect(() => auditQuerySchema.parse({ pageSize: 5000 })).toThrow();
  });
});
