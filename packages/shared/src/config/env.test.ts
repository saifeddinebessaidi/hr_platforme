import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_ENV_KEYS, serverEnvSchema, webEnvSchema } from './env.schema';
import { EnvValidationError, loadEnv, redactEnv } from './load-env';

const validServerEnv = {
  NODE_ENV: 'test',
  APP_URL: 'http://localhost:3000',
  API_URL: 'http://localhost:4000',
  DATABASE_URL: 'postgresql://hrp_app:secret@localhost:5432/hrp_dev',
  DATABASE_URL_TEST: 'postgresql://hrp_app:secret@localhost:5432/hrp_test',
  SESSION_SECRET: 'x'.repeat(32),
  MFA_ENCRYPTION_KEY: 'a'.repeat(64),
  STOCKAGE_CLE: 'b'.repeat(64),
};

describe('loadEnv', () => {
  it('accepte une configuration complète et renvoie les valeurs typées', () => {
    const env = loadEnv(serverEnvSchema, validServerEnv);
    expect(env.NODE_ENV).toBe('test');
    expect(env.API_PORT).toBe(4100);
  });

  // CA-1 : variable obligatoire absente → arrêt immédiat, message nommant la variable.
  it('refuse une variable obligatoire absente en la nommant', () => {
    const { SESSION_SECRET: _omise, ...incomplet } = validServerEnv;
    expect(() => loadEnv(serverEnvSchema, incomplet)).toThrow(EnvValidationError);
    try {
      loadEnv(serverEnvSchema, incomplet);
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as EnvValidationError).issues).toEqual([
        'SESSION_SECRET : variable obligatoire absente',
      ]);
    }
  });

  // CA-2 : variable mal formée → la contrainte violée est indiquée.
  it('refuse une URL de base de données mal formée en indiquant la contrainte', () => {
    try {
      loadEnv(serverEnvSchema, { ...validServerEnv, DATABASE_URL: 'mysql://localhost/hrp' });
      expect.unreachable('la validation aurait dû échouer');
    } catch (error) {
      expect((error as EnvValidationError).issues).toEqual([
        'DATABASE_URL : doit être une URL PostgreSQL (postgresql://…)',
      ]);
    }
  });

  it('refuse un secret de session trop court en indiquant la longueur minimale', () => {
    try {
      loadEnv(serverEnvSchema, { ...validServerEnv, SESSION_SECRET: 'trop-court' });
      expect.unreachable('la validation aurait dû échouer');
    } catch (error) {
      expect((error as EnvValidationError).issues).toEqual([
        'SESSION_SECRET : doit contenir au moins 32 caractères',
      ]);
    }
  });

  it('refuse un port non entier', () => {
    expect(() => loadEnv(serverEnvSchema, { ...validServerEnv, API_PORT: 'quatre-mille' })).toThrow(
      EnvValidationError,
    );
  });

  // CA-4 : aucune valeur de secret ne doit pouvoir fuir dans un message d'erreur.
  it("n'inclut jamais la valeur reçue dans le message d'erreur", () => {
    try {
      loadEnv(serverEnvSchema, {
        ...validServerEnv,
        DATABASE_URL: 'mysql://hrp_app:MOT_DE_PASSE_SECRET@localhost/hrp',
      });
      expect.unreachable('la validation aurait dû échouer');
    } catch (error) {
      expect((error as Error).message).not.toContain('MOT_DE_PASSE_SECRET');
    }
  });

  it('ne demande ni base de données ni secret de session côté web', () => {
    const env = loadEnv(webEnvSchema, {
      NODE_ENV: 'test',
      APP_URL: 'http://localhost:3000',
      API_URL: 'http://localhost:4000',
    });
    expect(env.WEB_PORT).toBe(3100);
    expect(Object.keys(webEnvSchema.shape)).not.toContain('DATABASE_URL');
    expect(Object.keys(webEnvSchema.shape)).not.toContain('SESSION_SECRET');
  });
});

describe('redactEnv', () => {
  it('masque les valeurs secrètes et conserve les autres', () => {
    const redacted = redactEnv(validServerEnv);
    expect(redacted['DATABASE_URL']).toBe('[masqué]');
    expect(redacted['DATABASE_URL_TEST']).toBe('[masqué]');
    expect(redacted['SESSION_SECRET']).toBe('[masqué]');
    // La clé de chiffrement des secrets TOTP est un secret comme les autres
    // (HRP-015) : la journaliser rendrait rejouables les secrets de la base.
    expect(redacted['MFA_ENCRYPTION_KEY']).toBe('[masqué]');
    // La clé des fichiers au repos est un secret comme les autres (HRP-044) :
    // la journaliser rendrait lisible toute sauvegarde du stockage.
    expect(redacted['STOCKAGE_CLE']).toBe('[masqué]');
    expect(redacted['APP_URL']).toBe('http://localhost:3000');
  });
});

// CA-3 : `.env.example` et le schéma déclarent exactement les mêmes variables.
describe('.env.example', () => {
  const exemple = readFileSync(join(__dirname, '../../../../.env.example'), 'utf8');

  const clesExemple = [
    ...new Set(
      exemple
        .split('\n')
        .map((ligne) => ligne.trim())
        .filter((ligne) => ligne.length > 0 && !ligne.startsWith('#'))
        .map((ligne) => ligne.split('=')[0]?.trim() ?? ''),
    ),
  ].sort();

  it('déclare exactement les variables du schéma', () => {
    expect(clesExemple).toEqual([...ALL_ENV_KEYS]);
  });

  it('ne contient aucune valeur réelle de secret', () => {
    expect(exemple).not.toMatch(/SESSION_SECRET=.*[a-f0-9]{32}/);
    expect(exemple).not.toMatch(/MFA_ENCRYPTION_KEY=[0-9a-f]{64}/);
  });
});
