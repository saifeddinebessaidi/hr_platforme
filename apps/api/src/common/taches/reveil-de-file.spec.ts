import { AsyncLocalStorage } from 'node:async_hooks';
import { INTERVALLE_RATTRAPAGE_MS, ReveilDeFile } from './reveil-de-file';

describe('ReveilDeFile', () => {
  let passe: jest.Mock<Promise<void>, []>;
  let reveil: ReveilDeFile;

  beforeEach(() => {
    jest.useFakeTimers();
    passe = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
    reveil = new ReveilDeFile(() => passe());
  });

  afterEach(() => {
    reveil.arreter();
    jest.useRealTimers();
  });

  it('ne fait rien tant que la file n’est pas démarrée', async () => {
    reveil.signaler();
    await jest.advanceTimersByTimeAsync(INTERVALLE_RATTRAPAGE_MS);
    expect(passe).not.toHaveBeenCalled();
  });

  it('au repos, ne passe qu’au démarrage puis une fois par heure', async () => {
    reveil.demarrer({ rattrapage: true });
    await jest.advanceTimersByTimeAsync(INTERVALLE_RATTRAPAGE_MS - 1);
    expect(passe).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(passe).toHaveBeenCalledTimes(2);
  });

  it('sans rattrapage, ne passe que sur signal', async () => {
    reveil.demarrer({ rattrapage: false });
    await jest.advanceTimersByTimeAsync(INTERVALLE_RATTRAPAGE_MS * 24);
    expect(passe).not.toHaveBeenCalled();
    reveil.signaler();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(passe).toHaveBeenCalledTimes(1);
  });

  it('regroupe les signaux rapprochés et respecte le délai demandé', async () => {
    reveil.demarrer({ rattrapage: true });
    await jest.advanceTimersByTimeAsync(2_000);
    passe.mockClear();

    for (let i = 0; i < 100; i++) reveil.signaler();
    reveil.signaler(60_000);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(passe).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(58_000);
    expect(passe).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(passe).toHaveBeenCalledTimes(2);
  });

  it('un signal reçu pendant une passe en redemande une', async () => {
    let finir: () => void = () => undefined;
    passe.mockImplementationOnce(() => new Promise<void>((resoudre) => (finir = resoudre)));
    reveil.demarrer({ rattrapage: true });
    await jest.advanceTimersByTimeAsync(1_000);
    reveil.signaler();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(passe).toHaveBeenCalledTimes(1);

    finir();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(passe).toHaveBeenCalledTimes(2);
  });

  it('n’hérite pas du contexte de la requête qui signale', async () => {
    const portee = new AsyncLocalStorage<string>();
    const vues: (string | undefined)[] = [];
    passe.mockImplementation(async () => {
      vues.push(portee.getStore());
    });
    reveil.demarrer({ rattrapage: true });
    await jest.advanceTimersByTimeAsync(2_000);
    portee.run('entreprise-a', () => reveil.signaler());
    await jest.advanceTimersByTimeAsync(2_000);
    expect(vues).toEqual([undefined, undefined]);
  });
});
