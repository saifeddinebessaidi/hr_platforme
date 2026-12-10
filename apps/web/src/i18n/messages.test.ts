import {
  ALL_NOTIFICATION_TYPES,
  ERROR_CODES,
  NOTIFICATION_RESSOURCE_INDISPONIBLE,
  notificationDefinition,
} from '@hrp/shared';
import { describe, expect, it } from 'vitest';
import messages from '../../messages/fr.json';

/** Aplatit les messages en chemins pointés : `tableau.resultats`. */
function flatten(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    flatten(child, prefix ? `${prefix}.${key}` : key),
  );
}

const cles = flatten(messages);

describe('messages français', () => {
  // HRP-007 : l'API renvoie un code, jamais une phrase française.
  // Chaque code doit donc avoir sa traduction, sinon l'erreur s'affiche en brut.
  it('traduit tous les codes d’erreur de l’API', () => {
    for (const code of Object.values(ERROR_CODES)) {
      expect(cles, `code sans traduction : ${code}`).toContain(`erreurs.${code}`);
    }
  });

  // HRP-028, CA-3 : une notification ne porte qu'une clé et des variables.
  // Sans cette vérification, une clé absente s'afficherait telle quelle à
  // l'utilisateur, et on ne s'en apercevrait qu'en production.
  it('traduit tous les types de notification, variables comprises', () => {
    for (const type of ALL_NOTIFICATION_TYPES) {
      const definition = notificationDefinition(type);
      expect(cles, `type sans traduction : ${type}`).toContain(definition.messageKey);

      const phrase = definition.messageKey
        .split('.')
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)[part], messages);

      for (const variable of definition.variables) {
        // `{nombre}` ou un argument ICU — `{nombre, plural, …}` —, qui lit la
        // variable tout autant.
        expect(phrase, `variable absente du message de ${type} : ${variable}`).toMatch(
          new RegExp(`\\{${variable}(\\}|,)`),
        );
      }
    }
  });

  it('traduit le message de ressource indisponible (CA-5)', () => {
    expect(cles).toContain(NOTIFICATION_RESSOURCE_INDISPONIBLE);
  });

  it('ne contient aucune valeur vide', () => {
    const vides = cles.filter((cle) => {
      const valeur = cle
        .split('.')
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)[part], messages);
      return typeof valeur === 'string' && valeur.trim().length === 0;
    });
    expect(vides).toEqual([]);
  });

  it('nomme ses clés en minuscules, sans espace', () => {
    const invalides = cles.filter((cle) =>
      cle.split('.').some((segment) => /[\s]/.test(segment) || /^[A-Z]/.test(segment)),
    );
    // Les codes d'erreur sont la seule exception : ils reprennent le code de l'API.
    expect(invalides.filter((cle) => !cle.startsWith('erreurs.'))).toEqual([]);
  });
});
