import { describe, expect, it } from 'vitest';
import { associationRetenue, type AssociationComparable } from './fusion';
import { POIDS_SOURCE, SOURCES_COMPETENCE } from './referentiel';

const assoc = (
  niveau: number,
  source: AssociationComparable['source'],
  evalueeLe = '2028-01-01',
): AssociationComparable => ({ niveau, source, evalueeLe });

describe('HRP-105 CA-6 — départage de deux associations à la fusion', () => {
  it('fait primer la source sur le niveau', () => {
    // Le cas qui justifie l'ordre : un niveau 4 que l'employé s'est attribué
    // ne doit pas effacer un niveau 2 constaté par son manager.
    expect(associationRetenue(assoc(2, 'MANAGER'), assoc(4, 'EMPLOYE'))).toBe('CONSERVEE');
    expect(associationRetenue(assoc(4, 'EMPLOYE'), assoc(2, 'MANAGER'))).toBe('ABSORBEE');
  });

  it('prend le niveau le plus haut à source égale', () => {
    expect(associationRetenue(assoc(2, 'RH'), assoc(3, 'RH'))).toBe('ABSORBEE');
    expect(associationRetenue(assoc(3, 'RH'), assoc(2, 'RH'))).toBe('CONSERVEE');
  });

  it('prend la plus récente à source et niveau égaux', () => {
    expect(associationRetenue(assoc(3, 'RH', '2027-01-01'), assoc(3, 'RH', '2028-06-01'))).toBe(
      'ABSORBEE',
    );
    expect(associationRetenue(assoc(3, 'RH', '2028-06-01'), assoc(3, 'RH', '2027-01-01'))).toBe(
      'CONSERVEE',
    );
  });

  it('conserve, à égalité parfaite : une fusion n’est pas un tirage au sort', () => {
    expect(associationRetenue(assoc(3, 'RH'), assoc(3, 'RH'))).toBe('CONSERVEE');
  });

  it('est déterministe : rejouer la fusion donne le même résultat', () => {
    const a = assoc(3, 'MANAGER', '2028-02-02');
    const b = assoc(4, 'EMPLOYE', '2028-09-09');
    expect(associationRetenue(a, b)).toBe(associationRetenue(a, b));
  });

  it('n’est jamais contradictoire : inverser les rôles inverse la réponse', () => {
    // Sans cette propriété, fusionner A dans B et B dans A garderaient deux
    // niveaux différents, et le référentiel dépendrait du sens du geste.
    // Aucun ex æquo parfait dans ce jeu : à égalité de source, de niveau **et**
    // de date, la règle 4 fait gagner l'argument de gauche, et la propriété
    // ne tiendrait pas — c'est voulu, et c'est le cas que le test d'au-dessus
    // couvre.
    const cas: AssociationComparable[] = [
      assoc(1, 'EMPLOYE', '2027-01-01'),
      assoc(4, 'EMPLOYE', '2028-01-01'),
      assoc(2, 'RH', '2027-06-01'),
      assoc(3, 'MANAGER', '2026-01-01'),
    ];

    for (const x of cas) {
      for (const y of cas) {
        if (x === y) continue;

        // La même association doit gagner, quel que soit le sens de l'appel.
        const gagnantDirect = associationRetenue(x, y) === 'CONSERVEE' ? x : y;
        const gagnantInverse = associationRetenue(y, x) === 'CONSERVEE' ? y : x;

        expect(gagnantDirect).toBe(gagnantInverse);
      }
    }
  });
});

describe('HRP-105 — le poids des sources est total', () => {
  it('donne un poids à chaque source déclarée', () => {
    // Une source ajoutée demain sans poids rendrait `undefined`, et la
    // soustraction `NaN` : le départage tomberait silencieusement sur la date.
    for (const source of SOURCES_COMPETENCE) {
      expect(typeof POIDS_SOURCE[source]).toBe('number');
    }
    expect(Object.keys(POIDS_SOURCE).sort()).toEqual([...SOURCES_COMPETENCE].sort());
  });

  it('classe le manager au-dessus des RH, et les RH au-dessus de l’employé', () => {
    expect(POIDS_SOURCE.MANAGER).toBeGreaterThan(POIDS_SOURCE.RH);
    expect(POIDS_SOURCE.RH).toBeGreaterThan(POIDS_SOURCE.EMPLOYE);
  });
});
