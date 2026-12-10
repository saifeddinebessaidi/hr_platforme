import { Test } from '@nestjs/testing';
import type { FicheAnnuaire, Paginated } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants, viderLHistorique } from '../../test/db';

/**
 * Annuaire des employés (HRP-041).
 *
 * Trois choses ne s'éprouvent qu'ici, parce qu'elles vivent dans la base ou
 * dans la garde, jamais dans une fonction pure :
 *
 *  • la **recherche insensible aux accents** (`CA-3`), portée par le
 *    déclencheur et l'index trigramme ;
 *  • la **levée de portée** — un salarié ordinaire voit toute l'entreprise,
 *    alors que son rôle est accordé en portée `propre` ;
 *  • la **projection** (`CA-2`), vérifiée champ par champ sur la réponse.
 */
describe('Annuaire des employés', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie: string;
  let socle: { siteId: string; autreSiteId: string; departementId: string; autreDepId: string };

  const annuaire = (parametres = '') =>
    request(app.getHttpServer())
      .get(url(`/annuaire${parametres}`))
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
          departmentId: socle.departementId,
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
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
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
        departementId: await departement('TECH', 'Technique'),
        autreDepId: await departement('RH', 'Ressources humaines'),
      };
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Ouverture — le salarié ordinaire voit l'entreprise
  // -------------------------------------------------------------------------

  it('s’ouvre à un salarié sans aucun rôle explicite', async () => {
    await creer({ employeeNumber: 'E-001' });
    await creer({ employeeNumber: 'E-002', workEmail: 'sami@a.tn', firstName: 'Sami' });

    const reponse = await annuaire();
    const page = reponse.body as Paginated<FicheAnnuaire>;

    // Son rôle implicite est accordé en portée `propre` : sous portée, il ne
    // verrait que lui-même — et il n'a même pas de dossier.
    expect(reponse.status).toBe(200);
    expect(page.total).toBe(2);
  });

  it('ne franchit pas la frontière d’entreprise', async () => {
    await creer({ employeeNumber: 'E-001' });
    await runWithTenant(TENANT_B, () =>
      prisma.db.employee.create({
        data: {
          tenantId: TENANT_B,
          employeeNumber: 'B-001',
          firstName: 'Intruse',
          lastName: 'De B',
          workEmail: 'intruse@b.tn',
          jobTitle: 'Poste de B',
          departmentId: socle.departementId,
          siteId: socle.siteId,
          status: 'ACTIVE',
          hireDate: new Date('2026-03-01T00:00:00.000Z'),
        },
      }),
    );

    // La portée est levée, l'isolation ne l'est pas (`HRP-011`).
    const page = (await annuaire()).body as Paginated<FicheAnnuaire>;
    expect(page.items.map((ligne) => ligne.nom)).toEqual(['Ben Salah']);
  });

  // -------------------------------------------------------------------------
  // CA-1 — filtres combinés et compteur
  // -------------------------------------------------------------------------

  describe('CA-1 — filtres combinés, compteur exact', () => {
    beforeEach(async () => {
      await creer({ employeeNumber: 'E-001' });
      await creer({
        employeeNumber: 'E-002',
        workEmail: 'b@a.tn',
        siteId: socle.autreSiteId,
      });
      await creer({
        employeeNumber: 'E-003',
        workEmail: 'c@a.tn',
        departmentId: socle.autreDepId,
      });
    });

    it('croise département et site', async () => {
      const page = (await annuaire(`?departementId=${socle.departementId}&siteId=${socle.siteId}`))
        .body as Paginated<FicheAnnuaire>;

      expect(page.items).toHaveLength(1);
      // Le compteur sort du **même** `where` que la page : sans cela, l'écart
      // ne se voit qu'une fois l'utilisateur au téléphone.
      expect(page.total).toBe(1);
    });

    it('rend un compteur qui dépasse la page', async () => {
      const page = (await annuaire('?pageSize=2')).body as Paginated<FicheAnnuaire>;

      expect(page.items).toHaveLength(2);
      expect(page.total).toBe(3);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — la projection
  // -------------------------------------------------------------------------

  describe('CA-2 — ni coordonnées personnelles, ni salaire, ni statut', () => {
    it('ne rend que les champs de contact professionnel', async () => {
      await creer({ employeeNumber: 'E-001' });

      const page = (await annuaire()).body as Paginated<FicheAnnuaire>;
      const ligne = page.items[0] as FicheAnnuaire;

      expect(Object.keys(ligne).sort()).toEqual([
        'departementId',
        'emailPro',
        'id',
        'managerId',
        'nom',
        'poste',
        'prenom',
        'siteId',
      ]);
      // Champ par champ, parce que c'est ce que le critère demande.
      const corps = JSON.stringify(page);
      expect(corps).not.toContain('+216 20 111 111');
      expect(corps).not.toContain('Oliviers');
      expect(corps).not.toContain('ACTIVE');
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — accents et casse
  // -------------------------------------------------------------------------

  describe('CA-3 — recherche insensible à la casse et aux accents', () => {
    beforeEach(async () => {
      await creer({ employeeNumber: 'E-001', firstName: 'Benoît', lastName: 'Léger' });
    });

    const trouve = async (terme: string): Promise<number> =>
      ((await annuaire(`?recherche=${encodeURIComponent(terme)}`)).body as Paginated<FicheAnnuaire>)
        .total;

    it('trouve un nom accentué saisi sans accents', async () => {
      await expect(trouve('benoit')).resolves.toBe(1);
      await expect(trouve('leger')).resolves.toBe(1);
    });

    it('trouve un nom saisi avec accents et casse différente', async () => {
      await expect(trouve('BENOÎT')).resolves.toBe(1);
    });

    it('cherche aussi dans le poste et le matricule', async () => {
      await expect(trouve('développeuse')).resolves.toBe(1);
      await expect(trouve('e-001')).resolves.toBe(1);
    });

    it('cherche en sous-chaîne, pas seulement en préfixe', async () => {
      await expect(trouve('noi')).resolves.toBe(1);
    });

    it('ne rend rien sur un terme absent', async () => {
      await expect(trouve('zzz')).resolves.toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — les partis
  // -------------------------------------------------------------------------

  describe('CA-4 — les partis ne figurent pas à l’annuaire', () => {
    it('les écarte, et n’offre aucun moyen de les rappeler', async () => {
      await creer({ employeeNumber: 'E-001' });
      await creer({
        employeeNumber: 'E-002',
        workEmail: 'parti@a.tn',
        lastName: 'Parti',
        status: 'LEFT',
        departureDate: new Date('2026-06-30T00:00:00.000Z'),
      });

      const page = (await annuaire()).body as Paginated<FicheAnnuaire>;
      expect(page.total).toBe(1);

      // Même en demandant le statut : le filtre n'existe pas (`CA-2`).
      const force = (await annuaire('?statut=LEFT')).body as Paginated<FicheAnnuaire>;
      expect(force.total).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — performance
  // -------------------------------------------------------------------------

  describe('CA-5 — première page sous 500 ms sur 1 000 dossiers', () => {
    it('répond dans le budget', async () => {
      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.createMany({
          data: Array.from({ length: 1000 }, (_, index) => ({
            tenantId: TENANT_A,
            employeeNumber: `P-${String(index).padStart(4, '0')}`,
            firstName: `Prénom${index}`,
            lastName: `Nom${index}`,
            workEmail: `perf${index}@a.tn`,
            jobTitle: 'Développeuse',
            departmentId: socle.departementId,
            siteId: socle.siteId,
            status: 'ACTIVE' as const,
            hireDate: new Date('2026-03-01T00:00:00.000Z'),
          })),
        }),
      );

      const debut = Date.now();
      const reponse = await annuaire('?pageSize=25');
      const duree = Date.now() - debut;

      expect(reponse.status).toBe(200);
      expect((reponse.body as Paginated<FicheAnnuaire>).total).toBe(1000);
      // Mesure de bout en bout — HTTP, garde, requête, comptage. Le budget du
      // critère porte sur ce que l'utilisateur attend, pas sur le SQL seul.
      expect(duree).toBeLessThan(500);
    });
  });
});
