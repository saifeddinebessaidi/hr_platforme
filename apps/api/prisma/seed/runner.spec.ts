import { checksumOf, defineFragment, runSeed, type SeedContext } from './runner';

/**
 * HRP-002, CA-4 : le seed est idempotent. Rejoué, il ne duplique rien et
 * n'applique que les fragments dont le contenu a changé.
 */

/** Table `seed_run` en mémoire, suffisante pour éprouver le moteur. */
function contexteFactice() {
  const store = new Map<string, { checksum: string }>();
  return {
    store,
    context: {
      seedRun: {
        findUnique: async ({ where }: { where: { key: string } }) => store.get(where.key) ?? null,
        upsert: async ({
          where,
          create,
          update,
        }: {
          where: { key: string };
          create: { key: string; checksum: string };
          update: { checksum: string };
        }) => {
          store.set(where.key, {
            checksum: store.has(where.key) ? update.checksum : create.checksum,
          });
          return null;
        },
      },
    } as unknown as SeedContext,
  };
}

describe('checksumOf', () => {
  it('est insensible à l’ordre des clés', () => {
    expect(checksumOf({ a: 1, b: 2 })).toBe(checksumOf({ b: 2, a: 1 }));
  });

  it('change si une valeur change', () => {
    expect(checksumOf({ a: 1 })).not.toBe(checksumOf({ a: 2 }));
  });

  it('distingue un tableau d’un objet', () => {
    expect(checksumOf([1, 2])).not.toBe(checksumOf({ 0: 1, 1: 2 }));
  });
});

describe('runSeed', () => {
  it('applique un fragment neuf', async () => {
    const { context } = contexteFactice();
    const applique = jest.fn();
    const rapport = await runSeed(
      context,
      [defineFragment({ key: 'a', label: 'A', data: { v: 1 }, apply: applique })],
      () => undefined,
    );

    expect(applique).toHaveBeenCalledTimes(1);
    expect(rapport).toEqual({ applied: ['a'], skipped: [] });
  });

  // CA-4 : deux exécutions de suite, aucune duplication.
  it('n’applique pas deux fois un fragment inchangé', async () => {
    const { context } = contexteFactice();
    const applique = jest.fn();
    const fragment = defineFragment({ key: 'a', label: 'A', data: { v: 1 }, apply: applique });

    await runSeed(context, [fragment], () => undefined);
    const second = await runSeed(context, [fragment], () => undefined);

    expect(applique).toHaveBeenCalledTimes(1);
    expect(second).toEqual({ applied: [], skipped: ['a'] });
  });

  it('rejoue un fragment dont le contenu a changé', async () => {
    const { context } = contexteFactice();
    const applique = jest.fn();

    await runSeed(
      context,
      [defineFragment({ key: 'a', label: 'A', data: { v: 1 }, apply: applique })],
      () => undefined,
    );
    await runSeed(
      context,
      [defineFragment({ key: 'a', label: 'A', data: { v: 2 }, apply: applique })],
      () => undefined,
    );

    expect(applique).toHaveBeenCalledTimes(2);
  });

  it('applique les fragments dans l’ordre déclaré', async () => {
    const { context } = contexteFactice();
    const ordre: string[] = [];
    await runSeed(
      context,
      [
        defineFragment({
          key: 'un',
          label: 'Un',
          data: 1,
          apply: async () => {
            ordre.push('un');
          },
        }),
        defineFragment({
          key: 'deux',
          label: 'Deux',
          data: 2,
          apply: async () => {
            ordre.push('deux');
          },
        }),
      ],
      () => undefined,
    );
    expect(ordre).toEqual(['un', 'deux']);
  });

  it('refuse deux fragments portant la même clé', async () => {
    const { context } = contexteFactice();
    const fragment = defineFragment({
      key: 'a',
      label: 'A',
      data: 1,
      apply: async () => undefined,
    });

    await expect(runSeed(context, [fragment, fragment], () => undefined)).rejects.toThrow(
      /double/i,
    );
  });

  it('ne marque pas un fragment appliqué si son application échoue', async () => {
    const { context, store } = contexteFactice();
    const fragment = defineFragment({
      key: 'a',
      label: 'A',
      data: 1,
      apply: async () => {
        throw new Error('échec volontaire');
      },
    });

    await expect(runSeed(context, [fragment], () => undefined)).rejects.toThrow('échec volontaire');
    expect(store.has('a')).toBe(false);
  });
});
