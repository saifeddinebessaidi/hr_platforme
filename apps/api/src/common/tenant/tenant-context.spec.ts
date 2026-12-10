import {
  MissingTenantScopeError,
  currentScope,
  currentTenantId,
  requireTenantId,
  runWithTenant,
  runWithoutTenant,
} from './tenant-context';

const TENANT_A = '01930000-0000-7000-8000-00000000000a';
const TENANT_B = '01930000-0000-7000-8000-00000000000b';

describe('runWithTenant', () => {
  it('expose le tenant à l’intérieur de la portée', () => {
    runWithTenant(TENANT_A, () => {
      expect(currentTenantId()).toBe(TENANT_A);
      expect(currentScope()).toMatchObject({ kind: 'tenant', tenantId: TENANT_A });
    });
  });

  it('referme la portée à la sortie', () => {
    runWithTenant(TENANT_A, () => undefined);
    expect(currentTenantId()).toBeUndefined();
  });

  it('conserve le tenant à travers une frontière asynchrone', async () => {
    await runWithTenant(TENANT_A, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(currentTenantId()).toBe(TENANT_A);
    });
  });

  it('isole deux portées concurrentes', async () => {
    const [a, b] = await Promise.all([
      runWithTenant(TENANT_A, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return currentTenantId();
      }),
      runWithTenant(TENANT_B, async () => currentTenantId()),
    ]);
    expect([a, b]).toEqual([TENANT_A, TENANT_B]);
  });

  it('porte l’acteur sans jamais porter son nom ni son adresse', () => {
    runWithTenant(
      TENANT_A,
      () => {
        expect(currentScope()).toEqual({
          kind: 'tenant',
          tenantId: TENANT_A,
          userId: 'u-1',
          roles: ['manager'],
        });
      },
      { userId: 'u-1', roles: ['manager'] },
    );
  });

  it('refuse un identifiant de tenant vide', () => {
    expect(() => runWithTenant('', () => undefined)).toThrow(TypeError);
  });

  // Régression : une promesse paresseuse — c'est le cas de toute requête
  // Prisma — ne doit pas s'exécuter une fois la portée refermée.
  it('tient la portée jusqu’à la résolution d’une promesse paresseuse', async () => {
    let vuALExecution: string | undefined;

    const paresseuse = {
      then(resolve: (valeur: string | undefined) => void) {
        vuALExecution = currentTenantId();
        resolve(vuALExecution);
      },
    };

    await runWithTenant(TENANT_A, () => paresseuse as unknown as Promise<string | undefined>);
    expect(vuALExecution).toBe(TENANT_A);
  });

  it('rend une valeur synchrone sans l’envelopper dans une promesse', () => {
    expect(runWithTenant(TENANT_A, () => 42)).toBe(42);
  });
});

describe('runWithoutTenant', () => {
  it('ouvre une portée exemptée portant son motif', () => {
    runWithoutTenant('amorçage du jeu de démonstration', () => {
      expect(currentScope()).toEqual({
        kind: 'exempt',
        reason: 'amorçage du jeu de démonstration',
      });
      expect(currentTenantId()).toBeUndefined();
    });
  });

  it('exige un motif non vide', () => {
    expect(() => runWithoutTenant('   ', () => undefined)).toThrow(TypeError);
  });
});

// CA-4 : hors portée, une opération doit échouer, pas tout voir.
describe('requireTenantId', () => {
  it('renvoie le tenant dans une portée tenant', () => {
    runWithTenant(TENANT_A, () => {
      expect(requireTenantId()).toBe(TENANT_A);
    });
  });

  it('échoue hors de toute portée', () => {
    expect(() => requireTenantId()).toThrow(MissingTenantScopeError);
  });

  it('échoue dans une portée exemptée : l’exemption n’est pas un tenant', () => {
    runWithoutTenant('migration', () => {
      expect(() => requireTenantId()).toThrow(MissingTenantScopeError);
    });
  });
});
