import { Test } from '@nestjs/testing';
import { PERMISSIONS, ROLES, type EntreeHistoriqueAffichee } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { EffetsWorker } from './effets.worker';
import {
  TENANT_A,
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';
import { avecApprobation } from '../../test/changements';

/**
 * Historique professionnel (HRP-043).
 *
 * Trois choses ne s'éprouvent qu'ici : que l'historique se construit **tout
 * seul** depuis la modification de la fiche (`CA-1`), qu'un effet différé
 * n'est **pas appliqué** avant son terme (`CA-2`), et que la table refuse la
 * réécriture — la règle vit dans un déclencheur, pas dans le service.
 */
describe('Historique professionnel', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let effets: EffetsWorker;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh: string;
  let cookieManager: string;
  let cookieApprobateur: string;
  let managerUserId: string;

  let socle: { siteId: string; departementId: string; autreDepId: string; gradeId: string };
  let employeId: string;
  let chefId: string;

  const jour = (decalage: number): string => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + decalage);
    return date.toISOString().slice(0, 10);
  };

  // Quatre yeux : la demande est approuvée par un second compte RH.
  const modifier = (corps: Record<string, unknown>, cookie = cookieRh) =>
    avecApprobation(
      app,
      request(app.getHttpServer())
        .patch(url(`/employes/${employeId}`))
        .set('Cookie', cookie)
        .send(corps),
      () => cookieApprobateur,
    );

  const lireHistorique = (cookie = cookieRh, id = employeId) =>
    request(app.getHttpServer())
      .get(url(`/employes/${id}/historique`))
      .set('Cookie', cookie);

  const fiche = async (): Promise<Record<string, unknown>> =>
    (
      await request(app.getHttpServer())
        .get(url(`/employes/${employeId}`))
        .set('Cookie', cookieRh)
    ).body.employe as Record<string, unknown>;

  const creerDossier = (surcharge: Record<string, unknown>) =>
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
    effets = module.get(EffetsWorker);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employeeSalary.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.grade.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.rolePermission.deleteMany({});
      await prisma.db.role.deleteMany({});
      await prisma.db.user.deleteMany({});
    });
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
    const rh = await compte('rh@a.tn');
    const approbateur = await compte('rh2@a.tn');
    managerUserId = await compte('manager@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(approbateur, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(managerUserId, ROLES.MANAGER);

      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Siège',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
        },
        select: { id: true },
      });
      const dep = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });
      const autreDep = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'RH', name: 'Ressources humaines' },
        select: { id: true },
      });
      const grade = await prisma.db.grade.create({
        data: { tenantId: TENANT_A, code: 'G2', name: 'Senior', level: 2 },
        select: { id: true },
      });
      socle = {
        siteId: site.id,
        departementId: dep.id,
        autreDepId: autreDep.id,
        gradeId: grade.id,
      };
    });

    chefId = (
      await creerDossier({
        employeeNumber: 'M-001',
        firstName: 'Sami',
        lastName: 'Trabelsi',
        workEmail: 'sami@a.tn',
        jobTitle: 'Responsable',
        userId: managerUserId,
      })
    ).id;
    employeId = (await creerDossier({ employeeNumber: 'E-001', managerId: chefId })).id;

    cookieRh = `hrp_session=${(await auth.ouvrirSession(rh)).token}`;
    cookieApprobateur = `hrp_session=${(await auth.ouvrirSession(approbateur)).token}`;
    cookieManager = `hrp_session=${(await auth.ouvrirSession(managerUserId)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — génération automatique
  // -------------------------------------------------------------------------

  describe('CA-1 — l’historique se construit tout seul', () => {
    it('consigne un changement de poste avec ses deux valeurs et son acteur', async () => {
      await modifier({ poste: 'Ingénieure' }).expect(200);

      const entrees = (await lireHistorique()).body as EntreeHistoriqueAffichee[];
      expect(entrees).toHaveLength(1);
      expect(entrees[0]).toMatchObject({
        type: 'POSTE',
        avant: 'Développeuse',
        apres: 'Ingénieure',
        dateEffet: jour(0),
        applique: true,
      });
      expect(entrees[0]?.acteurUserId).not.toBeNull();
    });

    it('consigne les libellés, non les identifiants', async () => {
      await modifier({ departementId: socle.autreDepId }).expect(200);

      // L'historique se relit des années plus tard, quand le département a pu
      // être renommé : la valeur du jour y est figée.
      const entrees = (await lireHistorique()).body as EntreeHistoriqueAffichee[];
      expect(entrees[0]).toMatchObject({
        type: 'DEPARTEMENT',
        avant: 'Technique',
        apres: 'Ressources humaines',
      });
    });

    it('ne consigne rien pour un champ non structurant', async () => {
      // Une correction d'orthographe n'est pas un événement de carrière : elle
      // reste au journal d'audit, qui enregistre tout.
      await modifier({ prenom: 'Aminata' }).expect(200);

      expect((await lireHistorique()).body).toHaveLength(0);
    });

    it('consigne plusieurs changements d’une même requête, séparément', async () => {
      await modifier({ poste: 'Ingénieure', gradeId: socle.gradeId }).expect(200);

      const types = ((await lireHistorique()).body as EntreeHistoriqueAffichee[]).map(
        (entree) => entree.type,
      );
      expect(types.sort()).toEqual(['GRADE', 'POSTE']);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — effet différé
  // -------------------------------------------------------------------------

  describe('CA-2 — une date d’effet future n’est pas appliquée', () => {
    it('inscrit le changement à venir sans toucher à la fiche', async () => {
      await modifier({ poste: 'Ingénieure', dateEffet: jour(30), motif: 'promotion' }).expect(200);

      const entrees = (await lireHistorique()).body as EntreeHistoriqueAffichee[];
      expect(entrees[0]).toMatchObject({
        type: 'POSTE',
        apres: 'Ingénieure',
        applique: false,
        motif: 'promotion',
        dureeJours: null,
      });

      // La fiche porte encore l'ancien poste : un organigramme qui annoncerait
      // un poste non occupé ferait assigner des tâches à qui n'est pas en place.
      expect((await fiche())['poste']).toBe('Développeuse');
    });

    it('applique tout de suite ce qui n’est pas structurant', async () => {
      // Faire attendre une correction de prénom avec une promotion obligerait
      // à choisir entre repousser l'une et avancer l'autre.
      await modifier({ poste: 'Ingénieure', prenom: 'Aminata', dateEffet: jour(30) }).expect(200);

      const courante = await fiche();
      expect(courante['prenom']).toBe('Aminata');
      expect(courante['poste']).toBe('Développeuse');
    });

    it('porte le changement sur la fiche à l’échéance', async () => {
      await modifier({ poste: 'Ingénieure', dateEffet: jour(2) }).expect(200);

      // Rien le jour même…
      const rienEncore = await effets.appliquerLesEffetsEchus(new Date());
      expect(rienEncore.appliquees).toBe(0);
      expect((await fiche())['poste']).toBe('Développeuse');

      // …et tout à l'échéance.
      const date = new Date();
      date.setUTCDate(date.getUTCDate() + 2);
      const rapport = await effets.appliquerLesEffetsEchus(date);

      expect(rapport.appliquees).toBe(1);
      expect((await fiche())['poste']).toBe('Ingénieure');
      expect(((await lireHistorique()).body as EntreeHistoriqueAffichee[])[0]?.applique).toBe(true);
    });

    it('rattrape un retard et ne rejoue pas ce qui est fait', async () => {
      await modifier({ departementId: socle.autreDepId, dateEffet: jour(1) }).expect(200);

      const tard = new Date();
      tard.setUTCDate(tard.getUTCDate() + 10);

      // Dix jours d'arrêt se rattrapent en une passe (`HRP-038` pose la même
      // règle pour les départs).
      expect((await effets.appliquerLesEffetsEchus(tard)).appliquees).toBe(1);
      // Et une seconde passe ne fait rien : l'entrée appliquée sort de la
      // sélection, sans qu'aucun drapeau n'ait à être tenu.
      expect((await effets.appliquerLesEffetsEchus(tard)).examinees).toBe(0);

      expect((await fiche())['departementId']).toBe(socle.autreDepId);
    });

    it('n’applique jamais une entrée corrigée', async () => {
      await modifier({ poste: 'Ingénieure', dateEffet: jour(1) }).expect(200);
      const entree = ((await lireHistorique()).body as EntreeHistoriqueAffichee[])[0];

      await request(app.getHttpServer())
        .patch(url(`/employes/${employeId}/historique/${entree?.id}`))
        .set('Cookie', cookieRh)
        .send({ motif: 'promotion annulée' })
        .expect(200);

      const tard = new Date();
      tard.setUTCDate(tard.getUTCDate() + 5);
      expect((await effets.appliquerLesEffetsEchus(tard)).examinees).toBe(0);
      expect((await fiche())['poste']).toBe('Développeuse');
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — le salaire
  // -------------------------------------------------------------------------

  describe('CA-4 — un manager ne voit pas les entrées de salaire', () => {
    beforeEach(async () => {
      await runWithTenant(TENANT_A, async () => {
        const role = await prisma.db.role.findFirst({ where: { code: ROLES.HR_MANAGER } });
        await prisma.db.rolePermission.createMany({
          data: [PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER, PERMISSIONS.EMPLOYES_SALAIRE_MODIFIER].map(
            (permission) => ({
              tenantId: TENANT_A,
              roleId: role!.id,
              permissionCode: permission,
            }),
          ),
        });
      });

      await request(app.getHttpServer())
        .put(url(`/employes/${employeId}/salaire`))
        .set('Cookie', cookieRh)
        .send({ montant: '2500.00', devise: 'TND', effetAu: jour(0) })
        .expect(200);
      await modifier({ poste: 'Ingénieure' }).expect(200);
    });

    it('les retire de la réponse, sans retirer les mobilités', async () => {
      const vuParManager = (await lireHistorique(cookieManager)).body as EntreeHistoriqueAffichee[];

      expect(vuParManager.map((entree) => entree.type)).toEqual(['POSTE']);
      // **Retirées, pas masquées** : « salaire modifié le 3 mars » dirait déjà
      // qu'il y a eu une augmentation.
      expect(JSON.stringify(vuParManager)).not.toContain('2500');
    });

    it('les rend au porteur de la permission', async () => {
      const vuParRh = (await lireHistorique()).body as EntreeHistoriqueAffichee[];

      expect(vuParRh.map((entree) => entree.type).sort()).toEqual(['POSTE', 'SALAIRE']);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — la correction
  // -------------------------------------------------------------------------

  describe('CA-5 — une entrée se corrige, elle ne se supprime pas', () => {
    const corriger = (id: string, motif = 'erreur de saisie') =>
      request(app.getHttpServer())
        .patch(url(`/employes/${employeId}/historique/${id}`))
        .set('Cookie', cookieRh)
        .send({ motif });

    it('la barre en la conservant', async () => {
      await modifier({ poste: 'Ingénieure' }).expect(200);
      const entree = ((await lireHistorique()).body as EntreeHistoriqueAffichee[])[0];

      await corriger(entree?.id ?? '').expect(200);

      const apres = ((await lireHistorique()).body as EntreeHistoriqueAffichee[])[0];
      expect(apres).toMatchObject({ corrigee: true, motifCorrection: 'erreur de saisie' });
      // Elle reste : un trou dans un parcours ne s'explique pas.
      expect(apres?.apres).toBe('Ingénieure');
    });

    it('refuse une seconde correction', async () => {
      await modifier({ poste: 'Ingénieure' }).expect(200);
      const entree = ((await lireHistorique()).body as EntreeHistoriqueAffichee[])[0];

      await corriger(entree?.id ?? '').expect(200);
      await corriger(entree?.id ?? '', 'encore').expect(409);
    });

    it('refuse en base la suppression d’une entrée', async () => {
      await modifier({ poste: 'Ingénieure' }).expect(200);

      // La règle vit dans un déclencheur : elle ne dépend pas du service, et
      // un `DELETE` écrit un soir de reprise de données se heurte à elle.
      await expect(
        runWithTenant(TENANT_A, () => prisma.db.employeeHistory.deleteMany({})),
      ).rejects.toThrow(/ajout seul/);
    });
  });
});
