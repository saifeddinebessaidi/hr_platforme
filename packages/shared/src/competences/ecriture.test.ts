import { describe, expect, it } from 'vitest';
import type { RelationAuDossier } from '../employes/document.schema';
import { peutConfirmer, peutEcrire, sourcePour } from './ecriture';
import { SOURCES_COMPETENCE } from './referentiel';

const RELATIONS: RelationAuDossier[] = ['tous', 'equipe', 'propre', 'aucune'];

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

describe('qui écrit une compétence', () => {
  it('l’ouvre au manager direct et aux RH', () => {
    expect(peutEcrire('equipe')).toEqual({ autorise: true, motif: null });
    expect(peutEcrire('tous')).toEqual({ autorise: true, motif: null });
  });

  it('la ferme au titulaire et aux tiers, en le disant', () => {
    expect(peutEcrire('propre')).toEqual({ autorise: false, motif: 'DROIT_MANQUANT' });
    expect(peutEcrire('aucune')).toEqual({ autorise: false, motif: 'DROIT_MANQUANT' });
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
