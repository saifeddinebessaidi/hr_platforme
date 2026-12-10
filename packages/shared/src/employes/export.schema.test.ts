import { describe, expect, it } from 'vitest';
import { colonnesExport, exportAnnuaireQuerySchema } from './export.schema';

/**
 * Colonnes de l'export (HRP-042, CA-3).
 *
 * La règle : **on n'exporte que ce que l'utilisateur peut déjà voir.** Elle
 * s'éprouve droit par droit, sans base.
 */

const cles = (droits: Parameters<typeof colonnesExport>[0]): string[] =>
  colonnesExport(droits).map((colonne) => colonne.cle);

const AUCUN = { fiche: false, coordonnees: false, salaire: false };

describe('sélection des colonnes', () => {
  it('se limite à la projection de l’annuaire sans aucun droit', () => {
    expect(cles(AUCUN)).toEqual(['nom', 'prenom', 'poste', 'emailPro', 'departement', 'site']);
  });

  it('n’expose aucune colonne de salaire sans la permission (CA-3)', () => {
    const colonnes = cles({ fiche: true, coordonnees: true, salaire: false });

    expect(colonnes).not.toContain('salaire');
    expect(colonnes).not.toContain('devise');
    expect(colonnes).not.toContain('salaireEffetAu');
  });

  it('n’expose aucune coordonnée personnelle sans la permission', () => {
    const colonnes = cles({ fiche: true, coordonnees: false, salaire: true });

    expect(colonnes).not.toContain('adresse');
    expect(colonnes).not.toContain('telephonePersonnel');
  });

  it('ajoute chaque bloc derrière son droit', () => {
    const colonnes = cles({ fiche: true, coordonnees: true, salaire: true });

    expect(colonnes).toContain('matricule');
    expect(colonnes).toContain('adresse');
    expect(colonnes).toContain('salaire');
  });

  it('garde un ordre stable, du plus large au plus confidentiel', () => {
    // Un fichier dont les colonnes changeraient de place d'un export à
    // l'autre casserait toute reprise automatique en aval.
    const colonnes = cles({ fiche: true, coordonnees: true, salaire: true });

    expect(colonnes.indexOf('nom')).toBeLessThan(colonnes.indexOf('matricule'));
    expect(colonnes.indexOf('matricule')).toBeLessThan(colonnes.indexOf('adresse'));
    expect(colonnes.indexOf('adresse')).toBeLessThan(colonnes.indexOf('salaire'));
  });
});

describe('filtres de l’export', () => {
  it('ignore la pagination de l’écran (CA-2)', () => {
    // L'écran envoie son URL telle quelle : le fichier contient les lignes
    // affichées, mais **toutes**, pas la page en cours.
    const filtres = exportAnnuaireQuerySchema.parse({ page: 4, pageSize: 10, recherche: 'ben' });

    expect(filtres).not.toHaveProperty('page');
    expect(filtres).not.toHaveProperty('pageSize');
    expect(filtres.recherche).toBe('ben');
  });

  it('conserve le tri, qui décide de l’ordre du fichier', () => {
    expect(exportAnnuaireQuerySchema.parse({ tri: 'poste', sens: 'desc' })).toMatchObject({
      tri: 'poste',
      sens: 'desc',
    });
  });
});
