import type { PrismaService } from '../../prisma/prisma.service';
import type { ExtractionCompetencesService } from './extraction.service';
import {
  ExtractionCompetencesWorker,
  INTERVALLE_EXPIRATION_PROPOSITIONS_MS,
} from './extraction.worker';

/**
 * Tâche d'expiration des propositions (`HRP-130`) — sa mécanique, sans base :
 * une passe à la fois, une panne journalisée qui ne fait pas tomber la tâche,
 * et rien de lancé sous les tests. L'effet en base est éprouvé par la suite
 * d'intégration (`extraction.int.spec.ts`).
 */
describe('HRP-130 — tâche d’expiration des propositions', () => {
  const fabriquer = (expirer: (maintenant: Date) => Promise<number>) => {
    const service = { expirer: jest.fn(expirer) };
    const pourChaque = jest.fn(async (_nom: string, passe: () => Promise<void>) => passe());
    const worker = new ExtractionCompetencesWorker(
      service as unknown as ExtractionCompetencesService,
      { bases: { pourChaque } } as unknown as PrismaService,
    );
    const tick = () => (worker as unknown as { tick: () => Promise<void> }).tick();
    return { service, worker, tick };
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  it('passe une fois par jour', () => {
    expect(INTERVALLE_EXPIRATION_PROPOSITIONS_MS).toBe(86_400_000);
  });

  it('ne démarre aucune minuterie sous les tests, et s’arrête sans erreur', () => {
    const { worker } = fabriquer(async () => 0);
    const espion = jest.spyOn(global, 'setInterval');
    worker.onModuleInit();
    expect(espion).not.toHaveBeenCalled();
    expect(() => worker.onModuleDestroy()).not.toThrow();
  });

  it('hors des tests, programme une passe par base et la libère à l’arrêt', async () => {
    const { worker, service } = fabriquer(async () => 2);
    const environnement = process.env['NODE_ENV'];
    jest.useFakeTimers();
    process.env['NODE_ENV'] = 'development';
    try {
      worker.onModuleInit();
      jest.advanceTimersByTime(INTERVALLE_EXPIRATION_PROPOSITIONS_MS);
      await Promise.resolve();
      await Promise.resolve();
      expect(service.expirer).toHaveBeenCalledTimes(1);
      worker.onModuleDestroy();
    } finally {
      process.env['NODE_ENV'] = environnement;
    }
  });

  it('rend le nombre de propositions expirées, à la date donnée', async () => {
    const { worker, service } = fabriquer(async () => 3);
    const maintenant = new Date('2027-01-31T00:00:00.000Z');
    expect(await worker.executer(maintenant)).toBe(3);
    expect(service.expirer).toHaveBeenCalledWith(maintenant);
    expect(await fabriquer(async () => 0).worker.executer()).toBe(0);
  });

  it('une panne est journalisée et ne bloque pas la passe suivante', async () => {
    const { tick, service } = fabriquer(async () => {
      throw new Error('base injoignable');
    });
    await expect(tick()).resolves.toBeUndefined();
    await expect(tick()).resolves.toBeUndefined();
    expect(service.expirer).toHaveBeenCalledTimes(2);
  });

  it('une seule passe à la fois : un réveil pendant une passe en cours ne fait rien', async () => {
    let liberer: (n: number) => void = () => undefined;
    const { tick, service } = fabriquer(
      () =>
        new Promise<number>((resolve) => {
          liberer = resolve;
        }),
    );
    const premiere = tick();
    await tick();
    expect(service.expirer).toHaveBeenCalledTimes(1);
    liberer(0);
    await premiere;
  });
});
