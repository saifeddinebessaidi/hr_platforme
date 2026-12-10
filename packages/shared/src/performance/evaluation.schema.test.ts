import { describe, expect, it } from 'vitest';
import type { StatutEvaluation } from './campagne.schema';
import {
  STATUTS_A_RENDRE,
  brouillonEvaluationSchema,
  etatSaisie,
  evaluationEnRetard,
  progressionDe,
} from './evaluation.schema';

/**
 * Retard et avancement de la file du manager (HRP-081, `CA-3`, `CA-7`).
 *
 * Deux règles qui s'affichent sur un écran et se décident sans base : elles
 * s'éprouvent donc sur un tableau de cas, pas à travers trois couches.
 */

describe('evaluationEnRetard — CA-3', () => {
  const ECHEANCE = '2028-01-31';

  it.each([
    ['A_FAIRE', '2028-02-01', true],
    ['BROUILLON', '2028-02-01', true],
    // Soumise : le manager a fait sa part, la finalisation ne dépend plus de
    // lui — lui reprocher l'attente d'un autre serait faux.
    ['SOUMISE', '2028-02-01', false],
    ['FINALISEE', '2028-02-01', false],
    ['A_FAIRE', '2028-01-30', false],
  ] as const)('%s au %s : en retard = %s', (statut, aujourdhui, attendu) => {
    expect(evaluationEnRetard(statut, ECHEANCE, aujourdhui)).toBe(attendu);
  });

  it('le jour de la clôture, la saisie est encore ouverte', () => {
    // L'échéance est **atteinte**, pas dépassée : signaler un retard le matin
    // du dernier jour ferait courir tout le monde pour rien.
    expect(evaluationEnRetard('A_FAIRE', ECHEANCE, ECHEANCE)).toBe(false);
  });

  it('les statuts à rendre sont déclarés, pas déduits d’une négation', () => {
    // Une négation aurait signalé en retard un statut ajouté demain sans que
    // personne l'ait décidé (`HRP-080`, même règle).
    expect(STATUTS_A_RENDRE).toEqual(['A_FAIRE', 'BROUILLON']);
  });
});

describe('progressionDe — CA-7', () => {
  const file = (...statuts: StatutEvaluation[]) => statuts.map((statut) => ({ statut }));

  it('compte les finalisées sur le total', () => {
    expect(progressionDe(file('FINALISEE', 'FINALISEE', 'A_FAIRE', 'BROUILLON'))).toEqual({
      finalisees: 2,
      nonRealisees: 0,
      annulees: 0,
      total: 4,
      pourcentageCentiemes: 5000,
    });
  });

  /**
   * `HRP-088`, `CA-7` — et c'est **l'inverse** des non réalisées, à dessein :
   * une évaluation non réalisée décrit un travail attendu qui n'a pas eu
   * lieu, une évaluation annulée un travail qui n'est **plus** attendu.
   * Laisser la seconde au dénominateur aurait empêché la barre d'un manager
   * d'atteindre 100 % parce que quelqu'un de son équipe a démissionné.
   */
  it('retire les annulées du total — HRP-088, CA-7', () => {
    expect(progressionDe(file('FINALISEE', 'ANNULEE'))).toEqual({
      finalisees: 1,
      nonRealisees: 0,
      annulees: 1,
      total: 1,
      pourcentageCentiemes: 10_000,
    });
  });

  it('ne compte pas une soumise comme terminée', () => {
    // Une évaluation soumise peut encore être renvoyée (`HRP-087`) : la
    // compter afficherait 100 % devant du travail restant.
    expect(progressionDe(file('SOUMISE', 'SOUMISE')).finalisees).toBe(0);
  });

  it('rend zéro sur une file vide, sans diviser par zéro', () => {
    expect(progressionDe([])).toEqual({
      finalisees: 0,
      nonRealisees: 0,
      annulees: 0,
      total: 0,
      pourcentageCentiemes: 0,
    });
  });

  it('compte les non réalisées à part, sans les retirer du total — HRP-086, CA-6', () => {
    // Les soustraire aurait affiché 100 % devant un travail qui n'a pas eu
    // lieu, ce que compter les finalisées plutôt que les soumises cherchait
    // déjà à éviter.
    expect(progressionDe(file('FINALISEE', 'NON_REALISEE', 'NON_REALISEE'))).toEqual({
      finalisees: 1,
      nonRealisees: 2,
      annulees: 0,
      total: 3,
      pourcentageCentiemes: 3333,
    });
  });

  it('garde le pourcentage en centièmes entiers', () => {
    // Un tiers n'a pas d'écriture décimale finie : en flottant, l'écran
    // aurait affiché « 33.33333333333333 % », et deux composants auraient
    // arrondi différemment.
    const progression = progressionDe(file('FINALISEE', 'A_FAIRE', 'A_FAIRE'));
    expect(progression.pourcentageCentiemes).toBe(3333);
    expect(Number.isInteger(progression.pourcentageCentiemes)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// HRP-082 — l'état de la saisie
// ---------------------------------------------------------------------------

describe('etatSaisie — CA-5, CA-6', () => {
  const OUVERTE = { statut: 'LANCEE', clotureLe: '2028-01-31' } as const;

  it('est ouverte sur une évaluation à faire dans une campagne lancée', () => {
    expect(etatSaisie('A_FAIRE', OUVERTE, '2028-01-10')).toEqual({
      modifiable: true,
      motif: null,
    });
    expect(etatSaisie('BROUILLON', OUVERTE, '2028-01-10').modifiable).toBe(true);
  });

  it('se ferme dès la soumission, et le dit — CA-5', () => {
    expect(etatSaisie('SOUMISE', OUVERTE, '2028-01-10')).toEqual({
      modifiable: false,
      motif: 'SOUMISE',
    });
  });

  it('distingue finalisée de soumise', () => {
    // « Vous avez déjà soumis » se corrige en demandant une réouverture ;
    // « elle est finalisée » ne se corrige plus du tout.
    expect(etatSaisie('FINALISEE', OUVERTE, '2028-01-10').motif).toBe('FINALISEE');
  });

  it('reste ouverte le jour même de la clôture — CA-6', () => {
    // L'échéance est **atteinte**, pas dépassée (`HRP-046`, `HRP-081`).
    expect(etatSaisie('A_FAIRE', OUVERTE, '2028-01-31').modifiable).toBe(true);
    expect(etatSaisie('A_FAIRE', OUVERTE, '2028-02-01')).toEqual({
      modifiable: false,
      motif: 'CAMPAGNE_CLOSE',
    });
  });

  it('se ferme sur une campagne clôturée, même avant l’échéance', () => {
    expect(
      etatSaisie('A_FAIRE', { statut: 'CLOTUREE', clotureLe: '2028-01-31' }, '2028-01-10').motif,
    ).toBe('CAMPAGNE_CLOSE');
  });

  it('le statut de l’évaluation prime sur celui de la campagne', () => {
    // Une évaluation rendue à l'heure reste « soumise » quand la campagne se
    // ferme : annoncer « la campagne est close » serait faux, et enverrait
    // demander une prolongation dont on n'a pas besoin.
    expect(
      etatSaisie('SOUMISE', { statut: 'CLOTUREE', clotureLe: '2028-01-31' }, '2028-02-10').motif,
    ).toBe('SOUMISE');
  });
});

describe('brouillonEvaluationSchema — CA-2', () => {
  const uuid = '0194d2c0-0000-7000-8000-000000000001';

  it('accepte une réponse partielle : l’enregistrement part aussi à la perte de focus', () => {
    const resultat = brouillonEvaluationSchema.safeParse({
      version: 3,
      reponses: [{ critereId: uuid, commentaire: 'Très bonne année.' }],
    });
    expect(resultat.success).toBe(true);
  });

  it('distingue « ne change rien » de « efface la note »', () => {
    // Une clé absente ne touche à rien ; `null` retire la note posée par
    // erreur. Les confondre rendrait une note ineffaçable.
    const efface = brouillonEvaluationSchema.parse({
      version: 1,
      reponses: [{ critereId: uuid, note: null }],
    });
    expect(efface.reponses?.[0]).toEqual({ critereId: uuid, note: null });
  });

  it('refuse une note qui n’est pas un demi-point entier', () => {
    expect(
      brouillonEvaluationSchema.safeParse({
        version: 1,
        reponses: [{ critereId: uuid, note: 7.4 }],
      }).success,
    ).toBe(false);
  });

  it('refuse tout champ qu’il ne connaît pas', () => {
    // `.strict()` : le client qui envoie `statut` croit qu'il sert
    // (`HRP-072`, `HRP-081`).
    expect(brouillonEvaluationSchema.safeParse({ version: 1, statut: 'SOUMISE' }).success).toBe(
      false,
    );
  });

  it('exige la version — CA-8', () => {
    expect(brouillonEvaluationSchema.safeParse({ pointsForts: 'Rien' }).success).toBe(false);
  });
});
