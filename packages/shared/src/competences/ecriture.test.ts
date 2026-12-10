import { describe, expect, it } from 'vitest';
import type { RelationAuDossier } from '../employes/document.schema';
import { peutConfirmer, peutEcrire, sourcePour, type LigneExistante } from './ecriture';
import { SOURCES_COMPETENCE } from './referentiel';

const RELATIONS: RelationAuDossier[] = ['tous', 'equipe', 'propre', 'aucune'];

const ligne = (confirmeeParUnManager: boolean): LigneExistante => ({
  source: 'EMPLOYE',
  confirmeeParUnManager,
});

describe('HRP-105 CA-2 — la source se déduit de la relation', () => {
  it('ne reçoit jamais la source du client', () => {
    expect(sourcePour('tous')).toBe('RH');
    expect(sourcePour('equipe')).toBe('MANAGER');
    expect(sourcePour('propre')).toBe('EMPLOYE');
    expect(sourcePour('aucune')).toBeNull();
  });

  it('couvre toutes les relations, et ne rend que des sources déclarées', () => {
    // Une relation ajoutée demain sans source rendrait `undefined`, qui
    // s'écrirait en base comme une colonne vide plutôt que d'échouer.
    for (const relation of RELATIONS) {
      const source = sourcePour(relation);
      if (source !== null) expect(SOURCES_COMPETENCE).toContain(source);
    }
  });

  it('fait primer RH sur manager : les droits ne se restreignent pas selon la personne', () => {
    // Même arbitrage que `HRP-045` : un responsable RH qui est aussi manager
    // écrit en RH.
    expect(sourcePour('tous')).not.toBe('MANAGER');
  });
});

describe('HRP-105 CA-7 — l’employé ne retouche pas un niveau validé', () => {
  it('lui refuse une ligne confirmée par son manager, en le disant', () => {
    expect(peutEcrire('propre', ligne(true))).toEqual({
      autorise: false,
      motif: 'CONFIRMEE_PAR_MANAGER',
    });
  });

  it('lui laisse sa propre déclaration non confirmée', () => {
    expect(peutEcrire('propre', ligne(false))).toEqual({ autorise: true, motif: null });
    expect(peutEcrire('propre', null)).toEqual({ autorise: true, motif: null });
  });

  it('se fonde sur la confirmation et non sur la source', () => {
    // Le cas qui justifie la règle : la ligne garde la source `EMPLOYE` après
    // confirmation — `CA-3` veut que les deux faits restent lisibles — donc
    // tester la source aurait laissé l'employé réécrire ce que son manager
    // venait de valider.
    const declareeParLuiPuisConfirmee: LigneExistante = {
      source: 'EMPLOYE',
      confirmeeParUnManager: true,
    };
    expect(peutEcrire('propre', declareeParLuiPuisConfirmee).autorise).toBe(false);
  });

  it('laisse le manager et les RH défaire une confirmation', () => {
    // Le leur interdire aurait figé une erreur pour toujours.
    expect(peutEcrire('equipe', ligne(true)).autorise).toBe(true);
    expect(peutEcrire('tous', ligne(true)).autorise).toBe(true);
  });

  it('refuse un tiers, avec le motif du droit manquant', () => {
    expect(peutEcrire('aucune', null)).toEqual({ autorise: false, motif: 'DROIT_MANQUANT' });
    expect(peutEcrire('aucune', ligne(true)).autorise).toBe(false);
  });

  it('ne laisse jamais une autorisation porter un motif, ni l’inverse', () => {
    // Un refus muet se lit comme une panne ; une autorisation motivée ferait
    // afficher une mention de lecture seule au-dessus d'un champ ouvert.
    for (const relation of RELATIONS) {
      for (const existante of [null, ligne(true), ligne(false)]) {
        const verdict = peutEcrire(relation, existante);
        expect(verdict.autorise).toBe(verdict.motif === null);
      }
    }
  });
});

describe('HRP-105 CA-3 — confirmer n’est pas se confirmer', () => {
  it('refuse au titulaire de confirmer sa propre déclaration', () => {
    expect(peutConfirmer('propre')).toBe(false);
  });

  it('l’ouvre au manager direct et aux RH', () => {
    expect(peutConfirmer('equipe')).toBe(true);
    expect(peutConfirmer('tous')).toBe(true);
  });

  it('le refuse à un tiers', () => {
    expect(peutConfirmer('aucune')).toBe(false);
  });
});
