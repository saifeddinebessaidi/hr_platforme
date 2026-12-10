import { Test } from '@nestjs/testing';
import { PERMISSIONS, ROLES } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { flushAuditEvents } from '../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Export CSV de l'annuaire (HRP-042).
 *
 * Ce qui s'éprouve ici est ce que l'export **sort de la plateforme**, et ce
 * qu'il en laisse comme trace. Les deux ne se vérifient qu'ici : la sélection
 * des colonnes est pure et testée sans base, mais le fichier produit, le refus
 * journalisé (`TST-027`) et le flux, eux, passent par la garde et par
 * PostgreSQL.
 */
describe('Export de l’annuaire', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh: string;
  let cookieSalarie: string;
  let socle: { siteId: string; autreSiteId: string; departementId: string };

  const exporter = (cookie: string, parametres = '') =>
    request(app.getHttpServer())
      .get(url(`/annuaire/export${parametres}`))
      .set('Cookie', cookie);

  /**
   * Lecture du journal, **après avoir attendu les écritures détachées**.
   *
   * Un refus sur permission sensible est consigné hors de la requête
   * (`HRP-042`) : la réponse HTTP revient avant que la ligne soit posée.
   * Sans cette attente, l'assertion court contre une écriture non terminée et
   * le test ne tombe qu'une fois sur deux — ce qu'`HRP-100` (`CA-7`) interdit
   * de laisser en place.
   *
   * L'attente vit **ici et non sur chaque appel** : posée aux points d'appel,
   * elle aurait fini par manquer à celui qu'on ajoute ensuite. Elle vaut
   * surtout pour les assertions **négatives** — « aucune entrée » est vrai de
   * toute écriture pas encore arrivée, donc un oubli y passerait au vert sans
   * jamais se signaler.
   */
  const journalDe = async (action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({ where: { action }, orderBy: { occurredAt: 'asc' } }),
    );
  };

  const accorder = async (role: string, permission: string): Promise<void> => {
    await runWithTenant(TENANT_A, async () => {
      const ligne = await prisma.db.role.findFirst({ where: { code: role } });
      await prisma.db.rolePermission.create({
        data: { tenantId: TENANT_A, roleId: ligne!.id, permissionCode: permission },
      });
    });
  };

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
    attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    // Avant les comptes : le journal porte une clé étrangère vers l'acteur,
    // et un refus consigné au test précédent retiendrait son utilisateur.
    await viderLeJournalDAudit(prisma);
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employeeSalary.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.rolePermission.deleteMany({});
      await prisma.db.role.deleteMany({});
    });
    // Purgé **une seconde fois**, juste avant les comptes : l'écriture d'audit
    // d'un refus est détachée (`suivreEcritureAudit`), et celle du test
    // précédent peut atterrir après la première purge. Sa clé étrangère
    // retiendrait alors l'utilisateur qu'on s'apprête à supprimer.
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.user.deleteMany({});
    });
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
    const rh = await compte('rh@a.tn');
    const salarie = await compte('salarie@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);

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

      socle = {
        siteId: await site('TUNIS', 'Tunis'),
        autreSiteId: await site('SFAX', 'Sfax'),
        departementId: (
          await prisma.db.department.create({
            data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
            select: { id: true },
          })
        ).id,
      };
    });

    cookieRh = `hrp_session=${(await auth.ouvrirSession(rh)).token}`;
    cookieSalarie = `hrp_session=${(await auth.ouvrirSession(salarie)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 / TST-027
  // -------------------------------------------------------------------------

  describe('CA-1 — un refus est consigné (TST-027)', () => {
    it('répond 403 et laisse une entrée au journal', async () => {
      const refus = await exporter(cookieSalarie);

      expect(refus.status).toBe(403);

      const journal = await journalDe('acces_refuse');
      expect(journal).toHaveLength(1);
      expect(journal[0]).toMatchObject({
        tenantId: TENANT_A,
        resourceType: 'endpoint',
        resourceId: 'GET /api/v1/annuaire/export',
      });
      expect(journal[0]?.reason).toContain(PERMISSIONS.EMPLOYES_ANNUAIRE_EXPORTER);
    });

    it('ne consigne pas un refus sur une permission ordinaire', async () => {
      // Sinon le journal que `HRP-027` donne à lire au client se remplirait
      // d'incidents d'exploitation.
      await request(app.getHttpServer())
        .get(url('/champs-personnalises'))
        .set('Cookie', cookieSalarie)
        .expect(403);

      expect(await journalDe('acces_refuse')).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 / CA-6 — le fichier
  // -------------------------------------------------------------------------

  describe('CA-6 — un fichier lisible par un tableur francophone', () => {
    it('ouvre par la marque d’ordre d’octets et sépare par des points-virgules', async () => {
      await creer({ employeeNumber: 'E-001', firstName: 'Benoît' });

      const reponse = await exporter(cookieRh);

      expect(reponse.status).toBe(200);
      expect(reponse.headers['content-type']).toContain('text/csv');
      expect(reponse.headers['content-disposition']).toContain('annuaire.csv');

      const texte = reponse.text;
      expect(texte.charCodeAt(0)).toBe(0xfeff);
      expect(texte).toContain('"Nom";"Prénom"');
      // L'accent traverse intact : c'est tout l'objet de la marque.
      expect(texte).toContain('"Benoît"');
      expect(texte).toContain('\r\n');
    });

    it('rend les dates au format français', async () => {
      await creer({ employeeNumber: 'E-001' });

      const texte = (await exporter(cookieRh)).text;
      expect(texte).toContain('"01/03/2026"');
    });
  });

  describe('CA-2 — les lignes affichées, dans le même ordre', () => {
    beforeEach(async () => {
      await creer({ employeeNumber: 'E-001', lastName: 'Ben Salah' });
      await creer({
        employeeNumber: 'E-002',
        workEmail: 'c@a.tn',
        lastName: 'Chaabane',
        siteId: socle.autreSiteId,
      });
      await creer({ employeeNumber: 'E-003', workEmail: 'a@a.tn', lastName: 'Abidi' });
    });

    const noms = (texte: string): string[] =>
      texte
        .split('\r\n')
        .slice(1)
        .filter((ligne) => ligne.length > 0)
        .map((ligne) => (ligne.split(';')[0] ?? '').replaceAll('"', ''));

    it('applique les mêmes filtres que la liste', async () => {
      const texte = (await exporter(cookieRh, `?siteId=${socle.siteId}`)).text;

      expect(noms(texte)).toEqual(['Abidi', 'Ben Salah']);
    });

    it('applique le même tri', async () => {
      const texte = (await exporter(cookieRh, '?tri=nom&sens=desc')).text;

      expect(noms(texte)).toEqual(['Chaabane', 'Ben Salah', 'Abidi']);
    });

    it('n’exporte pas les partis', async () => {
      await creer({
        employeeNumber: 'E-004',
        workEmail: 'p@a.tn',
        lastName: 'Zouari',
        status: 'LEFT',
        departureDate: new Date('2026-06-30T00:00:00.000Z'),
      });

      expect(noms((await exporter(cookieRh)).text)).not.toContain('Zouari');
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — le salaire
  // -------------------------------------------------------------------------

  describe('CA-3 — aucune colonne de salaire sans la permission', () => {
    beforeEach(async () => {
      const employe = await creer({ employeeNumber: 'E-001' });
      await runWithTenant(TENANT_A, () =>
        prisma.db.employeeSalary.create({
          data: {
            tenantId: TENANT_A,
            employeeId: employe.id,
            amount: '2500.00',
            currency: 'TND',
            effectiveFrom: new Date('2026-03-01T00:00:00.000Z'),
          },
        }),
      );
    });

    it('n’écrit ni l’en-tête ni le montant au responsable RH ordinaire', async () => {
      const texte = (await exporter(cookieRh)).text;

      expect(texte).not.toContain('Salaire');
      expect(texte).not.toContain('2500');
    });

    it('les écrit au porteur de la permission', async () => {
      await accorder(ROLES.HR_MANAGER, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);

      const texte = (await exporter(cookieRh)).text;

      expect(texte).toContain('"Salaire"');
      expect(texte).toContain('"2500.00"');
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — la trace d'un export réussi
  // -------------------------------------------------------------------------

  describe('CA-4 — l’export réussi est consigné', () => {
    it('consigne l’acteur, le nombre de lignes, les colonnes et les filtres', async () => {
      await creer({ employeeNumber: 'E-001' });
      await creer({ employeeNumber: 'E-002', workEmail: 'b@a.tn', siteId: socle.autreSiteId });
      await viderLeJournalDAudit(prisma);

      await exporter(cookieRh, `?siteId=${socle.siteId}&recherche=amina`).expect(200);

      const journal = await journalDe('exporter');
      expect(journal).toHaveLength(1);
      expect(journal[0]?.resourceType).toBe('annuaire');
      expect(journal[0]?.actorUserId).not.toBeNull();

      const apres = journal[0]?.after as Record<string, unknown>;
      expect(apres['lignes']).toBe(1);
      expect(apres['siteId']).toBe(socle.siteId);
      expect(apres['recherche']).toBe('amina');
      expect(apres['colonnes']).toContain('emailPro');
      // Les colonnes consignées sont celles réellement écrites : c'est ce qui
      // permet de répondre, six mois plus tard, à « ce fichier contenait-il
      // les salaires ? ».
      expect(apres['colonnes']).not.toContain('salaire');
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — le flux
  // -------------------------------------------------------------------------

  describe('CA-5 — 5 000 lignes en moins de 10 secondes', () => {
    it('produit le fichier dans le budget', async () => {
      // Par lots de mille : un `createMany` de cinq mille lignes est découpé
      // en plusieurs requêtes concurrentes sur une même connexion, ce que le
      // pilote `pg` signale comme une dépréciation. C'est un détail
      // d'amorçage, pas un comportement du produit.
      for (let lot = 0; lot < 5; lot += 1) {
        await runWithTenant(TENANT_A, () =>
          prisma.db.employee.createMany({
            data: Array.from({ length: 1000 }, (_, rang) => {
              const index = lot * 1000 + rang;
              return {
                tenantId: TENANT_A,
                employeeNumber: `P-${String(index).padStart(5, '0')}`,
                firstName: `Prénom${index}`,
                lastName: `Nom${index}`,
                workEmail: `perf${index}@a.tn`,
                jobTitle: 'Développeuse',
                departmentId: socle.departementId,
                siteId: socle.siteId,
                status: 'ACTIVE' as const,
                hireDate: new Date('2026-03-01T00:00:00.000Z'),
              };
            }),
          }),
        );
      }

      const debut = Date.now();
      const reponse = await exporter(cookieRh);
      const duree = Date.now() - debut;

      expect(reponse.status).toBe(200);
      // 5 000 lignes, plus l'en-tête, plus la ligne vide finale.
      expect(reponse.text.split('\r\n').filter((ligne) => ligne.length > 0)).toHaveLength(5001);
      expect(duree).toBeLessThan(10_000);

      const journal = await journalDe('exporter');
      expect((journal[0]?.after as Record<string, unknown>)['lignes']).toBe(5000);
    }, 30_000);
  });
});
