import { describe, expect, it } from 'vitest';
import {
  avantDe,
  changementsQuerySchema,
  differenceStructurelle,
  rejeterChangementSchema,
  separerSaisie,
  verdictDecisionChangement,
} from './changement.schema';

const ACTUEL = {
  poste: 'Comptable',
  departementId: 'dep-1',
  equipeId: null,
  roleId: null,
  siteId: 'site-1',
  gradeId: null,
  managerId: 'chef-1',
};

describe('quatre yeux — séparation de la saisie', () => {
  it('range les champs structurants à part, le reste passe', () => {
    const { structurels, autres } = separerSaisie({
      poste: 'Auditeur',
      managerId: null,
      prenom: 'Amina',
      telephone: undefined,
    });
    expect(structurels).toEqual({ poste: 'Auditeur', managerId: null });
    expect(autres).toEqual({ prenom: 'Amina' });
  });

  it('ne garde que ce qui change réellement — `null` compris', () => {
    expect(
      differenceStructurelle(ACTUEL, {
        poste: 'Comptable',
        departementId: 'dep-2',
        gradeId: null,
        managerId: null,
      }),
    ).toEqual({ departementId: 'dep-2', managerId: null });
  });

  it('l’avant ne porte que les champs demandés', () => {
    expect(avantDe(ACTUEL, { departementId: 'dep-2', managerId: null })).toEqual({
      departementId: 'dep-1',
      managerId: 'chef-1',
    });
  });
});

describe('quatre yeux — verdict', () => {
  it('le demandeur ne tranche pas sa propre demande', () => {
    expect(verdictDecisionChangement('EN_ATTENTE', 'u1', 'u1')).toBe('PROPRE_DEMANDE');
    expect(verdictDecisionChangement('EN_ATTENTE', 'u1', 'u2')).toBe('AUTORISE');
  });

  it('une demande tranchée n’attend plus rien, même de son auteur', () => {
    for (const statut of ['APPROUVEE', 'REJETEE', 'ANNULEE'] as const) {
      expect(verdictDecisionChangement(statut, 'u1', 'u2')).toBe('DEJA_TRAITEE');
      expect(verdictDecisionChangement(statut, 'u1', 'u1')).toBe('DEJA_TRAITEE');
    }
  });
});

describe('quatre yeux — schémas', () => {
  it('un rejet exige dix caractères, espaces exclus', () => {
    expect(rejeterChangementSchema.safeParse({ motif: '   court   ' }).success).toBe(false);
    expect(rejeterChangementSchema.safeParse({ motif: 'Poste hors grille.' }).success).toBe(true);
    expect(rejeterChangementSchema.safeParse({ motif: 'Poste hors grille.', x: 1 }).success).toBe(
      false,
    );
  });

  it('la file refuse un sélecteur inconnu plutôt que de l’ignorer', () => {
    expect(changementsQuerySchema.safeParse({ statut: 'APPROUVEE' }).success).toBe(true);
    expect(changementsQuerySchema.safeParse({ employeId: 'x' }).success).toBe(false);
  });
});
