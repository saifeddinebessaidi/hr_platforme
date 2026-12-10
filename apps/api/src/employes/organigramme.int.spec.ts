import { Test } from '@nestjs/testing';
import type { FicheOrganigramme, Paginated } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants, viderLHistorique } from '../../test/db';

/**
 * Organigramme — vue tableau (HRP-049).
 *
 * `TST-005` s'éprouve ici : deux filtres combinés sur deux cents dossiers,
 * compteur exact. Et `CA-6` : un salarié ordinaire voit la structure, et rien
 * de personnel.
 */
describe('Organigramme — vue tableau', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie: string;
  let socle: { siteId: string; autreSiteId: string; produitId: string; techId: string };
  let chefId: string;

  const tableau = (parametres = '') =>
    request(app.getHttpServer())
      .get(url(`/organigramme/tableau${parametres}`))
      .set('Cookie', cookieSalarie);

  const creer = (surcharge: Record<string, unknown>) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.employee.create({
        data: {
          tenantId: TENANT_A,
          employeeNumber: 'E-000',
          firstName: 'Amina',
          lastName: 'Ben Salah',
          workEmail: 'amina@a.tn',
          jobTitle: 'Développeuse',
          departmentId: socle.techId,
          siteId: socle.siteId,
          status: 'ACTIVE',
          hireDate: new Date('2026-03-01T00:00:00.000Z'),
          personalPhone: '+216 20 111 111',
          address: '12 rue des Oliviers',
          ...surcharge,
        },
        select: { id: true },
      }),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.user.deleteMany({});
    });

    const salarie = (
      await auth.createUser({ tenantId: TENANT_A, email: 'salarie@a.tn', password: MOT_DE_PASSE })
    ).id;
    cookieSalarie = `hrp_session=${(await auth.ouvrirSession(salarie)).token}`;

    await runWithTenant(TENANT_A, async () => {
      const site = async (code: string, nom: string) =>
        (
          await prisma.db.site.create({
            data: {
              tenantId: TENANT_A,
              code,
              name: nom,
              country: 'TN',
              city: nom,
              timeZone: 'Africa/Tunis',
            },
            select: { id: true },
          })
        ).id;
      const departement = async (code: string, nom: string) =>
        (
          await prisma.db.department.create({
            data: { tenantId: TENANT_A, code, name: nom },
            select: { id: true },
          })
        ).id;

      socle = {
        siteId: await site('TUNIS', 'Tunis'),
        autreSiteId: await site('SFAX', 'Sfax'),
        produitId: await departement('PROD', 'Produit'),
        techId: await departement('TECH', 'Technique'),
      };
    });

    chefId = (
      await creer({
        employeeNumber: 'M-001',
        firstName: 'Sami',
        lastName: 'Trabelsi',
        workEmail: 'sami@a.tn',
        jobTitle: 'Responsable',
      })
    ).id;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 / TST-005 — filtres combinés
  // -------------------------------------------------------------------------

  // CA-ORG-01 de la documentation produit : deux cents dossiers, deux filtres, un compteur exact.
  describe('CA-1 — département ET manager, compteur exact — CA-ORG-01', () => {
    beforeEach(async () => {
      // Deux cents dossiers répartis : seuls ceux qui cumulent les deux
      // critères doivent sortir.
      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.createMany({
          data: Array.from({ length: 200 }, (_, index) => ({
            tenantId: TENANT_A,
            employeeNumber: `E-${String(index).padStart(4, '0')}`,
            firstName: `Prénom${index}`,
            lastName: `Nom${index}`,
            workEmail: `e${index}@a.tn`,
            jobTitle: index % 2 === 0 ? 'Développeuse' : 'Analyste',
            departmentId: index % 4 === 0 ? socle.produitId : socle.techId,
            siteId: socle.siteId,
            status: 'ACTIVE' as const,
            hireDate: new Date('2026-03-01T00:00:00.000Z'),
            managerId: index % 2 === 0 ? chefId : null,
          })),
        }),
      );
    });

    it('croise département et manager, et compte juste', async () => {
      const page = (
        await tableau(`?departementId=${socle.produitId}&managerId=${chefId}&pageSize=10`)
      ).body as Paginated<FicheOrganigramme>;

      // Un index sur quatre est dans Produit ; un sur deux a le manager. Les
      // multiples de quatre cumulent les deux : cinquante.
      expect(page.total).toBe(50);
      expect(page.items).toHaveLength(10);
      expect(page.items.every((ligne) => ligne.departementId === socle.produitId)).toBe(true);
      expect(page.items.every((ligne) => ligne.managerId === chefId)).toBe(true);
    });

    it('retire un filtre sans toucher aux autres (CA-2)', async () => {
      const sansManager = (await tableau(`?departementId=${socle.produitId}`))
        .body as Paginated<FicheOrganigramme>;

      expect(sansManager.total).toBe(50);
    });

    it('filtre par poste, en sous-chaîne', async () => {
      const page = (await tableau('?poste=analys')).body as Paginated<FicheOrganigramme>;
      expect(page.total).toBe(100);
    });

    it('nomme le manager plutôt que de rendre un identifiant seul', async () => {
      const page = (await tableau(`?managerId=${chefId}&pageSize=1`))
        .body as Paginated<FicheOrganigramme>;

      expect(page.items[0]?.managerNom).toBe('Sami Trabelsi');
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — les partis
  // -------------------------------------------------------------------------

  describe('CA-3 — les partis sont masqués, et retrouvables', () => {
    beforeEach(async () => {
      await creer({
        employeeNumber: 'E-900',
        workEmail: 'parti@a.tn',
        lastName: 'Parti',
        status: 'LEFT',
        departureDate: new Date('2026-06-30T00:00:00.000Z'),
      });
    });

    it('ne les montre pas par défaut', async () => {
      const page = (await tableau()).body as Paginated<FicheOrganigramme>;

      expect(page.items.map((ligne) => ligne.nom)).not.toContain('Parti');
    });

    it('les montre quand le statut est demandé', async () => {
      const page = (await tableau('?statut=LEFT')).body as Paginated<FicheOrganigramme>;

      expect(page.total).toBe(1);
      expect(page.items[0]?.statut).toBe('LEFT');
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — le tri
  // -------------------------------------------------------------------------

  describe('CA-4 — le tri', () => {
    it('trie par colonne, dans les deux sens', async () => {
      await creer({ employeeNumber: 'E-100', workEmail: 'a@a.tn', lastName: 'Abidi' });

      const croissant = (await tableau('?tri=nom&sens=asc')).body as Paginated<FicheOrganigramme>;
      const decroissant = (await tableau('?tri=nom&sens=desc'))
        .body as Paginated<FicheOrganigramme>;

      expect(croissant.items[0]?.nom).toBe('Abidi');
      expect(decroissant.items[0]?.nom).toBe('Trabelsi');
    });

    it('refuse une colonne de tri hors de la liste close', async () => {
      // La valeur vient d'un paramètre d'URL : une colonne libre serait une
      // injection.
      await tableau('?tri=salaire').expect(422);
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — la projection
  // -------------------------------------------------------------------------

  describe('CA-6 — la structure, et rien de personnel', () => {
    it('s’ouvre à un salarié sans rôle explicite', async () => {
      // Sa permission d'organigramme est accordée en portée `propre` : sous
      // portée, il ne verrait que lui-même — et il n'a pas de dossier.
      const page = (await tableau()).body as Paginated<FicheOrganigramme>;
      expect(page.total).toBeGreaterThan(0);
    });

    it('ne rend que les champs de structure', async () => {
      const page = (await tableau('?pageSize=1')).body as Paginated<FicheOrganigramme>;

      expect(Object.keys(page.items[0] ?? {}).sort()).toEqual([
        'departementId',
        'emailPro',
        'id',
        'managerId',
        'managerNom',
        'nom',
        'poste',
        'prenom',
        'siteId',
        'statut',
      ]);
      const corps = JSON.stringify(page);
      expect(corps).not.toContain('+216 20 111 111');
      expect(corps).not.toContain('Oliviers');
      // Ni matricule : la vue sert à lire l'organisation, pas à ouvrir un
      // dossier.
      expect(corps).not.toContain('M-001');
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — la performance
  // -------------------------------------------------------------------------

  describe('CA-5 — première page sous 500 ms sur 1 000 dossiers', () => {
    it('répond dans le budget', async () => {
      for (let lot = 0; lot < 5; lot += 1) {
        await runWithTenant(TENANT_A, () =>
          prisma.db.employee.createMany({
            data: Array.from({ length: 200 }, (_, rang) => {
              const index = lot * 200 + rang;
              return {
                tenantId: TENANT_A,
                employeeNumber: `P-${String(index).padStart(5, '0')}`,
                firstName: `Prénom${index}`,
                lastName: `Nom${index}`,
                workEmail: `perf${index}@a.tn`,
                jobTitle: 'Développeuse',
                departmentId: socle.techId,
                siteId: socle.siteId,
                status: 'ACTIVE' as const,
                hireDate: new Date('2026-03-01T00:00:00.000Z'),
                managerId: chefId,
              };
            }),
          }),
        );
      }

      const debut = Date.now();
      const reponse = await tableau('?pageSize=25');
      const duree = Date.now() - debut;

      expect(reponse.status).toBe(200);
      expect((reponse.body as Paginated<FicheOrganigramme>).total).toBe(1001);
      expect(duree).toBeLessThan(500);
    }, 60_000);
  });
});
