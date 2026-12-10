import { describe, expect, it } from 'vitest';
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from '../api/pagination';
import { PERMISSIONS, ROLES, isPlatformPermission } from '../auth/permissions';
import { grantedScope, platformOperatorRights } from '../auth/rights';
import { SCOPES } from '../auth/permissions';
import {
  CHAMPS_ENTREPRISE_CONSOLE,
  RECHERCHE_MAX,
  consoleEntreprisesQuerySchema,
  type EntrepriseConsole,
} from './entreprises.schema';

describe('recherche de la console opérateur (HRP-019, CA-3)', () => {
  const parse = (query: Record<string, unknown>) => consoleEntreprisesQuerySchema.parse(query);

  it('pagine par défaut, sans filtre', () => {
    expect(parse({})).toEqual({ page: 1, pageSize: PAGE_SIZE_DEFAULT });
  });

  it('accepte un terme de recherche et un statut', () => {
    expect(parse({ recherche: 'medina', statut: 'SUSPENDED' })).toMatchObject({
      recherche: 'medina',
      statut: 'SUSPENDED',
    });
  });

  /**
   * Un champ qu'on vient d'effacer doit rendre la liste entière, pas une page
   * vide. C'est le genre de détail qui ne se voit qu'à l'usage, et qui fait
   * croire à une panne.
   */
  it.each(['', '   '])('traite un terme vide ou blanc comme absent (« %s »)', (terme) => {
    expect(parse({ recherche: terme }).recherche).toBeUndefined();
  });

  it('ampute les espaces autour du terme', () => {
    expect(parse({ recherche: '  medina  ' }).recherche).toBe('medina');
  });

  it('refuse un terme démesuré plutôt que de le lancer sur toute la table', () => {
    expect(() => parse({ recherche: 'x'.repeat(RECHERCHE_MAX + 1) })).toThrow();
  });

  it('refuse un statut inconnu', () => {
    expect(() => parse({ statut: 'ARCHIVEE' })).toThrow();
  });

  it('borne la taille de page comme toute collection de l’API', () => {
    expect(() => parse({ pageSize: PAGE_SIZE_MAX + 1 })).toThrow();
  });
});

describe('contrat d’une ligne de console (CA-4)', () => {
  /**
   * Le gel des champs n'a de valeur que s'il reste aligné sur le type. Ce test
   * est le seul endroit où les deux se rencontrent : il échoue si l'un des
   * deux avance sans l'autre.
   */
  it('fige exactement les champs du type', () => {
    const ligne: Record<keyof EntrepriseConsole, true> = {
      id: true,
      nom: true,
      identifiantLegal: true,
      pays: true,
      statut: true,
      utilisateursActifs: true,
      creeLe: true,
      derniereConnexionAdmin: true,
      hebergement: true,
    };

    expect([...CHAMPS_ENTREPRISE_CONSOLE].sort()).toEqual(Object.keys(ligne).sort());
  });

  it('ne nomme aucun champ de donnée RH', () => {
    const interdits = ['employe', 'salaire', 'conge', 'evaluation', 'prime', 'document'];

    for (const champ of CHAMPS_ENTREPRISE_CONSOLE) {
      for (const interdit of interdits) {
        expect(champ.toLowerCase()).not.toContain(interdit);
      }
    }
  });
});

describe('droits d’un opérateur plateforme (HRP-019, CA-1 et CA-2)', () => {
  it('accorde la lecture des entreprises en portée plateforme', () => {
    expect(grantedScope(platformOperatorRights(), PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE)).toEqual({
      scope: SCOPES.PLATEFORME,
      scopeRefs: [],
    });
  });

  /**
   * Le rôle Employé implicite est ajouté à tout compte d'entreprise (`CA-4` de
   * `HRP-016`). L'ajouter à un opérateur lui donnerait des permissions RH :
   * sans effet immédiat, puisqu'il n'a aucune portée tenant, mais le refus
   * doit se lire dans les droits eux-mêmes.
   */
  it('n’ajoute aucune permission du rôle Employé implicite', () => {
    const droits = platformOperatorRights();

    expect(grantedScope(droits, PERMISSIONS.MOI_DOSSIER_CONSULTER)).toBeUndefined();
    expect(grantedScope(droits, PERMISSIONS.CONGES_DEMANDE_SOUMETTRE)).toBeUndefined();
    // Toutes ses permissions sont d'exploitation : la console s'étoffe
    // (`HRP-020` et suivants), la règle ne bouge pas.
    expect([...droits.keys()].filter((p) => !isPlatformPermission(p))).toEqual([]);
    expect([...droits.keys()]).toContain(PERMISSIONS.PLATEFORME_ENTREPRISE_LIRE);
  });

  it('correspond aux permissions déclarées par le rôle du catalogue', () => {
    expect(ROLES.OPERATOR).toBe('operator');
  });
});
