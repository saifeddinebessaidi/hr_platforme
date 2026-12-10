import { describe, expect, it } from 'vitest';
import { TestDatabaseGuardError, assertTestDatabase } from './database-guard';

const DEV = 'postgresql://hrp_app:secret@localhost:5432/hrp_dev';
const TEST = 'postgresql://hrp_app:secret@localhost:5432/hrp_test';

describe('assertTestDatabase', () => {
  it('accepte deux bases distinctes sur la même instance', () => {
    expect(assertTestDatabase(DEV, TEST)).toBe(TEST);
  });

  it('refuse une base de tests absente', () => {
    expect(() => assertTestDatabase(DEV, undefined)).toThrow(TestDatabaseGuardError);
  });

  it('refuse une base de tests identique à la base de développement', () => {
    expect(() => assertTestDatabase(DEV, DEV)).toThrow(/même base/);
  });

  it('refuse une base de tests identique écrite autrement', () => {
    const memeBase = 'postgresql://autre_role:autre@localhost/hrp_dev';
    expect(() => assertTestDatabase(DEV, memeBase)).toThrow(TestDatabaseGuardError);
  });

  it('accepte la même base sur une instance différente', () => {
    expect(
      assertTestDatabase(DEV, 'postgresql://hrp_app:secret@localhost:5433/hrp_dev'),
    ).toBeTruthy();
  });

  it('refuse une URL de test invalide', () => {
    expect(() => assertTestDatabase(DEV, 'pas-une-url')).toThrow(TestDatabaseGuardError);
  });

  it('refuse une URL de test sans nom de base', () => {
    expect(() => assertTestDatabase(DEV, 'postgresql://hrp_app:secret@localhost:5432/')).toThrow(
      /ne nomme aucune base/,
    );
  });
});
