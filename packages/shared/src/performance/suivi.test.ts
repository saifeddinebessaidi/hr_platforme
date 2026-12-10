import { describe, expect, it } from 'vitest';
import { STATUTS_EVALUATION, type StatutEvaluation } from './campagne.schema';
import {
  REFUS_RELANCE,
  STATUTS_RENDUS,
  aRendreParmi,
  delaiDeSoumission,
  delaiMoyenCentiemes,
  evaluationRendue,
  joursRestants,
  pourcentDe,
  relancerCampagneSchema,
  suiviParDepartement,
  suiviParEvaluateur,
  synthetiser,
  type CampagneSuivie,
  type LigneSuivi,
} from './suivi';

const CAMPAGNE: CampagneSuivie = {
  id: 'cmp-1',
  nom: 'Entretien annuel 2028',
  statut: 'LANCEE',
  lanceeLe: '2028-01-10',
  clotureLe: '2028-02-29',
};

function ligne(partiel: Partial<LigneSuivi> = {}): LigneSuivi {
  return {
    statut: 'A_FAIRE',
    evaluateurId: 'mgr-1',
    evaluateurNom: 'Alice Martin',
    departementId: 'dep-1',
    departement: 'Ingénierie',
    soumiseLe: null,
    ...partiel,
  };
}

describe('HRP-092 — ce qu’est une copie rendue', () => {
  it('est une liste déclarée, jamais une négation', () => {
    expect(STATUTS_EVALUATION.filter(evaluationRendue)).toEqual(['SOUMISE', 'FINALISEE']);
    expect([...STATUTS_RENDUS]).toEqual(['SOUMISE', 'FINALISEE']);
  });

  it('ne crédite ni la non réalisée ni l’annulée', () => {
    // L'une dit « personne ne l'a faite » (`HRP-086`), l'autre « elle n'avait
    // plus d'objet » (`HRP-088`) : aucune des deux n'est un travail rendu.
    expect(evaluationRendue('NON_REALISEE')).toBe(false);
    expect(evaluationRendue('ANNULEE')).toBe(false);
  });
});

describe('HRP-092 — CA-2, le délai moyen', () => {
  it('se compte en jours civils depuis le lancement', () => {
    expect(delaiDeSoumission('2028-01-10', '2028-01-24')).toBe(14);
  });

  it('vaut zéro le jour même, et non “pas de délai”', () => {
    expect(delaiDeSoumission('2028-01-10', '2028-01-10')).toBe(0);
  });

  it('ne rend rien quand il n’y a rien à mesurer', () => {
    expect(delaiDeSoumission('2028-01-10', null)).toBeNull();
    expect(delaiDeSoumission(null, '2028-01-24')).toBeNull();
  });

  it('ne rend jamais un délai négatif', () => {
    // Impossible par construction — les évaluations naissent au lancement —
    // mais une donnée reprise de travers ne doit pas faire baisser une
    // moyenne.
    expect(delaiDeSoumission('2028-01-10', '2028-01-05')).toBe(0);
  });

  it('est en centièmes de jour entiers, jamais en flottant', () => {
    // 10 et 11 jours : 10,5 jours, soit 1 050 centièmes. Un `AVG` SQL aurait
    // rendu un `double precision`.
    expect(delaiMoyenCentiemes([10, 11])).toBe(1_050);
    expect(delaiMoyenCentiemes([1, 1, 2])).toBe(133);
  });

  it('rend `null` sans aucune soumission, et non zéro', () => {
    // Zéro ferait du manager qui n'a rien rendu le plus rapide du tableau.
    expect(delaiMoyenCentiemes([])).toBeNull();
  });
});

describe('HRP-092 — CA-1, les jours restants', () => {
  it('sont signés et comptés au serveur', () => {
    expect(joursRestants('LANCEE', '2028-02-29', '2028-02-20')).toBe(9);
    expect(joursRestants('LANCEE', '2028-02-29', '2028-03-05')).toBe(-5);
    expect(joursRestants('LANCEE', '2028-02-29', '2028-02-29')).toBe(0);
  });

  it('n’existent pas hors campagne lancée', () => {
    // Un décompte devant une campagne close décrirait une attente qui n'a
    // plus lieu d'être (`CA-6`).
    expect(joursRestants('CLOTUREE', '2028-02-29', '2028-02-20')).toBeNull();
    expect(joursRestants('BROUILLON', '2028-02-29', '2028-02-20')).toBeNull();
  });
});

describe('HRP-092 — CA-2, le détail par manager', () => {
  const lignes: LigneSuivi[] = [
    ligne({ statut: 'FINALISEE', soumiseLe: '2028-01-20' }),
    ligne({ statut: 'SOUMISE', soumiseLe: '2028-01-30' }),
    ligne({ statut: 'BROUILLON' }),
    ligne({
      statut: 'A_FAIRE',
      evaluateurId: 'mgr-2',
      evaluateurNom: 'Bruno Petit',
      departementId: 'dep-2',
      departement: 'Commerce',
    }),
  ];

  it('compte attribuées, rendues, en retard et délai moyen', () => {
    const groupes = suiviParEvaluateur(lignes, CAMPAGNE.lanceeLe, CAMPAGNE.clotureLe, '2028-03-05');
    const alice = groupes.find((groupe) => groupe.id === 'mgr-1');

    expect(alice).toMatchObject({
      nom: 'Alice Martin',
      attribuees: 3,
      rendues: 2,
      // Seul le brouillon reste à rendre, et l'échéance est dépassée.
      enRetard: 1,
      // 10 et 20 jours.
      delaiMoyenCentiemes: 1_500,
    });
    expect(alice?.progression).toMatchObject({ finalisees: 1, total: 3 });
  });

  it('ne compte aucun retard avant l’échéance', () => {
    // L'échéance est **atteinte, pas dépassée** (`HRP-081`).
    const groupes = suiviParEvaluateur(lignes, CAMPAGNE.lanceeLe, CAMPAGNE.clotureLe, '2028-02-29');
    expect(groupes.every((groupe) => groupe.enRetard === 0)).toBe(true);
  });

  it('met la ligne sans évaluateur en tête', () => {
    const groupes = suiviParEvaluateur(
      [...lignes, ligne({ evaluateurId: null, evaluateurNom: null })],
      CAMPAGNE.lanceeLe,
      CAMPAGNE.clotureLe,
      '2028-03-05',
    );
    // À l'inverse du département sans nom, qui va en queue (`HRP-078`) : un
    // travail que personne ne fera se lit avant le reste (`HRP-088`).
    expect(groupes[0]?.id).toBeNull();
  });

  it('trie ensuite par retard, puis par nom', () => {
    const groupes = suiviParEvaluateur(
      [
        ligne({ evaluateurId: 'mgr-a', evaluateurNom: 'Ana' }),
        ligne({ evaluateurId: 'mgr-b', evaluateurNom: 'Bob' }),
        ligne({ evaluateurId: 'mgr-b', evaluateurNom: 'Bob' }),
      ],
      CAMPAGNE.lanceeLe,
      CAMPAGNE.clotureLe,
      '2028-03-05',
    );
    expect(groupes.map((groupe) => groupe.nom)).toEqual(['Bob', 'Ana']);
  });

  it('groupe les départements sur les mêmes lignes et le même comptage', () => {
    const departements = suiviParDepartement(
      lignes,
      CAMPAGNE.lanceeLe,
      CAMPAGNE.clotureLe,
      '2028-03-05',
    );
    expect(departements.map((groupe) => groupe.nom).sort()).toEqual(['Commerce', 'Ingénierie']);
    expect(departements.reduce((total, groupe) => total + groupe.attribuees, 0)).toBe(
      lignes.length,
    );
  });
});

describe('HRP-092 — CA-1, CA-6 : la synthèse', () => {
  const lignes: LigneSuivi[] = [
    ligne({ statut: 'FINALISEE', soumiseLe: '2028-01-20' }),
    ligne({ statut: 'NON_REALISEE' }),
    ligne({ statut: 'ANNULEE' }),
  ];

  it('rend un compte pour chaque statut, même à zéro', () => {
    // `CA-6` demande à voir les non réalisées : une table partielle les
    // aurait fait disparaître sur une campagne qui n'en a pas.
    const synthese = synthetiser(lignes, CAMPAGNE, '2028-03-05');
    expect(Object.keys(synthese.parStatut).sort()).toEqual([...STATUTS_EVALUATION].sort());
    expect(synthese.parStatut.NON_REALISEE).toBe(1);
    expect(synthese.parStatut.SOUMISE).toBe(0);
  });

  it('compte les finalisées sur les attendues, annulées déduites', () => {
    const synthese = synthetiser(lignes, CAMPAGNE, '2028-03-05');
    // Deux attendues (l'annulée sort du total, `HRP-088`), une finalisée.
    expect(synthese.progression).toMatchObject({
      finalisees: 1,
      nonRealisees: 1,
      annulees: 1,
      total: 2,
      pourcentageCentiemes: 5_000,
    });
    expect(pourcentDe(synthese.progression.pourcentageCentiemes)).toBe(50);
  });

  it('fige les chiffres d’une campagne close sans décompte de jours', () => {
    const synthese = synthetiser(lignes, { ...CAMPAGNE, statut: 'CLOTUREE' }, '2028-03-05');
    expect(synthese.joursRestants).toBeNull();
    expect(synthese.parStatut.NON_REALISEE).toBe(1);
  });

  it('totalise les mêmes rendues que le détail', () => {
    // Les deux chiffres de l'écran viennent du même comptage : les séparer
    // aurait créé la seconde vérité, celle qu'on lit au moment de décider.
    const detaillees = suiviParEvaluateur(
      lignes,
      CAMPAGNE.lanceeLe,
      CAMPAGNE.clotureLe,
      '2028-03-05',
    ).reduce((total, groupe) => total + groupe.rendues, 0);
    expect(synthetiser(lignes, CAMPAGNE, '2028-03-05').rendues).toBe(detaillees);
  });
});

describe('HRP-092 — CA-3, CA-4 : la relance', () => {
  it('n’accepte qu’un évaluateur, et refuse tout autre sélecteur', () => {
    const id = '01999999-9999-7999-8999-999999999999';
    expect(relancerCampagneSchema.parse({ evaluateurId: id })).toEqual({ evaluateurId: id });
    expect(relancerCampagneSchema.safeParse({ evaluateurId: id, tous: true }).success).toBe(false);
  });

  it('compte ce qui reste à rendre avec la liste de HRP-081', () => {
    const statuts: StatutEvaluation[] = ['A_FAIRE', 'BROUILLON', 'SOUMISE', 'FINALISEE'];
    expect(aRendreParmi(statuts)).toBe(2);
    expect(aRendreParmi(['SOUMISE', 'NON_REALISEE', 'ANNULEE'])).toBe(0);
  });

  it('nomme ses trois refus distinctement', () => {
    // « déjà relancé » se corrige en attendant demain, « sans objet » en
    // regardant la colonne d'à côté, « campagne fermée » pas du tout.
    expect(new Set(Object.values(REFUS_RELANCE)).size).toBe(4);
  });
});
