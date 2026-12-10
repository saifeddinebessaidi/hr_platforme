import { describe, expect, it } from 'vitest';
import {
  composerPlanification,
  equipeSansSoi,
  etatLigne,
  lignesAttendues,
  planificationSoumise,
  type EnveloppePlanification,
  type LignePlanificationPrime,
} from './planification';
import { saisirLignePlanificationSchema } from './planification.schema';
import { scorePourCentDuBareme } from './calcul';
import { justificationRequise } from './recommandation';

/**
 * HRP-121 — planification des primes d'une équipe.
 *
 * « Unitaire : seuil de justification ; totalisation ; exclusion du
 * manager. » Les trois sont ici, sur les fonctions que le serveur **et**
 * l'écran exécutent (`CA-2`, `CA-3`, `CA-9`).
 */

const DEPT_A = 'aaaaaaaa-0000-7000-8000-000000000001';
const DEPT_B = 'aaaaaaaa-0000-7000-8000-000000000002';

function ligne(surcharge: Partial<LignePlanificationPrime> = {}): LignePlanificationPrime {
  return {
    employeId: 'e-1',
    employeNom: 'Inès Morel',
    poste: 'Analyste',
    departementId: DEPT_A,
    departement: 'Finance',
    recommandationId: null,
    statut: null,
    scoreCentiemes: 410,
    echelleMaximum: 5,
    scorePourCent: 8200,
    baseCentimes: 4_800_000,
    montantSuggereCentimes: 480_000,
    suggestionFigee: false,
    motifSansSuggestion: null,
    montantCentimes: null,
    justification: null,
    seuilJustification: 2_000,
    modifiable: true,
    ...surcharge,
  };
}

function enveloppe(surcharge: Partial<EnveloppePlanification> = {}): EnveloppePlanification {
  return {
    departementId: DEPT_A,
    departement: 'Finance',
    exercice: 2026,
    alloueCentimes: 1_000_000,
    plafondCentimes: 1_000_000,
    disponibleCentimes: 1_000_000,
    perimetre: [DEPT_A],
    ...surcharge,
  };
}

describe('CA-2 — seuil de justification', () => {
  it('en deçà du seuil, aucun mot n’est exigé', () => {
    // 4 800 € suggérés, 20 % de tolérance : jusqu'à 5 760 € inclus.
    expect(justificationRequise(576_000, 480_000, 2_000)).toBe(false);
    expect(justificationRequise(384_000, 480_000, 2_000)).toBe(false);
  });

  it('au-delà du seuil, dans un sens comme dans l’autre, il l’est', () => {
    expect(justificationRequise(576_001, 480_000, 2_000)).toBe(true);
    expect(justificationRequise(383_999, 480_000, 2_000)).toBe(true);
  });

  it('un seuil nul rend tout écart motivé — la règle de HRP-120', () => {
    expect(justificationRequise(480_001, 480_000, 0)).toBe(true);
    expect(justificationRequise(480_000, 480_000, 0)).toBe(false);
  });

  it('CA-6 — sans suggestion, toute saisie se justifie, zéro compris', () => {
    expect(justificationRequise(0, null, 10_000)).toBe(true);
    expect(justificationRequise(null, null, 2_000)).toBe(false);
  });

  it('l’état d’une ligne lit le seuil de **sa** politique', () => {
    const tolerante = ligne({ montantCentimes: 600_000, seuilJustification: 5_000 });
    const stricte = ligne({ montantCentimes: 600_000, seuilJustification: 1_000 });
    expect(etatLigne(tolerante)).toEqual({ ecartPourCent: 2_500, justificationRequise: false });
    expect(etatLigne(stricte)).toEqual({ ecartPourCent: 2_500, justificationRequise: true });
  });
});

describe('CA-3, CA-4 — totalisation', () => {
  it('une ligne vide ne vaut pas zéro', () => {
    const totaux = composerPlanification(
      [ligne({ montantCentimes: 300_000 }), ligne({ employeId: 'e-2' })],
      enveloppe(),
    );
    expect(totaux).toMatchObject({
      totalRecommandeCentimes: 300_000,
      lignesSaisies: 1,
      lignes: 2,
      resteCentimes: 700_000,
      horsEnveloppe: false,
    });
  });

  it('un dépassement est signalé, jamais bloquant', () => {
    const totaux = composerPlanification(
      [ligne({ montantCentimes: 600_000 }), ligne({ employeId: 'e-2', montantCentimes: 500_000 })],
      enveloppe(),
    );
    expect(totaux.resteCentimes).toBe(-100_000);
    expect(totaux.horsEnveloppe).toBe(true);
  });

  it('une ligne d’un autre département ne puise pas dans cette enveloppe', () => {
    const totaux = composerPlanification(
      [
        ligne({ montantCentimes: 600_000 }),
        ligne({ employeId: 'e-2', departementId: DEPT_B, montantCentimes: 900_000 }),
      ],
      enveloppe(),
    );
    expect(totaux.totalRecommandeCentimes).toBe(1_500_000);
    expect(totaux.totalDansEnveloppeCentimes).toBe(600_000);
    expect(totaux.horsEnveloppe).toBe(false);
  });

  it('une enveloppe consolidée couvre sa branche', () => {
    const totaux = composerPlanification(
      [ligne({ employeId: 'e-2', departementId: DEPT_B, montantCentimes: 900_000 })],
      enveloppe({ perimetre: [DEPT_A, DEPT_B] }),
    );
    expect(totaux.totalDansEnveloppeCentimes).toBe(900_000);
  });

  it('rien d’alloué n’est pas zéro : sans enveloppe, ni reste ni dépassement', () => {
    const totaux = composerPlanification([ligne({ montantCentimes: 600_000 })], null);
    expect(totaux.resteCentimes).toBeNull();
    expect(totaux.horsEnveloppe).toBe(false);
  });

  it('nomme les lignes dont l’écart n’est pas motivé', () => {
    const totaux = composerPlanification(
      [
        ligne({ montantCentimes: 900_000 }),
        ligne({ employeId: 'e-2', montantCentimes: 900_000, justification: '   ' }),
        ligne({ employeId: 'e-3', montantCentimes: 900_000, justification: 'Projet livré seul' }),
      ],
      enveloppe(),
    );
    expect(totaux.justificationsManquantes).toEqual(['e-1', 'e-2']);
  });
});

describe('CA-8 — soumise, dérivé des statuts', () => {
  it('un tableau sans pièce n’est pas soumis', () => {
    expect(planificationSoumise([null, null])).toBe(false);
  });

  it('une pièce au brouillon garde la saisie ouverte', () => {
    expect(planificationSoumise(['RECOMMANDEE', 'BROUILLON'])).toBe(false);
  });

  it('toutes les pièces hors du brouillon : soumise', () => {
    expect(planificationSoumise(['RECOMMANDEE', null, 'APPROUVEE'])).toBe(true);
  });
});

describe('soumission — lignes attendues', () => {
  it('un dossier qu’aucune politique ne couvre n’est pas attendu', () => {
    expect(
      lignesAttendues([
        ligne({ employeId: 'e-1' }),
        ligne({ employeId: 'e-2', motifSansSuggestion: 'SANS_POLITIQUE' }),
        ligne({ employeId: 'e-3', montantCentimes: 0 }),
      ]),
    ).toEqual(['e-1']);
  });
});

describe('CA-9, RG-PRI-03 — le manager n’est jamais dans sa liste', () => {
  it('retire son propre dossier, quelle que soit la portée qui l’a produit', () => {
    const equipe = [{ id: 'm-1' }, { id: 'e-1' }, { id: 'e-2' }];
    expect(equipeSansSoi(equipe, 'm-1').map((dossier) => dossier.id)).toEqual(['e-1', 'e-2']);
  });

  it('sans dossier, il n’y a rien à retirer', () => {
    expect(equipeSansSoi([{ id: 'e-1' }], null)).toHaveLength(1);
  });
});

describe('saisie d’une ligne', () => {
  it('une case effacée est nulle, pas zéro', () => {
    expect(saisirLignePlanificationSchema.parse({ montantCentimes: null })).toEqual({
      montantCentimes: null,
    });
  });

  it('refuse un montant décimal et un sélecteur de population', () => {
    expect(saisirLignePlanificationSchema.safeParse({ montantCentimes: 10.5 }).success).toBe(false);
    expect(
      saisirLignePlanificationSchema.safeParse({ montantCentimes: 100, employeId: 'x' }).success,
    ).toBe(false);
  });

  it('une justification trop courte est refusée', () => {
    expect(
      saisirLignePlanificationSchema.safeParse({ montantCentimes: 100, justification: 'court' })
        .success,
    ).toBe(false);
  });
});

describe('unité du score dans le barème', () => {
  it('80 % d’une grille sur 5 se lit 8 000 centièmes, pas 800', () => {
    // Le défaut corrigé : la performance publie des dixièmes (`HRP-083`), le
    // barème lit des centièmes (`HRP-117`).
    expect(scorePourCentDuBareme(400, 5)).toBe(8_000);
    expect(scorePourCentDuBareme(814, 10)).toBe(8_140);
    expect(scorePourCentDuBareme(500, 5)).toBe(10_000);
  });
});
