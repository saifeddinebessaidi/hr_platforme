import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ERROR_CODES, MOTIFS_ROUTAGE } from '@hrp/shared';
import { ApiException } from '../../common/errors/api-exception';
import { runWithTenant } from '../../common/tenant/tenant-context';
import { baseEpinglee, dansLaBase } from './contexte-base';
import {
  FRAICHEUR_REGISTRE_MS,
  RouteurBases,
  clesDeclareesDans,
  migrationsDuDepot,
  refusDeRoutage,
  type DependancesRouteur,
  type EntreeRegistre,
} from './routeur-bases';

/**
 * Routeur de bases (`HRP-136`) — la décision, sans base.
 *
 * Le client est ici une simple chaîne : ce qui s'éprouve est **quelle** base
 * le routeur rend, et surtout qu'il ne se **replie** jamais (`CA-8`) — une
 * base non servable rend un 503 motivé, pas la base partagée.
 */
describe('RouteurBases — HRP-136', () => {
  const TENANT_PARTAGE = '00000000-0000-7000-8000-00000000000a';
  const TENANT_DEDIE = '00000000-0000-7000-8000-00000000000b';
  const TENANT_RETARD = '00000000-0000-7000-8000-00000000000c';
  const TENANT_BASCULE = '00000000-0000-7000-8000-00000000000d';
  const TENANT_SANS_URL = '00000000-0000-7000-8000-00000000000e';

  const ATTENDUES = ['0001_init', '0002_suite'];

  interface Monde {
    registre: EntreeRegistre[];
    migrations: Record<string, string[] | Error>;
    urls: Record<string, string>;
    declarees: string[];
    fermes: string[];
    lectures: number;
  }

  const fabriquerMonde = (): Monde => ({
    registre: [
      { id: TENANT_DEDIE, slug: 'dediee', mode: 'DEDICATED', cle: 'client_a' },
      { id: TENANT_RETARD, slug: 'retard', mode: 'DEDICATED', cle: 'client_b' },
      { id: TENANT_BASCULE, slug: 'bascule', mode: 'MIGRATING', cle: 'client_c' },
      { id: TENANT_SANS_URL, slug: 'sans-url', mode: 'DEDICATED', cle: 'client_d' },
    ],
    migrations: {
      'url-a': ATTENDUES,
      'url-b': ['0001_init'],
      'url-c': ATTENDUES,
    },
    urls: { client_a: 'url-a', client_b: 'url-b', client_c: 'url-c' },
    declarees: ['client_a', 'client_b', 'client_c'],
    fermes: [],
    lectures: 0,
  });

  const routeurDe = (monde: Monde) => {
    const deps: DependancesRouteur<string> = {
      partage: 'partagee',
      fabriquer: (url) => url,
      fermer: async (client) => {
        monde.fermes.push(client);
      },
      lireRegistre: async () => {
        monde.lectures += 1;
        return monde.registre;
      },
      lireMigrations: async (client) => {
        const migrations = monde.migrations[client];
        if (migrations instanceof Error) throw migrations;
        return migrations ?? [];
      },
      migrationsAttendues: ATTENDUES,
      url: (cle) => monde.urls[cle],
      clesDeclarees: () => monde.declarees,
    };
    return new RouteurBases(deps);
  };

  const motifDe = (fn: () => unknown): string | undefined => {
    try {
      fn();
    } catch (erreur) {
      expect(erreur).toBeInstanceOf(ApiException);
      const exception = erreur as ApiException;
      expect(exception.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
      expect(exception.status).toBe(503);
      return exception.details?.[0]?.rule;
    }
    return undefined;
  };

  it('hors entreprise et sans épinglage : la base partagée', async () => {
    const routeur = routeurDe(fabriquerMonde());
    await routeur.charger();
    expect(routeur.client()).toBe('partagee');
  });

  it('CA-1 — une entreprise absente du registre est partagée par construction', async () => {
    const routeur = routeurDe(fabriquerMonde());
    await routeur.charger();
    expect(runWithTenant(TENANT_PARTAGE, () => routeur.client())).toBe('partagee');
    expect(routeur.routeDe(TENANT_PARTAGE)).toEqual({ mode: 'SHARED', cle: null });
  });

  it('CA-1 — une entreprise dédiée et à jour est servie par sa base', async () => {
    const routeur = routeurDe(fabriquerMonde());
    await routeur.charger();
    expect(runWithTenant(TENANT_DEDIE, () => routeur.client())).toBe('url-a');
  });

  it('CA-3 — une base en retard de migration n’est pas servie : 503 motivé', async () => {
    const routeur = routeurDe(fabriquerMonde());
    await routeur.charger();
    expect(motifDe(() => runWithTenant(TENANT_RETARD, () => routeur.client()))).toBe(
      MOTIFS_ROUTAGE.BASE_EN_RETARD,
    );
  });

  it('CA-3 — une base qui porte une migration inconnue du code n’est pas servie non plus', async () => {
    const monde = fabriquerMonde();
    monde.migrations['url-a'] = [...ATTENDUES, '0003_venue_d_ailleurs'];
    const routeur = routeurDe(monde);
    await routeur.charger();
    expect(motifDe(() => runWithTenant(TENANT_DEDIE, () => routeur.client()))).toBe(
      MOTIFS_ROUTAGE.BASE_EN_RETARD,
    );
    expect(routeur.etatsConnus().find((etat) => etat.cle === 'client_a')?.etat).toBe('EN_AVANCE');
  });

  it('CA-8 — une base injoignable refuse, sans repli', async () => {
    const monde = fabriquerMonde();
    monde.migrations['url-a'] = new Error('connexion refusée');
    const routeur = routeurDe(monde);
    await routeur.charger();
    expect(motifDe(() => runWithTenant(TENANT_DEDIE, () => routeur.client()))).toBe(
      MOTIFS_ROUTAGE.BASE_INJOIGNABLE,
    );
  });

  it('CA-8 — une base sans chaîne de connexion est « non déclarée »', async () => {
    const routeur = routeurDe(fabriquerMonde());
    await routeur.charger();
    expect(motifDe(() => runWithTenant(TENANT_SANS_URL, () => routeur.client()))).toBe(
      MOTIFS_ROUTAGE.BASE_NON_DECLAREE,
    );
  });

  it('CA-4 — une entreprise en bascule refuse, dès la résolution de son slug', async () => {
    const routeur = routeurDe(fabriquerMonde());
    await routeur.charger();
    expect(motifDe(() => runWithTenant(TENANT_BASCULE, () => routeur.client()))).toBe(
      MOTIFS_ROUTAGE.EN_MAINTENANCE,
    );
    expect(motifDe(() => routeur.baseDuSlug('bascule'))).toBe(MOTIFS_ROUTAGE.EN_MAINTENANCE);
    await expect(routeur.dansLaBaseDe(TENANT_BASCULE, 'test', async () => 1)).rejects.toThrow(
      ApiException,
    );
  });

  it('le slug épingle une entreprise dédiée, et seulement elle', async () => {
    const routeur = routeurDe(fabriquerMonde());
    await routeur.charger();
    expect(routeur.baseDuSlug('dediee')).toEqual({ cle: 'client_a' });
    expect(routeur.baseDuSlug('inconnue')).toBeUndefined();

    const monde = fabriquerMonde();
    monde.registre.push({ id: TENANT_PARTAGE, slug: 'partage', mode: 'SHARED', cle: null });
    const autre = routeurDe(monde);
    await autre.charger();
    expect(autre.baseDuSlug('partage')).toBeUndefined();
  });

  it('CA-8 — une requête épinglée sur une base qui ouvre une entreprise d’ailleurs refuse', async () => {
    const routeur = routeurDe(fabriquerMonde());
    await routeur.charger();
    const motif = motifDe(() =>
      dansLaBase({ cle: 'client_a', origine: 'test' }, () =>
        runWithTenant(TENANT_PARTAGE, () => routeur.client()),
      ),
    );
    expect(motif).toBe(MOTIFS_ROUTAGE.ROUTAGE_INCOHERENT);
  });

  it('l’épinglage seul, sans entreprise ouverte, décide de la base', async () => {
    const routeur = routeurDe(fabriquerMonde());
    await routeur.charger();
    expect(dansLaBase({ cle: 'client_a', origine: 'test' }, () => routeur.client())).toBe('url-a');
    expect(dansLaBase({ cle: null, origine: 'test' }, () => routeur.client())).toBe('partagee');
  });

  it('dansLaBaseDe exécute dans la base de l’entreprise, hors portée tenant', async () => {
    const routeur = routeurDe(fabriquerMonde());
    const dedie = await routeur.dansLaBaseDe(TENANT_DEDIE, 'test', async () => baseEpinglee());
    expect(dedie).toEqual({ cle: 'client_a', origine: 'test' });
    const partage = await routeur.dansLaBaseDe(TENANT_PARTAGE, 'test', async () => baseEpinglee());
    expect(partage).toEqual({ cle: null, origine: 'test' });
  });

  it('les tâches font une passe par base servie, et une base en échec n’arrête pas les autres', async () => {
    const routeur = routeurDe(fabriquerMonde());
    const resultats = await routeur.surChaque('test', async (cle) => cle ?? 'partagee');
    // `client_b` est en retard et `client_d` sans chaîne : sautées et dites.
    expect([...resultats.keys()]).toEqual([null, 'client_a', 'client_c']);

    const vues: (string | null)[] = [];
    await routeur.pourChaque('test', async () => {
      const cle = baseEpinglee()?.cle ?? null;
      vues.push(cle);
      if (cle === 'client_a') throw new Error('passe en échec');
    });
    expect(vues).toEqual([null, 'client_a', 'client_c']);
  });

  it('le registre n’est relu qu’une fois passée sa fraîcheur, et les chargements concurrents se partagent', async () => {
    const monde = fabriquerMonde();
    const routeur = routeurDe(monde);
    await Promise.all([routeur.charger(), routeur.charger()]);
    expect(monde.lectures).toBe(1);

    await routeur.assurerFrais();
    expect(monde.lectures).toBe(1);

    const maintenant = Date.now();
    const horloge = jest.spyOn(Date, 'now').mockReturnValue(maintenant + FRAICHEUR_REGISTRE_MS + 1);
    try {
      await routeur.assurerFrais();
    } finally {
      horloge.mockRestore();
    }
    expect(monde.lectures).toBe(2);
  });

  it('une base revenue à jour se dit, et le suivi compte les entreprises par base', async () => {
    const monde = fabriquerMonde();
    const routeur = routeurDe(monde);
    await routeur.charger();
    expect(routeur.etatsConnus().find((etat) => etat.cle === 'client_b')?.etat).toBe('EN_RETARD');

    monde.migrations['url-b'] = ATTENDUES;
    await routeur.charger();
    expect(routeur.etatsConnus().find((etat) => etat.cle === 'client_b')?.etat).toBe('A_JOUR');
    expect(runWithTenant(TENANT_RETARD, () => routeur.client())).toBe('url-b');

    expect(routeur.entreprisesParBase().get('client_a')).toBe(1);
    expect(routeur.migrationsAttendues).toEqual(ATTENDUES);
  });

  it('une clé mal formée est « non déclarée », et fermer libère chaque client', async () => {
    const monde = fabriquerMonde();
    monde.declarees = [...monde.declarees, 'X'];
    const routeur = routeurDe(monde);
    await routeur.charger();
    expect(routeur.etatsConnus().find((etat) => etat.cle === 'X')?.etat).toBe('NON_DECLAREE');

    await routeur.fermer();
    expect(monde.fermes.sort()).toEqual(['url-a', 'url-b', 'url-c']);
  });

  it('refusDeRoutage nomme la base partagée quand aucune clé n’est en cause', () => {
    const refus = refusDeRoutage(MOTIFS_ROUTAGE.EN_MAINTENANCE, null);
    expect(refus.details?.[0]?.params).toEqual({ base: 'partagee' });
  });
});

describe('clesDeclareesDans — HRP-136', () => {
  it('ne retient que les variables en majuscules, non vides et de forme valide', () => {
    expect(
      clesDeclareesDans({
        DATABASE_URL__CLIENT_B: 'postgresql://b',
        DATABASE_URL__CLIENT_A: 'postgresql://a',
        DATABASE_URL__VIDE: '',
        database_url__minuscule: 'postgresql://m',
        DATABASE_URL__9INVALIDE: 'postgresql://x',
        DATABASE_URL: 'postgresql://partagee',
      }),
    ).toEqual(['client_a', 'client_b']);
  });
});

describe('migrationsDuDepot — HRP-136', () => {
  it('lit les dossiers de migration, triés, en ignorant les fichiers', () => {
    const racine = mkdtempSync(join(tmpdir(), 'hrp-migrations-'));
    const dossier = join(racine, 'apps/api/prisma/migrations');
    mkdirSync(join(dossier, '0002_suite'), { recursive: true });
    mkdirSync(join(dossier, '0001_init'), { recursive: true });
    writeFileSync(join(dossier, 'migration_lock.toml'), 'provider = "postgresql"');
    expect(migrationsDuDepot(racine)).toEqual(['0001_init', '0002_suite']);
  });
});
