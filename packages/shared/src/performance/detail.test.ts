import { describe, expect, it } from 'vitest';
import { STATUTS_EVALUATION, type StatutEvaluation } from './campagne.schema';
import {
  ACTIONS_EVALUATION,
  COMMENTAIRE_COURT_MAX,
  EFFECTIF_MIN_SIGNAL,
  GESTE_PAS_EN_ARRIERE_PAR_STATUT,
  actionsPourStatut,
  composerDistribution,
  gestePasEnArriere,
  type LigneNotation,
} from './detail';
import { REOUVERTURES } from './reouverture';

/**
 * Détail d'une évaluation, vue RH (HRP-089, `PERF-REV-002`).
 *
 * Trois choses s'y éprouvent sans base : le **nom** du pas en arrière, les
 * **actions** offertes aux RH, et la **distribution** qui situe une copie
 * parmi celles de son évaluateur.
 */

const ECHELLE = { minimum: 1, maximum: 5 };

function ligne(id: string, score: number | null, commentaires = 200): LigneNotation {
  return { evaluationId: id, scoreCentiemes: score, longueurCommentaires: commentaires };
}

describe('le pas en arrière, nommé par son départ — CA-3, CA-4', () => {
  it('appelle « renvoi » ce qui part d’une copie rendue, et « réouverture » ce qui défait un acte', () => {
    // Le même pas en arrière, deux noms : renvoyer rend sa copie au manager,
    // rouvrir défait la seule exception au verrou de `RG-EVA-06`.
    expect(gestePasEnArriere('SOUMISE')).toBe('RENVOYER');
    expect(gestePasEnArriere('FINALISEE')).toBe('ROUVRIR');
    expect(gestePasEnArriere('NON_REALISEE')).toBe('ROUVRIR');
  });

  it('ne nomme rien là où il n’y a rien à défaire', () => {
    expect(gestePasEnArriere('A_FAIRE')).toBeNull();
    expect(gestePasEnArriere('BROUILLON')).toBeNull();
    // `HRP-088` — un départ est un fait, pas une décision qu'on défait.
    expect(gestePasEnArriere('ANNULEE')).toBeNull();
  });

  it('s’accorde avec la table de HRP-087, statut par statut', () => {
    // Les deux tables sont **déclarées** séparément — ajouter un statut
    // demande les deux décisions — mais elles ne peuvent pas diverger :
    // nommer un geste là où rien ne se défait serait offrir un bouton qui
    // refuserait.
    for (const statut of STATUTS_EVALUATION) {
      expect(GESTE_PAS_EN_ARRIERE_PAR_STATUT[statut] === null).toBe(REOUVERTURES[statut] === null);
    }
  });

  it('couvre tous les statuts', () => {
    const couverts = Object.keys(GESTE_PAS_EN_ARRIERE_PAR_STATUT) as StatutEvaluation[];
    expect(couverts.sort()).toEqual([...STATUTS_EVALUATION].sort());
  });
});

describe('les actions des RH — CA-3, CA-4', () => {
  it('offre les deux gestes sur une copie rendue', () => {
    expect(actionsPourStatut('SOUMISE')).toEqual({
      actions: ['FINALISER', 'RENVOYER'],
      motif: null,
    });
  });

  it('n’offre que la réouverture sur une évaluation finalisée — CA-4', () => {
    expect(actionsPourStatut('FINALISEE')).toEqual({ actions: ['ROUVRIR'], motif: null });
  });

  it('dit pourquoi il n’y a rien à faire, plutôt que de ne rien dire', () => {
    // Un écran sans bouton et sans un mot se lit comme une panne, et les
    // deux motifs n'appellent pas la même suite : l'un s'attend, l'autre non.
    expect(actionsPourStatut('A_FAIRE')).toEqual({ actions: [], motif: 'NON_SOUMISE' });
    expect(actionsPourStatut('BROUILLON')).toEqual({ actions: [], motif: 'NON_SOUMISE' });
    expect(actionsPourStatut('ANNULEE')).toEqual({ actions: [], motif: 'ANNULEE' });
  });

  it('ne rend jamais un motif à côté d’une action', () => {
    for (const statut of STATUTS_EVALUATION) {
      const etat = actionsPourStatut(statut);
      expect(etat.actions.length > 0).toBe(etat.motif === null);
      for (const action of etat.actions) expect(ACTIONS_EVALUATION).toContain(action);
    }
  });
});

describe('la distribution — CA-2', () => {
  it('couvre toute l’échelle, barres vides comprises', () => {
    // Sauter les barres vides montrerait une notation resserrée comme une
    // notation étalée : c'est précisément ce que l'écran cherche à voir.
    const distribution = composerDistribution([ligne('e-1', 420)], ECHELLE, 'e-1');

    expect(distribution.tranches.map((t) => t.point)).toEqual([1, 2, 3, 4, 5]);
    expect(distribution.tranches.map((t) => t.effectif)).toEqual([0, 0, 0, 1, 0]);
  });

  it('range le maximum de l’échelle dans la dernière tranche', () => {
    // 5,00 sur 5 ouvrirait sinon une sixième barre.
    const distribution = composerDistribution([ligne('e-1', 500)], ECHELLE, 'e-1');
    expect(distribution.tranches[4]).toEqual({ point: 5, effectif: 1 });
  });

  it('situe l’évaluation regardée dans sa tranche', () => {
    const distribution = composerDistribution(
      [ligne('e-1', 420), ligne('e-2', 310), ligne('e-3', 455)],
      ECHELLE,
      'e-2',
    );
    expect(distribution.trancheCourante).toBe(3);
  });

  it('écarte les copies sans score de l’effectif', () => {
    // Une copie non notée n'a rien à situer — mais elle ne vaut pas zéro.
    const distribution = composerDistribution(
      [ligne('e-1', 420), ligne('e-2', null)],
      ECHELLE,
      'e-1',
    );
    expect(distribution.effectif).toBe(1);
    expect(distribution.minCentiemes).toBe(420);
    expect(distribution.maxCentiemes).toBe(420);
  });

  it('arrondit la médiane d’un effectif pair moitié vers le haut — HRP-083', () => {
    // 4,00 et 4,05 : la moyenne exacte est 4,025, et c'est 4,03 que recompte
    // la personne qui vérifie, jamais 4,02.
    const distribution = composerDistribution(
      [ligne('e-1', 400), ligne('e-2', 405)],
      ECHELLE,
      'e-1',
    );
    expect(distribution.medianeCentiemes).toBe(403);
  });

  it('prend la valeur centrale d’un effectif impair', () => {
    const distribution = composerDistribution(
      [ligne('e-1', 500), ligne('e-2', 200), ligne('e-3', 410)],
      ECHELLE,
      'e-1',
    );
    expect(distribution.medianeCentiemes).toBe(410);
  });
});

describe('les signaux — CA-2', () => {
  it('se tait en deçà de trois copies', () => {
    // Sur deux, « il note tout le monde pareil » est une coïncidence.
    const distribution = composerDistribution(
      [ligne('e-1', 500, 0), ligne('e-2', 500, 0)],
      ECHELLE,
      'e-1',
    );
    expect(distribution.effectif).toBeLessThan(EFFECTIF_MIN_SIGNAL);
    expect(distribution.signaux).toEqual([]);
  });

  it('remarque un évaluateur qui met la même note à tout le monde', () => {
    const distribution = composerDistribution(
      [ligne('e-1', 500), ligne('e-2', 500), ligne('e-3', 500)],
      ECHELLE,
      'e-1',
    );
    expect(distribution.signaux).toContain('ETENDUE_NULLE');
  });

  it('ne dit rien d’une notation étalée et commentée', () => {
    const distribution = composerDistribution(
      [ligne('e-1', 500), ligne('e-2', 320), ligne('e-3', 410)],
      ECHELLE,
      'e-1',
    );
    expect(distribution.signaux).toEqual([]);
  });

  it('remarque l’absence totale de commentaires', () => {
    const distribution = composerDistribution(
      [ligne('e-1', 500, 0), ligne('e-2', 320, 0), ligne('e-3', 410, 0)],
      ECHELLE,
      'e-1',
    );
    expect(distribution.signaux).toContain('COMMENTAIRES_ABSENTS');
    // **Exclusif** : « rien du tout » et « trop court » sont le même fait lu
    // deux fois, et appellent la même conversation.
    expect(distribution.signaux).not.toContain('COMMENTAIRES_COURTS');
  });

  it('remarque des commentaires trop courts pour expliquer une note', () => {
    const distribution = composerDistribution(
      [ligne('e-1', 500, 12), ligne('e-2', 320, 0), ligne('e-3', 410, 30)],
      ECHELLE,
      'e-1',
    );
    expect(distribution.signaux).toContain('COMMENTAIRES_COURTS');
  });

  it('ne se fie pas à une seule copie longuement commentée', () => {
    // La médiane et non la moyenne : un commentaire de mille caractères ne
    // doit pas effacer deux lignes vides.
    const distribution = composerDistribution(
      [ligne('e-1', 500, 1_000), ligne('e-2', 320, 0), ligne('e-3', 410, 10)],
      ECHELLE,
      'e-1',
    );
    expect(COMMENTAIRE_COURT_MAX).toBe(80);
    expect(distribution.signaux).toContain('COMMENTAIRES_COURTS');
  });

  it('ne bloque jamais rien : un signal est une lecture, pas un refus', () => {
    // `HRP-079` — faire bloquer tous les signaux aurait vidé le blocage de
    // son sens ; ici aucun ne touche aux actions.
    const resserree = composerDistribution(
      [ligne('e-1', 500, 0), ligne('e-2', 500, 0), ligne('e-3', 500, 0)],
      ECHELLE,
      'e-1',
    );
    expect(resserree.signaux.length).toBeGreaterThan(0);
    expect(actionsPourStatut('SOUMISE').actions).toContain('FINALISER');
  });
});
