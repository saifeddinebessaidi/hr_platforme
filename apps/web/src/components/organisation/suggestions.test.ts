import { cleLibelle } from '@hrp/shared';
import { describe, expect, it } from 'vitest';
import { DEPARTEMENTS_PROPOSES, MODELE, equipesProposees, rolesProposes } from './suggestions';

describe('organisation type proposée', () => {
  it('compte neuf départements et la direction, chacun avec ses équipes et leurs rôles', () => {
    expect(DEPARTEMENTS_PROPOSES).toHaveLength(10);
    const equipes = Object.values(MODELE).flatMap((departement) => Object.values(departement));
    expect(equipes).toHaveLength(33);
    expect(equipes.every((roles) => roles.length > 0)).toBe(true);
  });

  it('ne propose que les équipes du département, puis les rôles de l’équipe', () => {
    expect(equipesProposees('Produit')).toEqual([
      'Gestion de produit',
      'Design UI/UX',
      'Recherche produit',
    ]);
    expect(rolesProposes('Produit', 'Design UI/UX')).toEqual([
      'Designer UI',
      'Designer UX',
      'Product Designer',
    ]);
  });

  it('ne propose aucun doublon que le serveur refuserait sous un même parent', () => {
    const sansDoublon = (noms: readonly string[]): boolean =>
      new Set(noms.map(cleLibelle)).size === noms.length;
    expect(sansDoublon(DEPARTEMENTS_PROPOSES)).toBe(true);
    for (const departement of Object.values(MODELE)) {
      expect(sansDoublon(Object.keys(departement))).toBe(true);
      for (const roles of Object.values(departement)) expect(sansDoublon(roles)).toBe(true);
    }
  });
});
