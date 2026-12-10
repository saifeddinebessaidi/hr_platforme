import { describe, expect, it } from 'vitest';
import { STATUTS_EVALUATION, type StatutEvaluation } from './campagne.schema';
import { STATUTS_VERROUILLES } from './finalisation';
import {
  GESTES_CHANGEMENT_MANAGER_PAR_STATUT,
  MOTIFS_ANNULATION,
  NOTE_COMPLEMENTAIRE_MIN,
  STATUTS_ANNOTABLES,
  STATUTS_ANNULABLES,
  STATUTS_REAFFECTABLES,
  gesteChangementManager,
  gesteDepartEvalue,
  noteComplementaireSchema,
  verdictNote,
} from './reaffectation';
import { REOUVERTURES } from './reouverture';

/**
 * `RG-EVA-07` éprouvée **sans base** (HRP-088).
 *
 * C'est l'objet même du ticket : la règle tient en une table, et une table
 * s'éprouve comme une table. La vérifier à travers un contrôleur, une
 * transaction et trois jointures aurait éprouvé le chemin, pas la règle.
 */
describe('Réaffectation — changement de manager (RG-EVA-07)', () => {
  it('réaffecte ce qui n’est pas rendu — CA-1', () => {
    expect(gesteChangementManager('A_FAIRE')).toBe('REAFFECTER');
    expect(gesteChangementManager('BROUILLON')).toBe('REAFFECTER');
  });

  it('laisse la copie rendue à son auteur et ouvre la note — CA-2', () => {
    expect(gesteChangementManager('SOUMISE')).toBe('NOTE_COMPLEMENTAIRE');
  });

  it('ne touche à rien de ce qui est arrêté — CA-4', () => {
    expect(gesteChangementManager('FINALISEE')).toBe('INCHANGE');
    expect(gesteChangementManager('NON_REALISEE')).toBe('INCHANGE');
    expect(gesteChangementManager('ANNULEE')).toBe('INCHANGE');
  });

  /**
   * Le filet du ticket : la table est **totale**. Un statut ajouté demain ne
   * doit pas tomber dans un comportement par défaut — ici, celui-ci n'existe
   * pas, et c'est le compilateur qui l'impose ; ce test le dit aussi pour
   * qui lirait la suite plutôt que les types.
   */
  it('décide pour chaque statut, sans défaut', () => {
    for (const statut of STATUTS_EVALUATION) {
      expect(GESTES_CHANGEMENT_MANAGER_PAR_STATUT[statut]).toBeDefined();
    }
    expect(Object.keys(GESTES_CHANGEMENT_MANAGER_PAR_STATUT).sort()).toEqual(
      [...STATUTS_EVALUATION].sort(),
    );
  });

  it('dérive ses listes de la table, jamais à côté', () => {
    expect(STATUTS_REAFFECTABLES).toEqual(['A_FAIRE', 'BROUILLON']);
    expect(STATUTS_ANNOTABLES).toEqual(['SOUMISE']);
  });

  /**
   * `CA-4` dit la même chose que le verrou de `HRP-086` : ce qui est arrêté
   * ne bouge pas. Les deux listes sont écrites séparément — l'une décrit un
   * geste, l'autre une écriture —, et ce test tient la promesse qu'elles ne
   * divergent pas.
   */
  it('n’accepte aucun geste sur un statut verrouillé — CA-4', () => {
    for (const statut of STATUTS_VERROUILLES) {
      expect(gesteChangementManager(statut)).toBe('INCHANGE');
    }
  });
});

describe('Réaffectation — départ de l’évalué (CA-7)', () => {
  it('annule ce qui n’est pas arrêté', () => {
    expect(gesteDepartEvalue('A_FAIRE')).toBe('ANNULER');
    expect(gesteDepartEvalue('BROUILLON')).toBe('ANNULER');
    expect(gesteDepartEvalue('SOUMISE')).toBe('ANNULER');
    expect(STATUTS_ANNULABLES).toEqual(['A_FAIRE', 'BROUILLON', 'SOUMISE']);
  });

  it('laisse une évaluation finalisée intacte', () => {
    expect(gesteDepartEvalue('FINALISEE')).toBe('INCHANGE');
    expect(gesteDepartEvalue('NON_REALISEE')).toBe('INCHANGE');
  });

  /** Deux passages de la tâche des départs ne font rien la seconde fois. */
  it('est idempotent sans drapeau — HRP-038', () => {
    expect(gesteDepartEvalue('ANNULEE')).toBe('INCHANGE');
  });

  /** Un départ est un fait : aucune réouverture ne le défait. */
  it('n’ouvre aucune réouverture', () => {
    expect(REOUVERTURES.ANNULEE).toBeNull();
  });

  it('nomme son motif plutôt que de le laisser à la prose', () => {
    expect(MOTIFS_ANNULATION.EVALUE_PARTI).toBe('evaluation-evalue-parti');
  });
});

describe('Note complémentaire — qui peut l’écrire (CA-2, CA-6)', () => {
  const EVALUE = 'emp-evalue';
  const ANCIEN = 'emp-ancien-manager';
  const NOUVEAU = 'emp-nouveau-manager';

  const designation = {
    evalueId: EVALUE,
    evaluateurId: ANCIEN,
    managerActuelId: NOUVEAU,
  };

  it('ouvre la note au successeur sur une copie rendue — CA-2', () => {
    expect(verdictNote(NOUVEAU, designation, 'SOUMISE')).toBe('SUCCESSEUR');
  });

  /**
   * L'évaluateur figé n'annote pas sa propre copie : il demande une
   * réouverture (`HRP-087`), qui laisse un motif. Sans cette ligne, la note
   * complémentaire serait devenue le moyen d'écrire après la soumission sans
   * que personne l'ait décidé.
   */
  it('refuse à l’évaluateur d’origine, même sur sa propre évaluation', () => {
    expect(verdictNote(ANCIEN, designation, 'SOUMISE')).toBe('TIERS');
  });

  it('refuse à un tiers quelconque', () => {
    expect(verdictNote('emp-rh', designation, 'SOUMISE')).toBe('TIERS');
  });

  /** `RG-EVA-02` passe devant tout le reste (`HRP-085`, même ordre). */
  it('refuse à l’évalué, même s’il était par ailleurs son propre manager', () => {
    expect(verdictNote(EVALUE, { ...designation, managerActuelId: EVALUE }, 'SOUMISE')).toBe(
      'AUTO_EVALUATION',
    );
  });

  it('refuse hors d’une copie rendue : il n’y a rien à compléter', () => {
    for (const statut of [
      'A_FAIRE',
      'BROUILLON',
      'FINALISEE',
      'NON_REALISEE',
      'ANNULEE',
    ] as const) {
      expect(verdictNote(NOUVEAU, designation, statut satisfies StatutEvaluation)).toBe('TIERS');
    }
  });

  it('exige dix caractères, comme un refus de congé', () => {
    expect(noteComplementaireSchema.safeParse({ contenu: 'court' }).success).toBe(false);
    expect(
      noteComplementaireSchema.safeParse({ contenu: 'a'.repeat(NOTE_COMPLEMENTAIRE_MIN) }).success,
    ).toBe(true);
  });

  /** Ni auteur ni date dans la requête : signer l'avis d'un autre est impossible. */
  it('refuse tout autre champ', () => {
    expect(
      noteComplementaireSchema.safeParse({
        contenu: 'Une observation complémentaire.',
        auteurId: 'emp-rh',
      }).success,
    ).toBe(false);
  });
});
