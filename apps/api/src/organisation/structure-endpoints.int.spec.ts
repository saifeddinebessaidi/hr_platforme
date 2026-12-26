import { Test } from '@nestjs/testing';
import {
  PERMISSIONS,
  ROLES,
  type DepartementFiche,
  type GradeFiche,
  type SiteFiche,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { HierarchyService } from '../authz/hierarchy.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Endpoints de la structure de l'entreprise (HRP-034, écran `CFG-SET-001`).
 *
 * Ce qui se vérifie ici et nulle part ailleurs : **lire n'est pas
 * configurer**. L'écran s'ouvre en lecture seule à un Responsable RH (`CA-4`),
 * et ce n'est pas l'affichage qui le garantit — c'est le 403 que renvoie
 * l'API à la première écriture. Masquer n'est jamais protéger (`HRP-031`).
 */
describe('Structure de l’entreprise — endpoints', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let administrateur: string;
  let responsableRh: string;
  let salarie: string;
  let etranger: string;

  let cookieAdmin: string;
  let cookieRh: string;
  let cookieSalarie: string;
  let cookieEtranger: string;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  const SITE = {
    code: 'TUNIS',
    nom: 'Siège de Tunis',
    pays: 'TN',
    ville: 'Tunis',
    fuseau: 'Africa/Tunis',
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      // La table employé n'arrive qu'avec `HRP-036` : aucune ressource portée
      // par un employé n'est touchée ici, la structure relève de la permission
      // et non du périmètre de données.
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.department.updateMany({ where: {}, data: { parentId: null } });
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.grade.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    const creer = async (email: string, tenantId: string) =>
      (await auth.createUser({ tenantId, email, password: MOT_DE_PASSE })).id;

    administrateur = await creer('admin@a.tn', TENANT_A);
    responsableRh = await creer('rh@a.tn', TENANT_A);
    salarie = await creer('salarie@a.tn', TENANT_A);
    etranger = await creer('admin@b.tn', TENANT_B);

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(administrateur, ROLES.TENANT_ADMIN);
      await attributions.assignSystemRole(responsableRh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(salarie, ROLES.EMPLOYEE);
    });
    await runWithTenant(TENANT_B, () =>
      attributions.assignSystemRole(etranger, ROLES.TENANT_ADMIN),
    );

    cookieAdmin = await cookie(administrateur);
    cookieRh = await cookie(responsableRh);
    cookieSalarie = await cookie(salarie);
    cookieEtranger = await cookie(etranger);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  const creerSite = (cookieUtilise = cookieAdmin, corps: Record<string, unknown> = SITE) =>
    request(app.getHttpServer()).post(url('/sites')).set('Cookie', cookieUtilise).send(corps);

  const creerDepartement = (corps: Record<string, unknown>, cookieUtilise = cookieAdmin) =>
    request(app.getHttpServer())
      .post(url('/departements'))
      .set('Cookie', cookieUtilise)
      .send(corps);

  const creerGrade = (corps: Record<string, unknown>, cookieUtilise = cookieAdmin) =>
    request(app.getHttpServer()).post(url('/grades')).set('Cookie', cookieUtilise).send(corps);

  // -------------------------------------------------------------------------
  // CA-4 — lecture seule
  // -------------------------------------------------------------------------

  describe('CA-4 — lire n’est pas configurer', () => {
    it('laisse un Responsable RH lire les trois onglets', async () => {
      await creerSite();
      await creerDepartement({ code: 'DIR', nom: 'Direction' });
      await creerGrade({ code: 'G1', nom: 'Junior', niveau: 1 });

      for (const ressource of ['/sites', '/departements', '/grades']) {
        const reponse = await request(app.getHttpServer())
          .get(url(ressource))
          .set('Cookie', cookieRh);

        expect(reponse.status).toBe(200);
        expect(reponse.body).toHaveLength(1);
      }
    });

    it('refuse au Responsable RH toute écriture', async () => {
      const site = (await creerSite()).body as SiteFiche;

      await expect(creerSite(cookieRh, { ...SITE, code: 'SFAX' })).resolves.toMatchObject({
        status: 403,
      });

      const modification = await request(app.getHttpServer())
        .patch(url(`/sites/${site.id}`))
        .set('Cookie', cookieRh)
        .send({ nom: 'Autre nom' });
      expect(modification.status).toBe(403);

      const archivage = await request(app.getHttpServer())
        .patch(url(`/sites/${site.id}/statut`))
        .set('Cookie', cookieRh)
        .send({ statut: 'ARCHIVED' });
      expect(archivage.status).toBe(403);

      const suppression = await request(app.getHttpServer())
        .delete(url(`/sites/${site.id}`))
        .set('Cookie', cookieRh);
      expect(suppression.status).toBe(403);

      // Le refus n'a rien changé : c'est ce qui distingue un écran en lecture
      // seule d'un écran dont les boutons sont simplement cachés.
      const relu = await request(app.getHttpServer()).get(url('/sites')).set('Cookie', cookieRh);
      expect(relu.body).toEqual([expect.objectContaining({ nom: SITE.nom, statut: 'ACTIVE' })]);
    });

    it('refuse à un salarié jusqu’à la lecture', async () => {
      for (const ressource of ['/sites', '/departements', '/grades']) {
        const reponse = await request(app.getHttpServer())
          .get(url(ressource))
          .set('Cookie', cookieSalarie);
        expect(reponse.status).toBe(403);
      }
    });

    it('refuse une session absente', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/sites'));
      expect(reponse.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------------
  // Isolation
  // -------------------------------------------------------------------------

  describe('isolation entre entreprises', () => {
    it('ne montre à une entreprise que sa propre structure', async () => {
      await creerSite();

      const voisine = await request(app.getHttpServer())
        .get(url('/sites'))
        .set('Cookie', cookieEtranger);

      expect(voisine.status).toBe(200);
      expect(voisine.body).toEqual([]);
    });

    it('répond 404 — et non 403 — sur une ligne d’une autre entreprise', async () => {
      const site = (await creerSite()).body as SiteFiche;

      const reponse = await request(app.getHttpServer())
        .patch(url(`/sites/${site.id}`))
        .set('Cookie', cookieEtranger)
        .send({ nom: 'Chez le voisin' });

      expect(reponse.status).toBe(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-1, CA-2, CA-3 — l'arbre, l'archivage et son avertissement
  // -------------------------------------------------------------------------

  describe('départements', () => {
    it('rend une liste plate portant le parent, de quoi monter l’arbre — CA-1', async () => {
      const direction = (await creerDepartement({ code: 'DIR', nom: 'Direction' }))
        .body as DepartementFiche;
      const enfant = (
        await creerDepartement({ code: 'TECH', nom: 'Technique', parentId: direction.id })
      ).body as DepartementFiche;

      expect(enfant.parentId).toBe(direction.id);

      const liste = await request(app.getHttpServer())
        .get(url('/departements'))
        .set('Cookie', cookieAdmin);

      expect(liste.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: direction.id, parentId: null }),
          expect.objectContaining({ id: enfant.id, parentId: direction.id }),
        ]),
      );
    });

    it('refuse une boucle avec un code que l’écran sait traduire — CA-1', async () => {
      const direction = (await creerDepartement({ code: 'DIR', nom: 'Direction' }))
        .body as DepartementFiche;
      const enfant = (
        await creerDepartement({ code: 'TECH', nom: 'Technique', parentId: direction.id })
      ).body as DepartementFiche;

      const reponse = await request(app.getHttpServer())
        .patch(url(`/departements/${direction.id}`))
        .set('Cookie', cookieAdmin)
        .send({ parentId: enfant.id });

      expect(reponse.status).toBe(409);
      expect(reponse.body).toMatchObject({
        details: [{ field: 'parentId', rule: 'departement-boucle' }],
      });
    });

    it('masque les archivés par défaut et les rend sur demande — CA-2', async () => {
      const departement = (await creerDepartement({ code: 'DIR', nom: 'Direction' }))
        .body as DepartementFiche;

      await request(app.getHttpServer())
        .patch(url(`/departements/${departement.id}/statut`))
        .set('Cookie', cookieAdmin)
        .send({ statut: 'ARCHIVED' })
        .expect(200);

      const pardefaut = await request(app.getHttpServer())
        .get(url('/departements'))
        .set('Cookie', cookieAdmin);
      expect(pardefaut.body).toEqual([]);

      const avecArchives = await request(app.getHttpServer())
        .get(url('/departements?inclureArchives=true'))
        .set('Cookie', cookieAdmin);
      expect(avecArchives.body).toEqual([
        expect.objectContaining({ id: departement.id, statut: 'ARCHIVED' }),
      ]);
    });

    it('annonce ce que le département porte avant de l’archiver — CA-3', async () => {
      const direction = (await creerDepartement({ code: 'DIR', nom: 'Direction' }))
        .body as DepartementFiche;
      await creerDepartement({ code: 'TECH', nom: 'Technique', parentId: direction.id });

      const reponse = await request(app.getHttpServer())
        .get(url(`/departements/${direction.id}/effectif`))
        .set('Cookie', cookieRh);

      expect(reponse.status).toBe(200);
      // Aucun employé tant que `HRP-036` n'existe pas ; la branche, elle, est
      // déjà comptée.
      expect(reponse.body).toEqual({ employes: 0, equipes: 0, sousDepartements: 1 });
    });
  });

  // -------------------------------------------------------------------------
  // Fourchette salariale : lecture restreinte
  // -------------------------------------------------------------------------

  describe('fourchette salariale d’un grade', () => {
    /**
     * Aucun rôle ne détient `employes.salaire.consulter` par défaut
     * (`HRP-018`, moindre privilège) : l'administrateur lui-même ne voit donc
     * pas la fourchette. C'est le comportement voulu — le droit s'accorde
     * explicitement, il ne se déduit pas de celui de configurer la structure.
     */
    it('masque la fourchette à qui n’a pas le droit de lire un salaire', async () => {
      const creation = await creerGrade({
        code: 'G4',
        nom: 'Senior',
        niveau: 4,
        salaireMin: '2500.00',
        salaireMax: '4200.00',
      });

      expect(creation.status).toBe(201);
      expect(creation.body).toMatchObject({ salaireMin: null, salaireMax: null });

      const liste = await request(app.getHttpServer())
        .get(url('/grades'))
        .set('Cookie', cookieAdmin);
      expect(liste.body).toEqual([expect.objectContaining({ salaireMin: null, salaireMax: null })]);
    });

    it('n’écrit pas une fourchette envoyée sans le droit de la lire', async () => {
      const grade = (
        await creerGrade({ code: 'G4', nom: 'Senior', niveau: 4, salaireMin: '2500.00' })
      ).body as GradeFiche;

      const enBase = await runWithTenant(TENANT_A, () =>
        prisma.db.grade.findFirst({ where: { id: grade.id }, select: { salaryMin: true } }),
      );

      expect(enBase?.salaryMin).toBeNull();
    });

    it('rend la fourchette au porteur de la permission salaire', async () => {
      await creerGrade({ code: 'G4', nom: 'Senior', niveau: 4 });

      await runWithTenant(TENANT_A, async () => {
        const role = await prisma.db.role.findFirst({ where: { code: ROLES.TENANT_ADMIN } });
        await prisma.db.rolePermission.create({
          data: {
            tenantId: TENANT_A,
            roleId: role!.id,
            permissionCode: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
          },
        });
      });

      const grades = await request(app.getHttpServer())
        .get(url('/grades'))
        .set('Cookie', cookieAdmin);
      const grade = (grades.body as GradeFiche[])[0]!;

      const modifie = await request(app.getHttpServer())
        .patch(url(`/grades/${grade.id}`))
        .set('Cookie', cookieAdmin)
        .send({ salaireMin: '2500.00', salaireMax: '4200.00' });

      expect(modifie.status).toBe(200);
      expect(modifie.body).toMatchObject({ salaireMin: '2500.00', salaireMax: '4200.00' });
    });
  });

  // -------------------------------------------------------------------------
  // Sites et grades
  // -------------------------------------------------------------------------

  describe('sites et grades', () => {
    it('refuse un fuseau inconnu — CA-4 de HRP-033', async () => {
      const reponse = await creerSite(cookieAdmin, { ...SITE, fuseau: 'Mars/Olympus' });

      expect(reponse.status).toBe(422);
      expect(reponse.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    });

    it('supprime un site que personne ne cite', async () => {
      const site = (await creerSite()).body as SiteFiche;

      await request(app.getHttpServer())
        .delete(url(`/sites/${site.id}`))
        .set('Cookie', cookieAdmin)
        .expect(204);

      const liste = await request(app.getHttpServer())
        .get(url('/sites?inclureArchives=true'))
        .set('Cookie', cookieAdmin);
      expect(liste.body).toEqual([]);
    });
  });
});
