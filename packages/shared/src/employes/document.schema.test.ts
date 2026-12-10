import { describe, expect, it } from 'vitest';
import {
  CATEGORIES_DOCUMENT,
  PARTAGE_MANAGER_PAR_DEFAUT,
  SENSIBILITES_DOCUMENT,
  exigeUnHistorique,
  peutVoirLeDocument,
  type DocumentVisible,
  type RelationAuDossier,
} from './document.schema';

/**
 * La matrice relation × sensibilité × partage (HRP-045, CA-1 et CA-2).
 *
 * C'est elle qui décide de la confidentialité d'un contrat de travail. Elle
 * est pure, et s'éprouve donc cas par cas — y compris les cas qu'on espère ne
 * jamais voir.
 */

const document = (partiel: Partial<DocumentVisible> = {}): DocumentVisible => ({
  sensibilite: 'NORMAL',
  visibleParEmploye: true,
  partageAvecLeManager: false,
  ...partiel,
});

const voit = (relation: RelationAuDossier, partiel: Partial<DocumentVisible> = {}): boolean =>
  peutVoirLeDocument(document(partiel), relation);

describe('CA-1 — l’employé voit ce qui lui est destiné', () => {
  it('voit un document marqué visible', () => {
    expect(voit('propre')).toBe(true);
  });

  it('ne voit pas un document déposé pour les RH sur son dossier', () => {
    expect(voit('propre', { visibleParEmploye: false })).toBe(false);
  });

  it('voit un document sensible qui lui est destiné', () => {
    // Son propre contrat est sensible, et il lui appartient.
    expect(voit('propre', { sensibilite: 'SENSIBLE' })).toBe(true);
  });

  it('ne voit pas un confidentiel RH, même sur son dossier', () => {
    expect(voit('propre', { sensibilite: 'CONFIDENTIEL_RH', visibleParEmploye: false })).toBe(
      false,
    );
  });
});

describe('CA-2 — le manager ne voit que le partagé, jamais le confidentiel RH', () => {
  it('ne voit rien qui ne soit explicitement partagé', () => {
    expect(voit('equipe')).toBe(false);
  });

  it('voit un document partagé', () => {
    expect(voit('equipe', { partageAvecLeManager: true })).toBe(true);
  });

  it('ne voit **jamais** un confidentiel RH, même partagé', () => {
    // Le cœur du critère : la sensibilité l'emporte sur le partage, et aucune
    // case cochée ne l'ouvre.
    expect(voit('equipe', { sensibilite: 'CONFIDENTIEL_RH', partageAvecLeManager: true })).toBe(
      false,
    );
  });

  it('voit un document sensible partagé', () => {
    // `SENSIBLE` n'est pas `CONFIDENTIEL_RH` : il se partage, et sa
    // consultation se conserve.
    expect(voit('equipe', { sensibilite: 'SENSIBLE', partageAvecLeManager: true })).toBe(true);
  });

  it('ne dépend pas de ce que l’employé lui-même peut voir', () => {
    // Un document invisible de l'employé mais partagé avec la hiérarchie —
    // une évaluation en cours, par exemple — reste visible du manager.
    expect(voit('equipe', { visibleParEmploye: false, partageAvecLeManager: true })).toBe(true);
  });
});

describe('les RH voient tout, les autres rien', () => {
  it('ouvre tout à la relation « tous »', () => {
    for (const sensibilite of SENSIBILITES_DOCUMENT) {
      expect(voit('tous', { sensibilite, visibleParEmploye: false })).toBe(true);
    }
  });

  it('ferme tout à une relation absente (CA-5)', () => {
    for (const sensibilite of SENSIBILITES_DOCUMENT) {
      expect(
        voit('aucune', { sensibilite, visibleParEmploye: true, partageAvecLeManager: true }),
      ).toBe(false);
    }
  });
});

describe('historique de consultation (CA-3)', () => {
  it('ne se conserve que pour ce qui n’est pas ordinaire', () => {
    // Tracer toutes les ouvertures noierait celles qui comptent dans le bruit
    // d'une attestation téléchargée deux fois par semaine.
    expect(exigeUnHistorique('NORMAL')).toBe(false);
    expect(exigeUnHistorique('SENSIBLE')).toBe(true);
    expect(exigeUnHistorique('CONFIDENTIEL_RH')).toBe(true);
  });
});

describe('partage par défaut', () => {
  it('ferme le contrat et ses avenants, ouvre les attestations', () => {
    expect(PARTAGE_MANAGER_PAR_DEFAUT.CONTRAT).toBe(false);
    expect(PARTAGE_MANAGER_PAR_DEFAUT.AVENANT).toBe(false);
    expect(PARTAGE_MANAGER_PAR_DEFAUT.ATTESTATION).toBe(true);
  });

  it('décide pour chaque catégorie, sans en oublier', () => {
    for (const categorie of CATEGORIES_DOCUMENT) {
      expect(typeof PARTAGE_MANAGER_PAR_DEFAUT[categorie]).toBe('boolean');
    }
  });
});
