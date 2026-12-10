import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../auth/permissions';
import {
  CHEMIN_PAR_RESSOURCE,
  NOTIFICATION_CATALOG,
  NOTIFICATION_TYPES,
  cheminDeLaNotification,
  type NotificationType,
} from './catalog';

const TYPES = Object.values(NOTIFICATION_TYPES) as NotificationType[];

describe('catalogue des notifications — HRP-028', () => {
  it('déclare une permission connue pour chaque type', () => {
    const connues: readonly string[] = Object.values(PERMISSIONS);
    for (const type of TYPES) {
      expect(connues, type).toContain(NOTIFICATION_CATALOG[type].permission);
    }
  });

  it('déclare un type de ressource dont le chemin est connu', () => {
    // Un type dont la ressource n'a pas de chemin enverrait un courriel vers
    // la racine : le lien est tout ce que porte le message (`HRP-066`).
    for (const type of TYPES) {
      expect(CHEMIN_PAR_RESSOURCE, type).toHaveProperty(NOTIFICATION_CATALOG[type].resourceType);
    }
  });
});

describe('courriel des notifications — HRP-066', () => {
  const avecCourriel = TYPES.filter((type) => NOTIFICATION_CATALOG[type].courriel !== null);

  it('double par courriel les événements du circuit de congés', () => {
    // `EXI-SOC-05` nomme « actions en attente et rappels » : c'est le
    // circuit de congés qui les porte aujourd'hui.
    expect(avecCourriel.length).toBeGreaterThan(0);
    expect(avecCourriel).toContain(NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER);
    expect(avecCourriel).toContain(NOTIFICATION_TYPES.CONGES_DEMANDE_RAPPEL);
    expect(avecCourriel).toContain(NOTIFICATION_TYPES.CONGES_DEMANDE_ESCALADE);
  });

  it('n’écrit aucune donnée RH dans un objet ou un corps de courriel', () => {
    /*
     * `CA-2` — le filet principal est le **type** du gabarit, dont les
     * variables ne comportent ni motif ni type de congé : le compilateur
     * refuse de les lui passer. Celui-ci est le second filet, sur le texte
     * figé du catalogue.
     */
    const interdits = [
      /\bmotif\b/i,
      /\bsalaire/i,
      /\bprime\b/i,
      /\bmontant/i,
      /\bnote\b/i,
      /\bmaladie\b/i,
      /\bcongé payé\b/i,
    ];

    for (const type of avecCourriel) {
      const courriel = NOTIFICATION_CATALOG[type].courriel!;
      const corpus = `${courriel.sujet}\n${courriel.phrase}\n${courriel.action}`;
      for (const interdit of interdits) {
        expect(corpus, `${type} : ${interdit.source}`).not.toMatch(interdit);
      }
    }
  });

  it('ne laisse aucun texte de courriel vide', () => {
    for (const type of avecCourriel) {
      const courriel = NOTIFICATION_CATALOG[type].courriel!;
      expect(courriel.sujet.trim().length, type).toBeGreaterThan(0);
      expect(courriel.phrase.trim().length, type).toBeGreaterThan(0);
      expect(courriel.action.trim().length, type).toBeGreaterThan(0);
    }
  });

  it('ne porte aucune variable : un courriel ne se personnalise pas ici', () => {
    // Une accolade dans un texte du catalogue trahirait une tentative de
    // substitution — c'est précisément le chemin par lequel une donnée RH
    // finirait dans une boîte de réception.
    for (const type of avecCourriel) {
      const courriel = NOTIFICATION_CATALOG[type].courriel!;
      expect(`${courriel.sujet}${courriel.phrase}${courriel.action}`, type).not.toMatch(/[{}]/);
    }
  });
});

describe('cheminDeLaNotification — HRP-066', () => {
  it('mène à la ressource quand elle est désignée', () => {
    expect(cheminDeLaNotification('demande_conge', 'd-1')).toBe('/conges/d-1');
  });

  it('mène à la liste quand elle ne l’est pas', () => {
    expect(cheminDeLaNotification('demande_conge', null)).toBe('/conges/equipe');
  });

  it('mène à la racine plutôt que nulle part pour une ressource inconnue', () => {
    // Un lien cassé dans un courriel est pire qu'un lien large : il se lit
    // comme une panne de la plateforme.
    expect(cheminDeLaNotification('inconnue', 'x')).toBe('/');
  });
});
