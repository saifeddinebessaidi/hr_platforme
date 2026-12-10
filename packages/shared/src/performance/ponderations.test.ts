import { describe, expect, it } from 'vitest';
import {
  PONDERATION_TOTALE,
  creerModeleSchema,
  etatPonderations,
  ponderationsCompletes,
} from './modele.schema';

/**
 * `RG-EVA-03` — la somme vaut **exactement** 100 % (HRP-076, `CA-EVA-03`,
 * `TST-015`).
 *
 * Le mot « exactement » écarte toute tolérance, et c'est pourquoi les
 * pondérations sont des entiers : `0.4 + 0.25 + 0.2 + 0.15` ne vaut pas
 * exactement `1.0` en virgule flottante, et une tolérance posée ici se
 * retrouverait dans tous les scores.
 */

const poids = (valeurs: readonly number[]) =>
  valeurs.map((ponderation, index) => ({
    libelle: `Critère ${String(index)}`,
    ponderation,
    ordre: index,
    obligatoire: true,
  }));

describe('etatPonderations — le jeu de cas de TST-015', () => {
  it.each([
    ['100 % en quatre critères — l’exemple de la documentation', [4000, 2500, 2000, 1500], true],
    ['95 % — CA-1, CA-EVA-03', [9500], false],
    ['99,99 % — CA-4, trois tiers arrondis vers le bas', [3333, 3333, 3333], false],
    ['100,00 % — CA-3, le dernier tiers absorbe le centième', [3333, 3333, 3334], true],
    ['100,01 % — un centième de trop', [3334, 3333, 3334], false],
    ['aucun critère — CA-5', [], false],
  ])('%s', (_cas, valeurs, attendu) => {
    expect(etatPonderations(poids(valeurs)).complet).toBe(attendu);
  });

  it('dit le total **et** l’écart, signé', () => {
    // L'un dit où l'on en est, l'autre ce qu'il reste à faire : l'écran n'a
    // pas à soustraire pour l'afficher.
    expect(etatPonderations(poids([9500]))).toEqual({
      total: 9500,
      ecart: -500,
      criteres: 1,
      complet: false,
    });

    expect(etatPonderations(poids([5000, 6000])).ecart).toBe(1000);
  });

  it('distingue la grille vide de la grille incomplète — CA-5', () => {
    // « Aucun critère » et « il manque 5 % » n'appellent pas la même
    // correction.
    expect(etatPonderations([])).toMatchObject({ criteres: 0, total: 0 });
    expect(etatPonderations(poids([9500]))).toMatchObject({ criteres: 1 });
  });

  it('n’admet aucune tolérance : un centième suffit à refuser', () => {
    expect(ponderationsCompletes(poids([PONDERATION_TOTALE - 1]))).toBe(false);
    expect(ponderationsCompletes(poids([PONDERATION_TOTALE + 1]))).toBe(false);
    expect(ponderationsCompletes(poids([PONDERATION_TOTALE]))).toBe(true);
  });
});

describe('le brouillon ne subit pas la règle — CA-2', () => {
  const brouillon = (valeurs: readonly number[]) => ({
    nom: 'Grille en cours',
    echelle: { minimum: 1, maximum: 5, pas: 'ENTIER' as const },
    criteres: poids(valeurs),
  });

  it('accepte un total incomplet', () => {
    // Une grille se construit critère par critère : refuser l'enregistrement
    // obligerait à la saisir d'un trait, ou à inventer des poids provisoires
    // qu'on oublierait de corriger.
    expect(creerModeleSchema.safeParse(brouillon([4000])).success).toBe(true);
  });

  it('accepte une grille encore vide', () => {
    expect(creerModeleSchema.safeParse(brouillon([])).success).toBe(true);
  });

  it('refuse malgré tout une pondération nulle ou négative — CA-6', () => {
    expect(creerModeleSchema.safeParse(brouillon([0])).success).toBe(false);
    expect(creerModeleSchema.safeParse(brouillon([-100])).success).toBe(false);
  });

  it('refuse une pondération supérieure à 100 % — CA-6', () => {
    expect(creerModeleSchema.safeParse(brouillon([PONDERATION_TOTALE + 1])).success).toBe(false);
  });
});
