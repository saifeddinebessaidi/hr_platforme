import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';
import { EFFECTIF_JEU, NIVEAUX_JEU, genererHierarchie } from '../../test/perf/hierarchie';
import { OrganigrammeService } from './organigramme.service';

/**
 * Organigramme — tenue de charge (HRP-053, `TST-008`, `NFR-PER-02`).
 *
 * **Ce fichier ne s'exécute pas à chaque commit** : il amorce deux mille
 * dossiers, ce qui se compte en dizaines de secondes. Il porte le suffixe
 * `.perf.spec.ts`, que la configuration Jest ordinaire ignore, et se lance
 * par `pnpm --filter @hrp/api test:perf`.
 *
 * Les seuils viennent de `NFR-PER-02` et **font échouer le test** (`CA-5`).
 * Mesurés sur l'instance PostgreSQL du poste (ADR 0003) : ils seront à
 * re-mesurer après la bascule vers l'hébergement (`HRP-138`).
 *
 * Ce qui est mesuré ici est le **temps de réponse de l'API**. La fluidité du
 * rendu, elle, tient au fenêtrage, et s'éprouve dans
 * `arbre-virtualisation.test.ts` et `arbre-organigramme.test.tsx` : le
 * navigateur ne peint que ce qui se voit, quel que soit l'effectif.
 */

/** `NFR-PER-02` — tableau paginé, 1 000 employés. */
const SEUIL_TABLEAU_MS = 500;

/** `CA-1` — premier rendu de l'arbre, 2 000 employés. */
const SEUIL_ARBRE_MS = 2000;

/** `CA-1` — dépliage d'une branche. */
const SEUIL_BRANCHE_MS = 500;

/** Tirages pour le 95ᵉ centile (`CA-2`). Une mesure isolée ne dit rien. */
const TIRAGES = 20;

function centile(mesures: readonly number[], rang: number): number {
  const triees = [...mesures].sort((a, b) => a - b);
  const index = Math.min(triees.length - 1, Math.ceil((rang / 100) * triees.length) - 1);
  return triees[index] ?? 0;
}

describe('Organigramme — tenue de charge à 2 000 employés', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookie: string;
  let jeu: ReturnType<typeof genererHierarchie>;
  let departementId: string;

  const appeler = (chemin: string) =>
    request(app.getHttpServer()).get(url(chemin)).set('Cookie', cookie);

  const mesurer = async (chemin: string): Promise<number> => {
    const debut = performance.now();
    const reponse = await appeler(chemin);
    const duree = performance.now() - debut;

    expect(reponse.status).toBe(200);
    return duree;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const auth = module.get(AuthService);
    const salarie = (
      await auth.createUser({ tenantId: TENANT_A, email: 'perf@a.tn', password: MOT_DE_PASSE })
    ).id;
    cookie = `hrp_session=${(await auth.ouvrirSession(salarie)).token}`;

    jeu = genererHierarchie();

    await runWithTenant(TENANT_A, async () => {
      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Tunis',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
        },
        select: { id: true },
      });
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });
      departementId = departement.id;

      // Niveau par niveau : la clé étrangère `manager_id` exige que le
      // manager existe déjà. Un seul `createMany` par niveau, pas un par
      // dossier — amorcer deux mille lignes ne doit pas coûter plus que la
      // mesure elle-même.
      for (const niveau of jeu.parNiveau) {
        if (niveau.length === 0) continue;
        await prisma.db.employee.createMany({
          data: niveau.map((employe) => ({
            id: employe.id,
            tenantId: TENANT_A,
            employeeNumber: employe.employeeNumber,
            firstName: employe.firstName,
            lastName: employe.lastName,
            workEmail: employe.workEmail,
            jobTitle: employe.jobTitle,
            departmentId: departement.id,
            siteId: site.id,
            status: 'ACTIVE' as const,
            hireDate: new Date('2026-03-01T00:00:00.000Z'),
            managerId: employe.managerId,
          })),
        });
      }
    });
  }, 300_000);

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-6 — le jeu de données
  // -------------------------------------------------------------------------

  describe('CA-6 — un jeu reproductible', () => {
    it('produit exactement 2 000 dossiers sur 6 niveaux', () => {
      expect(jeu.employes).toHaveLength(EFFECTIF_JEU);
      expect(jeu.parNiveau).toHaveLength(NIVEAUX_JEU);
      expect(jeu.parNiveau.every((niveau) => niveau.length > 0)).toBe(true);
      expect(jeu.parNiveau[0]).toHaveLength(3);
    });

    it('est réellement en base : les seuils ne mesureraient rien sur une table vide', async () => {
      const total = await runWithTenant(TENANT_A, () => prisma.db.employee.count());
      expect(total).toBe(EFFECTIF_JEU);

      // Et l'arbre en rend quelque chose : un budget tenu sur une réponse
      // vide ne dit rien non plus.
      const reponse = await appeler('/organigramme/arbre');
      const arbre = reponse.body as { racines: { enfants: unknown[] }[] };
      expect(arbre.racines).toHaveLength(3);
      expect(arbre.racines[0]?.enfants.length).toBeGreaterThan(0);
    }, 60_000);

    it('rend la même organisation à graine égale, une autre à graine différente', () => {
      const memeGraine = genererHierarchie();
      const autreGraine = genererHierarchie(EFFECTIF_JEU, NIVEAUX_JEU, 7);

      expect(memeGraine.employes.map((e) => e.managerId)).toEqual(
        jeu.employes.map((e) => e.managerId),
      );
      expect(autreGraine.employes.map((e) => e.managerId)).not.toEqual(
        jeu.employes.map((e) => e.managerId),
      );
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — le tableau
  // -------------------------------------------------------------------------

  describe('CA-2 — tableau paginé sous 500 ms au 95ᵉ centile', () => {
    it('tient le budget sur vingt tirages', async () => {
      const mesures: number[] = [];
      for (let tirage = 0; tirage < TIRAGES; tirage += 1) {
        // Des pages différentes : rester sur la première mesurerait surtout
        // le cache du planificateur.
        mesures.push(await mesurer(`/organigramme/tableau?pageSize=25&page=${String(tirage + 1)}`));
      }

      expect(centile(mesures, 95)).toBeLessThan(SEUIL_TABLEAU_MS);
    }, 120_000);

    it('tient le budget filtres combinés', async () => {
      const mesures: number[] = [];
      for (let tirage = 0; tirage < TIRAGES; tirage += 1) {
        mesures.push(
          await mesurer(
            `/organigramme/tableau?departementId=${departementId}&statut=ACTIVE&recherche=Nom${String(tirage)}`,
          ),
        );
      }

      expect(centile(mesures, 95)).toBeLessThan(SEUIL_TABLEAU_MS);
    }, 120_000);
  });

  // -------------------------------------------------------------------------
  // CA-1 — l'arbre
  // -------------------------------------------------------------------------

  describe('CA-1 — premier rendu sous 2 s, dépliage sous 500 ms', () => {
    it('rend les racines et deux niveaux dans le budget', async () => {
      expect(await mesurer('/organigramme/arbre')).toBeLessThan(SEUIL_ARBRE_MS);
    }, 60_000);

    it('déplie une branche large dans le budget', async () => {
      // La branche la plus fournie du jeu : mesurer la plus maigre ne dirait
      // rien du cas qui coûte.
      const comptes = new Map<string, number>();
      for (const employe of jeu.employes) {
        if (employe.managerId)
          comptes.set(employe.managerId, (comptes.get(employe.managerId) ?? 0) + 1);
      }
      const [plusLarge] = [...comptes.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
      expect(plusLarge).toBeDefined();

      const mesures: number[] = [];
      for (let tirage = 0; tirage < TIRAGES; tirage += 1) {
        mesures.push(await mesurer(`/organigramme/arbre?racine=${String(plusLarge)}`));
      }

      expect(centile(mesures, 95)).toBeLessThan(SEUIL_BRANCHE_MS);
    }, 120_000);

    it('remonte un chemin de six niveaux dans le budget', async () => {
      const feuille = jeu.parNiveau.at(-1)?.[0];
      expect(feuille).toBeDefined();

      expect(await mesurer(`/organigramme/chemin/${String(feuille?.id)}`)).toBeLessThan(
        SEUIL_BRANCHE_MS,
      );
    }, 60_000);
  });

  // -------------------------------------------------------------------------
  // CA-3 — pas de N+1
  // -------------------------------------------------------------------------

  describe('CA-3 — un dépliage, un nombre fixe de requêtes', () => {
    /**
     * Compte les appels à la base, par interposition.
     *
     * Un espion posé sur le client de l'application ne tiendrait pas : le
     * client Prisma étendu expose ses délégués par accesseur, et la méthode
     * espionnée peut ne pas être celle que le service appelle. Un mandataire
     * à deux niveaux, lui, voit tout ce qui passe — requête brute comprise,
     * et c'est par là que descend l'arbre.
     */
    const compter = async (
      action: (service: OrganigrammeService) => Promise<unknown>,
    ): Promise<number> => {
      let appels = 0;
      const reel = prisma.db as unknown as Record<string, unknown>;

      const mandataire = new Proxy(reel, {
        get(cible, propriete, recepteur) {
          const valeur = Reflect.get(cible, propriete, recepteur) as unknown;

          if (typeof propriete === 'string' && propriete.startsWith('$query')) {
            return (...args: unknown[]) => {
              appels += 1;
              return (valeur as (...a: unknown[]) => unknown).apply(cible, args);
            };
          }

          if (valeur !== null && typeof valeur === 'object') {
            return new Proxy(valeur, {
              get(delegue, operation, recepteurDelegue) {
                const methode = Reflect.get(delegue, operation, recepteurDelegue) as unknown;
                if (typeof methode !== 'function') return methode;
                return (...args: unknown[]) => {
                  appels += 1;
                  return (methode as (...a: unknown[]) => unknown).apply(delegue, args);
                };
              },
            });
          }

          return valeur;
        },
      });

      const service = new OrganigrammeService({
        db: mandataire,
      } as unknown as PrismaService);

      await runWithTenant(TENANT_A, () => action(service));
      return appels;
    };

    it('ne dépend pas du nombre d’enfants', async () => {
      const comptes = new Map<string, number>();
      for (const employe of jeu.employes) {
        if (employe.managerId)
          comptes.set(employe.managerId, (comptes.get(employe.managerId) ?? 0) + 1);
      }
      const tries = [...comptes.entries()].sort((a, b) => b[1] - a[1]);
      const large = tries[0];
      const etroit = tries.at(-1);
      expect(large).toBeDefined();
      expect(etroit).toBeDefined();
      expect(large?.[1]).toBeGreaterThan(etroit?.[1] ?? 0);

      const appelsLarge = await compter((service) =>
        service.arbre({ racine: large?.[0], profondeur: 2 }),
      );
      const appelsEtroit = await compter((service) =>
        service.arbre({ racine: etroit?.[0], profondeur: 2 }),
      );

      // Le même nombre, quelle que soit la largeur : une requête par enfant
      // se verrait ici immédiatement. La borne basse est là pour que le
      // compteur ne puisse pas valider le test en ne comptant rien.
      expect(appelsLarge).toBeGreaterThan(0);
      expect(appelsLarge).toBe(appelsEtroit);
      expect(appelsLarge).toBeLessThanOrEqual(3);
    }, 60_000);

    it('ne dépend pas de la profondeur demandée', async () => {
      const racine = jeu.parNiveau[0]?.[0];
      expect(racine).toBeDefined();

      const deux = await compter((service) => service.arbre({ racine: racine?.id, profondeur: 2 }));
      const six = await compter((service) => service.arbre({ racine: racine?.id, profondeur: 6 }));

      expect(deux).toBeGreaterThan(0);
      expect(six).toBe(deux);
    }, 60_000);
  });

  // -------------------------------------------------------------------------
  // Plans d'exécution — Definition of Done
  // -------------------------------------------------------------------------

  describe('les index de l’organigramme sont présents et utilisés', () => {
    const plan = async (requete: string, ...parametres: unknown[]): Promise<string> => {
      const lignes = await runWithTenant(TENANT_A, () =>
        prisma.db.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
          `EXPLAIN (ANALYZE false, COSTS false) ${requete}`,
          ...parametres,
        ),
      );
      return lignes.map((ligne) => ligne['QUERY PLAN']).join('\n');
    };

    it('déclare les index attendus', async () => {
      const index = await runWithTenant(TENANT_A, () =>
        prisma.db.$queryRawUnsafe<{ indexdef: string }[]>(
          `SELECT indexdef FROM pg_indexes WHERE tablename = 'employee'`,
        ),
      );
      const definitions = index.map((ligne) => ligne.indexdef).join('\n');

      expect(definitions).toContain('(tenant_id, manager_id)');
      expect(definitions).toContain('(tenant_id, department_id, status)');
    });

    it('descend l’arbre par l’index (tenant_id, manager_id)', async () => {
      const texte = await plan(
        `SELECT e."id" FROM "employee" e WHERE e."tenant_id" = $1::uuid AND e."manager_id" = $2::uuid`,
        TENANT_A,
        jeu.parNiveau[0]?.[0]?.id,
      );

      expect(texte).toContain('employee_tenant_id_manager_id_idx');
      expect(texte).not.toContain('Seq Scan');
    });

    it('filtre le tableau par l’index (tenant_id, department_id, status)', async () => {
      const texte = await plan(
        `SELECT e."id" FROM "employee" e
          WHERE e."tenant_id" = $1::uuid AND e."department_id" = $2::uuid
            AND e."status" = 'NOTICE'::employee_status`,
        TENANT_A,
        departementId,
      );

      expect(texte).not.toContain('Seq Scan');
    });
  });
});
