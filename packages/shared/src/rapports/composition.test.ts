import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLES, findSystemRole, type Permission } from '../auth/permissions';
import { CODES_INDICATEUR, INDICATEURS, type CodeIndicateur } from './indicateurs';
import {
  CODES_RECOMPOSABLES,
  COLONNES_COMPOSITION,
  COMPOSITIONS,
  TYPES_COMPOSITION,
  colonnesComposition,
  nomFichierExport,
  valeurRecomposable,
} from './composition';

/**
 * La composition d'un indicateur (`HRP-097`).
 *
 * Ce qui s'éprouve ici sans base : le registre est total, les colonnes
 * suivent les droits, une colonne fermée est **absente** et non vide, et la
 * liste des indicateurs dont la valeur se recompte est dérivée de l'unité
 * plutôt qu'écrite à la main.
 */

const TOUT = () => true;
const RIEN = () => false;

describe('le registre des compositions — CA-2', () => {
  it('déclare une composition pour chaque indicateur', () => {
    for (const code of CODES_INDICATEUR) {
      const composition = COMPOSITIONS[code];
      expect(TYPES_COMPOSITION).toContain(composition.type);
      expect(composition.libelleLigne.length).toBeGreaterThan(20);
    }
  });

  it('donne des colonnes à chaque nature d’enregistrement', () => {
    for (const type of TYPES_COMPOSITION) {
      const colonnes = COLONNES_COMPOSITION[type];
      expect(colonnes.length).toBeGreaterThan(0);
      // Le matricule ouvre toutes les natures : c'est la clé par laquelle on
      // recoupe une ligne avec le dossier dont elle vient.
      expect(colonnes[0]?.cle).toBe('matricule');
    }
  });

  /*
   * Le piège de `HRP-062`, repris de `HRP-095` : une permission que tout le
   * monde détient en portée `propre` répond « oui » à n'importe qui, et une
   * colonne qui s'en réclamerait ne serait fermée que sur le papier.
   */
  it('ne ferme aucune colonne derrière une permission que tout le monde détient', () => {
    const employe = findSystemRole(ROLES.EMPLOYEE);
    const universelles = new Set<Permission>(employe?.permissions ?? []);

    for (const type of TYPES_COMPOSITION) {
      for (const colonne of COLONNES_COMPOSITION[type]) {
        if (colonne.permission) {
          expect(universelles.has(colonne.permission)).toBe(false);
        }
      }
    }
  });

  it('déclare le format des colonnes de date plutôt que de le deviner', () => {
    const dates = COLONNES_COMPOSITION.EMPLOYE.filter((c) => c.format === 'DATE').map((c) => c.cle);

    expect(dates).toEqual(['dateEntree', 'dateDepart']);
    expect(COLONNES_COMPOSITION.EMPLOYE.find((c) => c.cle === 'matricule')?.format).toBeUndefined();
  });

  it('compose le turnover de ses départs, et non de ses effectifs', () => {
    expect(COMPOSITIONS.turnover.type).toBe('EMPLOYE');
    expect(COMPOSITIONS.turnover.libelleLigne).toContain('partie');
  });

  it('nomme le fichier d’après l’indicateur', () => {
    expect(nomFichierExport('completion_evaluations')).toBe('rapport-completion-evaluations.csv');
  });
});

describe('les colonnes selon les droits — CA-2', () => {
  it('rend le type de congé à qui valide, et le retire aux autres', () => {
    const avec = colonnesComposition('absence_jours', TOUT).map((c) => c.cle);
    const sans = colonnesComposition('absence_jours', RIEN).map((c) => c.cle);

    expect(avec).toContain('type');
    expect(sans).not.toContain('type');
    // `RG-CON-05` — le reste de la ligne demeure : on ferme le motif, pas
    // l'absence.
    expect(sans).toContain('debut');
    expect(sans).toContain('demiJournees');
  });

  it('rend le score à la supervision seule', () => {
    const superviseur = colonnesComposition(
      'completion_evaluations',
      (p) => p === PERMISSIONS.PERFORMANCE_EVALUATION_SUPERVISER,
    ).map((c) => c.cle);

    expect(superviseur).toContain('score');
    expect(colonnesComposition('completion_evaluations', RIEN).map((c) => c.cle)).not.toContain(
      'score',
    );
  });

  it('garde l’ordre des colonnes d’un appel à l’autre', () => {
    const ouvert = colonnesComposition('absence_jours', TOUT).map((c) => c.cle);
    const ferme = colonnesComposition('absence_jours', RIEN).map((c) => c.cle);

    // Un fichier dont les colonnes changeraient de place casserait toute
    // reprise en aval (`HRP-042`) : fermer en retire, ne réordonne pas.
    expect(ouvert.filter((cle) => ferme.includes(cle))).toEqual(ferme);
  });
});

describe('ce que la composition doit à la valeur — CA-2', () => {
  it('dérive de l’unité, plutôt que d’une liste écrite à la main', () => {
    for (const code of CODES_INDICATEUR) {
      expect(valeurRecomposable(code)).toBe(CODES_RECOMPOSABLES.includes(code));
    }
  });

  it('recompte un effectif, et jamais un taux ni une moyenne', () => {
    const recomposables: CodeIndicateur[] = [
      'effectif',
      'entrees',
      'sorties',
      'repartition_departement',
      'distribution_scores',
      'absents_aujourdhui',
      'absences_a_venir',
      'documents_expirant',
      'evaluations_en_retard',
      'demandes_en_attente',
    ];

    expect([...CODES_RECOMPOSABLES].sort()).toEqual([...recomposables].sort());
    expect(valeurRecomposable('turnover')).toBe(false);
    expect(valeurRecomposable('absence_jours')).toBe(false);
    expect(valeurRecomposable('solde_moyen')).toBe(false);
    expect(valeurRecomposable('completion_evaluations')).toBe(false);
    // Et l'unité le dit : un taux vit en centièmes de pour cent.
    expect(INDICATEURS.turnover.unite).toBe('CENTIEMES_POURCENT');
  });
});
