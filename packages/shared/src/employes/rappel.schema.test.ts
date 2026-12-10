import { describe, expect, it } from 'vitest';
import { CATEGORIES_DOCUMENT } from './document.schema';
import {
  HORIZON_RAPPELS,
  POLITIQUES_RAPPEL,
  echeancesAtteintes,
  joursAvantExpiration,
} from './rappel.schema';

/**
 * Calendrier des rappels (HRP-046, CA-1 et CA-3).
 *
 * Une règle de rappel doit s'éprouver sur un calendrier, sans base ni tâche de
 * fond — et surtout sur les jours où elle ne doit **rien** envoyer.
 */

describe('jours avant expiration (CA-3)', () => {
  it('compte les jours restants', () => {
    expect(joursAvantExpiration('2026-04-30', '2026-03-31')).toBe(30);
  });

  it('rend un nombre négatif une fois l’échéance passée', () => {
    // Une seule valeur signée ne peut pas se contredire, et « −12 » dit à la
    // fois que c'est passé et de combien.
    expect(joursAvantExpiration('2026-03-19', '2026-03-31')).toBe(-12);
  });

  it('rend zéro le jour même', () => {
    expect(joursAvantExpiration('2026-03-31', '2026-03-31')).toBe(0);
  });
});

describe('échéances atteintes (CA-1)', () => {
  const echeances = [60, 30, 7];

  it('n’en retient aucune trop tôt', () => {
    expect(echeancesAtteintes('2026-12-31', '2026-01-01', echeances)).toEqual([]);
  });

  it('retient l’échéance le jour exact', () => {
    expect(echeancesAtteintes('2026-04-30', '2026-03-31', echeances)).toEqual([60, 30]);
  });

  it('rattrape une échéance manquée', () => {
    // Trois jours d'arrêt feraient manquer l'échéance à trente jours si elle
    // n'était reconnue que le jour exact — c'est le rappel qu'on ne peut pas
    // se permettre de perdre.
    expect(echeancesAtteintes('2026-04-30', '2026-04-05', echeances)).toContain(30);
  });

  it('retient toutes les échéances franchies, de la plus large à la plus proche', () => {
    expect(echeancesAtteintes('2026-04-05', '2026-04-01', echeances)).toEqual([60, 30, 7]);
  });

  it('n’en retient plus aucune une fois le terme passé', () => {
    // Le document est alors signalé comme expiré ; répéter « il expire dans
    // trente jours » serait faux.
    expect(echeancesAtteintes('2026-03-01', '2026-03-31', echeances)).toEqual([]);
  });

  it('ne retient rien d’une catégorie sans échéance', () => {
    expect(echeancesAtteintes('2026-04-05', '2026-04-01', [])).toEqual([]);
  });
});

describe('politiques par catégorie', () => {
  it('décide pour chaque catégorie, sans en oublier', () => {
    for (const categorie of CATEGORIES_DOCUMENT) {
      expect(POLITIQUES_RAPPEL[categorie].destinataires.length).toBeGreaterThan(0);
    }
  });

  it('prévient toujours les RH', () => {
    // Le récit du ticket est celui du responsable RH : aucune catégorie ne
    // doit expirer sans que quelqu'un côté RH l'ait su.
    for (const categorie of CATEGORIES_DOCUMENT) {
      expect(POLITIQUES_RAPPEL[categorie].destinataires).toContain('RH');
    }
  });

  it('ne prévient l’employé que de ce qu’il renouvelle lui-même', () => {
    expect(POLITIQUES_RAPPEL.CONTRAT.destinataires).toContain('EMPLOYE');
    expect(POLITIQUES_RAPPEL.ATTESTATION.destinataires).not.toContain('EMPLOYE');
  });

  it('couvre l’horizon de la plus large échéance', () => {
    // La sélection de la tâche s'appuie dessus : un horizon trop court
    // manquerait silencieusement les rappels les plus précoces.
    expect(HORIZON_RAPPELS).toBe(60);
  });
});
