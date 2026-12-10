import { Test } from '@nestjs/testing';
import {
  ROLES,
  TACHE_DESACTIVATION_COMPTE,
  type ChecklistFiche,
  type ModeleChecklistFiche,
  type TacheFiche,
} from '@hrp/shared';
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
import {
  TENANT_A,
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';
import { ChecklistsWorker } from './checklists.worker';
import { DepartsWorker } from './departs.worker';
import { EmployesService } from './employes.service';

/**
 * Checklists d'intégration et de départ (HRP-055, écran `EMP-LIF-001`).
 *
 * Ce qui s'éprouve ici n'est pas l'affichage mais la **résolution** et le
 * **droit de cocher** : qui reçoit quelle tâche, et qui peut la solder. Le
 * reste — calcul d'échéance, choix du titulaire — est éprouvé sans base dans
 * `checklist.schema.test.ts`.
 */
describe('Checklists d’intégration et de départ', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let employes: EmployesService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh: string;
  let cookieManager: string;
  let cookieSalarie: string;
  let socle: { siteId: string; departementId: string };
  /** Dossiers des comptes : c'est eux que la résolution de rôle désigne. */
  let rhEmployeId: string;
  let managerEmployeId: string;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  const checklists = (employeId: string, cookieUtilise: string) =>
    request(app.getHttpServer())
      .get(url(`/employes/${employeId}/checklists`))
      .set('Cookie', cookieUtilise);

  const journalDe = (resourceType: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({ where: { resourceType }, orderBy: { occurredAt: 'asc' } }),
    );

  /** Crée un dossier **par le service** : c'est lui qui instancie (`CA-1`). */
  const embaucher = async (
    matricule: string,
    surcharge: Record<string, unknown> = {},
  ): Promise<string> =>
    runWithTenant(TENANT_A, async () => {
      const fiche = await employes.creer({
        matricule,
        prenom: 'Arrivant',
        nom: matricule,
        emailPro: `${matricule.toLowerCase()}@a.tn`,
        poste: 'Développeuse',
        departementId: socle.departementId,
        siteId: socle.siteId,
        dateEmbauche: '2026-04-01',
        ...surcharge,
      });
      return fiche.id;
    });

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);
    employes = module.get(EmployesService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.notification.deleteMany({});
      await prisma.db.checklistTask.deleteMany({});
      await prisma.db.checklist.deleteMany({});
      await prisma.db.checklistTemplateTask.deleteMany({});
      await prisma.db.checklistTemplate.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.rolePermission.deleteMany({});
      await prisma.db.role.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const creerCompte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    const rhUserId = await creerCompte('rh@a.tn');
    const managerUserId = await creerCompte('manager@a.tn');
    const salarieUserId = await creerCompte('salarie@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rhUserId, ROLES.HR_MANAGER);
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
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });
      socle = { siteId: site.id, departementId: departement.id };

      // Les dossiers des comptes : la résolution rôle → personne désigne un
      // **dossier**, pas un compte, et sans dossier elle ne trouverait rien.
      const creerDossier = async (matricule: string, userId: string, nom: string) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Compte',
              lastName: nom,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Poste',
              departmentId: departement.id,
              siteId: site.id,
              status: 'ACTIVE',
              hireDate: new Date('2026-01-01T00:00:00.000Z'),
              userId,
            },
            select: { id: true },
          })
        ).id;

      rhEmployeId = await creerDossier('RH-1', rhUserId, 'Rh');
      managerEmployeId = await creerDossier('MGR-1', managerUserId, 'Manager');
      await creerDossier('SAL-1', salarieUserId, 'Salarie');
    });

    cookieRh = await cookie(rhUserId);
    cookieManager = await cookie(managerUserId);
    cookieSalarie = await cookie(salarieUserId);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 et CA-2 — instanciation et résolution
  // -------------------------------------------------------------------------

  describe('CA-1 — la checklist d’intégration s’instancie à la création', () => {
    it('la crée depuis le modèle, échéances calculées', async () => {
      const employeId = await embaucher('E-100');

      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const integration = corps.find((ligne) => ligne.type === 'INTEGRATION');

      expect(integration).toBeDefined();
      expect(integration?.statut).toBe('EN_COURS');
      expect(integration?.dateReference).toBe('2026-04-01');
      expect(integration?.taches.length).toBeGreaterThan(0);
      // Le modèle par défaut prévoit « trois jours avant l'arrivée ».
      expect(integration?.taches.map((tache) => tache.echeance)).toContain('2026-03-29');
      // Et « trente jours après ».
      expect(integration?.taches.map((tache) => tache.echeance)).toContain('2026-05-01');
    });

    it('n’en crée pas une seconde quand la fiche est réenregistrée', async () => {
      const employeId = await embaucher('E-101');
      await runWithTenant(TENANT_A, () => employes.modifier(employeId, { poste: 'Autre' }));

      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      expect(corps.filter((ligne) => ligne.type === 'INTEGRATION')).toHaveLength(1);
    });

    it('consigne l’instanciation au journal', async () => {
      await embaucher('E-102');

      const entrees = await journalDe('checklist');
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.action).toBe('creer');
    });
  });

  describe('CA-2 — le rôle se résout en personne', () => {
    it('attribue au manager direct, pas à un manager quelconque', async () => {
      const employeId = await embaucher('E-110', { managerId: managerEmployeId });

      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const taches = corps[0]?.taches ?? [];
      const duManager = taches.filter((tache) => tache.roleOrigine === ROLES.MANAGER);

      expect(duManager.length).toBeGreaterThan(0);
      for (const tache of duManager) expect(tache.responsableId).toBe(managerEmployeId);
    });

    it('attribue au responsable RH les tâches de son rôle', async () => {
      const employeId = await embaucher('E-111');

      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const duRh = (corps[0]?.taches ?? []).filter(
        (tache) => tache.roleOrigine === ROLES.HR_MANAGER,
      );

      expect(duRh.length).toBeGreaterThan(0);
      for (const tache of duRh) expect(tache.responsableId).toBe(rhEmployeId);
    });

    it('laisse la tâche sans responsable plutôt que de choisir au hasard', async () => {
      // Aucun compte ne porte le rôle Administrateur : la tâche « préparer le
      // poste de travail » du modèle par défaut reste visible et non
      // attribuée. La faire disparaître laisserait croire qu'elle n'était pas
      // nécessaire.
      const employeId = await embaucher('E-112');

      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const orpheline = (corps[0]?.taches ?? []).find(
        (tache) => tache.roleOrigine === ROLES.TENANT_ADMIN,
      );

      expect(orpheline).toBeDefined();
      expect(orpheline?.responsableId).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — le départ
  // -------------------------------------------------------------------------

  describe('CA-4 — la date de départ ouvre la checklist de départ', () => {
    it('l’instancie, avec la désactivation du compte en tâche automatique', async () => {
      const employeId = await embaucher('E-120');
      await runWithTenant(TENANT_A, () =>
        employes.changerStatut(employeId, { statut: 'NOTICE', dateSortie: '2026-06-30' }),
      );

      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const depart = corps.find((ligne) => ligne.type === 'DEPART');

      expect(depart).toBeDefined();
      expect(depart?.dateReference).toBe('2026-06-30');

      const automatique = depart?.taches.find((tache) => tache.automatique);
      expect(automatique?.libelle).toBe(TACHE_DESACTIVATION_COMPTE);
      // Personne ne la coche : ce serait affirmer un fait qui n'a pas eu lieu.
      expect(automatique?.cochable).toBe(false);
      expect(automatique?.echeance).toBe('2026-06-30');
    });

    it('la tâche des départs la coche le jour venu, et clôt la checklist', async () => {
      const employeId = await embaucher('E-121');
      await runWithTenant(TENANT_A, () =>
        employes.changerStatut(employeId, { statut: 'NOTICE', dateSortie: '2026-06-30' }),
      );

      // Toutes les autres tâches sont soldées : il ne reste que l'automatique.
      await runWithoutTenant('solde (test)', () =>
        prisma.db.checklistTask.updateMany({
          where: { automatic: false },
          data: { status: 'FAITE', completedAt: new Date() },
        }),
      );

      await app.get(DepartsWorker).traiterLesDepartsEchus(new Date('2026-07-01T06:00:00.000Z'));

      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const depart = corps.find((ligne) => ligne.type === 'DEPART');

      expect(depart?.taches.find((tache) => tache.automatique)?.statut).toBe('FAITE');
      expect(depart?.statut).toBe('TERMINEE');
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — qui coche
  // -------------------------------------------------------------------------

  describe('CA-5 — chacun voit tout, ne coche que les siennes', () => {
    const cocher = (tacheId: string, cookieUtilise: string, faite = true) =>
      request(app.getHttpServer())
        .patch(url(`/checklists/taches/${tacheId}`))
        .set('Cookie', cookieUtilise)
        .send({ faite });

    it('le responsable coche la sienne', async () => {
      const employeId = await embaucher('E-130', { managerId: managerEmployeId });
      const corps = (await checklists(employeId, cookieManager).expect(200))
        .body as ChecklistFiche[];
      const sienne = (corps[0]?.taches ?? []).find(
        (tache) => tache.responsableId === managerEmployeId,
      );
      expect(sienne).toBeDefined();

      const apres = (await cocher(sienne?.id ?? '', cookieManager).expect(200)).body as TacheFiche;
      expect(apres.statut).toBe('FAITE');
      expect(apres.faiteLe).not.toBeNull();
    });

    it('un autre reçoit 403 sur la tâche du voisin, pas 404', async () => {
      const employeId = await embaucher('E-131', { managerId: managerEmployeId });
      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const duManager = (corps[0]?.taches ?? []).find(
        (tache) => tache.responsableId === managerEmployeId,
      );

      // 403 et non 404 : la tâche existe et l'appelant la voit. « Ce n'est pas
      // la vôtre » n'est pas « cela n'existe pas ».
      await cocher(duManager?.id ?? '', cookieSalarie).expect(403);
    });

    it('les RH soldent une tâche dont le responsable n’a pas été résolu', async () => {
      const employeId = await embaucher('E-132');
      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const orpheline = (corps[0]?.taches ?? []).find((tache) => tache.responsableId === null);
      expect(orpheline).toBeDefined();

      await cocher(orpheline?.id ?? '', cookieRh).expect(200);
    });

    it('personne ne coche une tâche automatique, RH compris', async () => {
      const employeId = await embaucher('E-133');
      await runWithTenant(TENANT_A, () =>
        employes.changerStatut(employeId, { statut: 'NOTICE', dateSortie: '2026-06-30' }),
      );

      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const automatique = corps.flatMap((ligne) => ligne.taches).find((tache) => tache.automatique);

      await cocher(automatique?.id ?? '', cookieRh).expect(403);
    });

    it('consigne le cochage au journal', async () => {
      const employeId = await embaucher('E-134');
      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const tache = (corps[0]?.taches ?? [])[0];

      await cocher(tache?.id ?? '', cookieRh).expect(200);

      const entrees = await journalDe('tache_checklist');
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.after).toMatchObject({ statut: 'FAITE' });
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — la clôture
  // -------------------------------------------------------------------------

  describe('CA-6 — la dernière tâche cochée avertit les RH', () => {
    it('clôt la checklist et notifie', async () => {
      const employeId = await embaucher('E-140');
      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const taches = corps[0]?.taches ?? [];

      for (const tache of taches) {
        await request(app.getHttpServer())
          .patch(url(`/checklists/taches/${tache.id}`))
          .set('Cookie', cookieRh)
          .send({ faite: true })
          .expect(200);
      }

      const apres = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      expect(apres[0]?.statut).toBe('TERMINEE');
      expect(apres[0]?.termineeLe).not.toBeNull();

      const notifications = await runWithoutTenant('lecture (test)', () =>
        prisma.db.notification.findMany({ where: { type: 'employes.checklist.terminee' } }),
      );
      expect(notifications.length).toBeGreaterThan(0);
    });

    it('rouvre la checklist si une tâche est décochée', async () => {
      const employeId = await embaucher('E-141');
      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      const taches = corps[0]?.taches ?? [];

      for (const tache of taches) {
        await request(app.getHttpServer())
          .patch(url(`/checklists/taches/${tache.id}`))
          .set('Cookie', cookieRh)
          .send({ faite: true });
      }
      await request(app.getHttpServer())
        .patch(url(`/checklists/taches/${taches[0]?.id ?? ''}`))
        .set('Cookie', cookieRh)
        .send({ faite: false })
        .expect(200);

      const apres = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      expect(apres[0]?.statut).toBe('EN_COURS');
      expect(apres[0]?.termineeLe).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — les retards
  // -------------------------------------------------------------------------

  describe('CA-3 — une tâche échue rappelle son responsable', () => {
    it('la marque en retard et notifie, une fois', async () => {
      const employeId = await embaucher('E-150', { managerId: managerEmployeId });

      // Toutes les échéances dans le passé.
      await runWithoutTenant('échéances (test)', () =>
        prisma.db.checklistTask.updateMany({
          where: {},
          data: { dueDate: new Date('2026-01-01T00:00:00.000Z') },
        }),
      );

      const rapport = await app
        .get(ChecklistsWorker)
        .rappelerLesTachesEchues(new Date('2026-02-01T06:00:00.000Z'));

      expect(rapport.examinees).toBeGreaterThan(0);
      expect(rapport.rappels).toBeGreaterThan(0);

      const notifications = await runWithoutTenant('lecture (test)', () =>
        prisma.db.notification.findMany({ where: { type: 'employes.checklist.tache_en_retard' } }),
      );
      const avant = notifications.length;

      // Rejouée, la tâche ne duplique rien : l'index partiel des
      // notifications absorbe le second passage (`HRP-028`).
      await app.get(ChecklistsWorker).rappelerLesTachesEchues(new Date('2026-02-02T06:00:00.000Z'));
      const apres = await runWithoutTenant('lecture (test)', () =>
        prisma.db.notification.findMany({ where: { type: 'employes.checklist.tache_en_retard' } }),
      );
      expect(apres).toHaveLength(avant);

      // L'écran, lui, le dérive — jamais stocké.
      const corps = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      expect((corps[0]?.taches ?? []).every((tache) => tache.enRetard)).toBe(true);
    });

    it('ne rappelle pas une tâche automatique : personne ne peut la cocher', async () => {
      const employeId = await embaucher('E-151');
      await runWithTenant(TENANT_A, () =>
        employes.changerStatut(employeId, { statut: 'NOTICE', dateSortie: '2026-05-05' }),
      );
      await runWithoutTenant('solde (test)', () =>
        prisma.db.checklistTask.updateMany({
          where: { automatic: false },
          data: { status: 'FAITE', completedAt: new Date() },
        }),
      );

      const rapport = await app
        .get(ChecklistsWorker)
        .rappelerLesTachesEchues(new Date('2026-02-01T06:00:00.000Z'));

      expect(rapport.examinees).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Mes tâches, et le modèle
  // -------------------------------------------------------------------------

  describe('/moi/taches', () => {
    it('ne rend que les miennes, sans identifiant d’employé en paramètre', async () => {
      await embaucher('E-160', { managerId: managerEmployeId });

      const miennes = (
        await request(app.getHttpServer())
          .get(url('/moi/taches'))
          .set('Cookie', cookieManager)
          .expect(200)
      ).body as TacheFiche[];

      expect(miennes.length).toBeGreaterThan(0);
      for (const tache of miennes) expect(tache.responsableId).toBe(managerEmployeId);

      const autres = (
        await request(app.getHttpServer())
          .get(url('/moi/taches'))
          .set('Cookie', cookieSalarie)
          .expect(200)
      ).body as TacheFiche[];
      expect(autres).toEqual([]);
    });
  });

  describe('le modèle', () => {
    it('se lit, se réécrit en entier, et n’est pas configurable sans le droit', async () => {
      const avant = (
        await request(app.getHttpServer())
          .get(url('/checklists/modeles/INTEGRATION'))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as ModeleChecklistFiche;
      expect(avant.taches.length).toBeGreaterThan(0);

      const apres = (
        await request(app.getHttpServer())
          .put(url('/checklists/modeles/INTEGRATION'))
          .set('Cookie', cookieRh)
          .send({
            taches: [{ libelle: 'Remettre le badge', role: ROLES.MANAGER, decalageJours: 0 }],
          })
          .expect(200)
      ).body as ModeleChecklistFiche;
      expect(apres.taches).toHaveLength(1);

      // Le manager lit, il ne configure pas (`HRP-018`).
      await request(app.getHttpServer())
        .put(url('/checklists/modeles/INTEGRATION'))
        .set('Cookie', cookieManager)
        .send({ taches: [] })
        .expect(403);
    });

    it('refuse une tâche sans responsable, et un rôle hors de la liste close', async () => {
      await request(app.getHttpServer())
        .put(url('/checklists/modeles/INTEGRATION'))
        .set('Cookie', cookieRh)
        .send({ taches: [{ libelle: 'Orpheline', decalageJours: 0 }] })
        .expect(422);

      await request(app.getHttpServer())
        .put(url('/checklists/modeles/INTEGRATION'))
        .set('Cookie', cookieRh)
        .send({ taches: [{ libelle: 'x', role: ROLES.AUDITOR, decalageJours: 0 }] })
        .expect(422);
    });

    it('le modèle réécrit ne touche pas aux checklists déjà instanciées', async () => {
      const employeId = await embaucher('E-170');
      const avant = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];

      await request(app.getHttpServer())
        .put(url('/checklists/modeles/INTEGRATION'))
        .set('Cookie', cookieRh)
        .send({ taches: [{ libelle: 'Tout autre chose', role: ROLES.MANAGER, decalageJours: 99 }] })
        .expect(200);

      const apres = (await checklists(employeId, cookieRh).expect(200)).body as ChecklistFiche[];
      expect(apres[0]?.taches).toHaveLength(avant[0]?.taches.length ?? 0);
      expect(apres[0]?.taches.map((tache) => tache.libelle)).toEqual(
        avant[0]?.taches.map((tache) => tache.libelle),
      );
    });
  });

  describe('autorisation', () => {
    it('refuse la lecture sans la permission', async () => {
      const employeId = await embaucher('E-180');

      // Le salarié ordinaire n'a pas `employes.checklist.consulter`.
      await checklists(employeId, cookieSalarie).expect(403);
    });

    it('répond 404 hors portée, jamais une liste vide (HRP-017)', async () => {
      // Le manager est porté sur son équipe directe : le dossier d'un
      // collègue qu'il n'encadre pas n'existe pas pour lui. Une liste vide
      // laisserait croire que la checklist n'a pas été créée.
      const horsEquipe = await embaucher('E-190');

      await checklists(horsEquipe, cookieManager).expect(404);

      const sien = await embaucher('E-191', { managerId: managerEmployeId });
      await checklists(sien, cookieManager).expect(200);
    });

    it('répond 404 sur un dossier inexistant, jamais une liste vide', async () => {
      await checklists('01930000-0000-7000-8000-00000000f00d', cookieRh).expect(404);
    });

    it('refuse la configuration au salarié', async () => {
      await request(app.getHttpServer())
        .get(url('/checklists/modeles/INTEGRATION'))
        .set('Cookie', cookieSalarie)
        .expect(403);
    });
  });
});
