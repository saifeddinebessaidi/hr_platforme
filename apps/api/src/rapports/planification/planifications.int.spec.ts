import { Test } from '@nestjs/testing';
import {
  NOTIFICATION_TYPES,
  REFUS_PLANIFICATION,
  ROLES,
  decalerDeJours,
  periodeCouverte,
  prochaineEcheance,
  type DestinataireEligible,
  type EnvoiRapportOuvert,
  type PlanificationRapportVue,
  type PlanificationsRapport,
  type ReglePlanification,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { AuthService } from '../../auth/auth.service';
import { PermissionCatalogService } from '../../authz/permission-catalog.service';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { RolesService } from '../../authz/roles.service';
import { API_PREFIX } from '../../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { flushAuditEvents } from '../../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../../common/tenant/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../../test/db';
import { IndicateursService } from '../indicateurs.service';
import { RapportsPlanifiesWorker } from './rapports-planifies.worker';

/**
 * Rapports planifiés (`HRP-129`, `EXI-REP-04`), par l'API et par la tâche.
 *
 * Les planifications se créent par le **contrôleur**, cookie compris ; la
 * tâche est appelée directement avec une horloge fournie (`executer(date)`).
 * Aucun courriel ne part : on lit les lignes de `email_message`, la file que
 * le travailleur de courriel viderait.
 *
 * **L'échéance est calculée et non écrite en dur** : une planification naît
 * avec `starts_on` = aujourd'hui, et la première échéance éligible est donc
 * la prochaine à partir d'aujourd'hui — une date fixe ferait passer la suite
 * un mois et échouer le suivant.
 *
 * Population (dix dossiers) : l'entreprise passe le seuil de
 * ré-identification, l'équipe du manager (trois personnes) et le
 * département Juridique (deux personnes) ne le passent pas.
 */
describe('HRP-129 — rapports planifiés', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let worker: RapportsPlanifiesWorker;
  let indicateurs: IndicateursService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  const MENSUELLE: ReglePlanification = { periodicite: 'MENSUELLE', jourExecution: 1 };
  const AUJOURDHUI = new Date().toISOString().slice(0, 10);
  const ECHEANCE = prochaineEcheance(MENSUELLE, AUJOURDHUI);
  const PERIODE = periodeCouverte(MENSUELLE, ECHEANCE);
  /** L'horloge de la tâche, à `heures` après 8 h le jour de l'échéance. */
  const le = (heures = 0) =>
    new Date(new Date(`${ECHEANCE}T08:00:00.000Z`).getTime() + heures * 60 * 60 * 1000);

  let cookieAdmin = '';
  let cookieRh = '';
  let cookieManager = '';
  let cookieAuditeur = '';

  let compteAdmin = '';
  let compteRh = '';
  let compteManager = '';
  let compteAuditeur = '';
  let compteSalarie = '';
  let compteInactif = '';
  let comptePartant = '';
  let compteCreateurPartant = '';
  let compteAutreEntreprise = '';

  let produit = '';
  let juridique = '';
  let site = '';

  let s1 = '';
  let envoiRh = '';
  let envoiManager = '';

  const planification = (corps: object) => ({
    indicateur: 'effectif',
    periodicite: 'MENSUELLE',
    jourExecution: 1,
    format: 'LIEN',
    ...corps,
  });

  const creer = (cookie: string, corps: object, attendu = 201) =>
    request(app.getHttpServer())
      .post(url('/rapports/planifications'))
      .set('Cookie', cookie)
      .send(planification(corps))
      .expect(attendu);

  const creerId = async (cookie: string, corps: object): Promise<string> =>
    ((await creer(cookie, corps)).body as PlanificationRapportVue).id;

  const etat = (cookie: string, id: string, active: boolean, attendu = 201) =>
    request(app.getHttpServer())
      .post(url(`/rapports/planifications/${id}/etat`))
      .set('Cookie', cookie)
      .send({ active })
      .expect(attendu);

  const lister = async (cookie = cookieRh): Promise<PlanificationsRapport> =>
    (
      await request(app.getHttpServer())
        .get(url('/rapports/planifications'))
        .set('Cookie', cookie)
        .expect(200)
    ).body as PlanificationsRapport;

  const vueDe = async (id: string) =>
    (await lister()).planifications.find((ligne) => ligne.id === id);

  const politique = (cookie: string, autorisees: boolean, attendu = 200) =>
    request(app.getHttpServer())
      .put(url('/rapports/planifications/politique'))
      .set('Cookie', cookie)
      .send({ autorisees })
      .expect(attendu);

  const envoisDe = (scheduleId: string) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.reportDelivery.findMany({
        where: { run: { scheduleId } },
        orderBy: { createdAt: 'asc' },
      }),
    );

  const envoiDe = async (scheduleId: string, userId: string) => {
    const envoi = (await envoisDe(scheduleId)).find((e) => e.recipientUserId === userId);
    if (!envoi) throw new Error('envoi introuvable (test)');
    return envoi;
  };

  const notifications = (type: string, recipientUserId?: string) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.notification.findMany({
        where: { type, ...(recipientUserId ? { recipientUserId } : {}) },
        orderBy: { createdAt: 'asc' },
      }),
    );

  const courriels = (recipient: string) =>
    runWithoutTenant('lecture de la file de courriels (test)', () =>
      prisma.db.emailMessage.findMany({
        where: { tenantId: TENANT_A, recipient },
        orderBy: { createdAt: 'asc' },
      }),
    );

  const journal = async (action: string, ressource: string, resourceId?: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: {
          tenantId: TENANT_A,
          action,
          resourceType: ressource,
          ...(resourceId ? { resourceId } : {}),
        },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  const couper = (userId: string) =>
    runWithoutTenant('compte coupé (test)', () =>
      prisma.db.user.update({ where: { id: userId }, data: { status: 'DISABLED' } }),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    worker = module.get(RapportsPlanifiesWorker);
    indicateurs = module.get(IndicateursService);
    const auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());

    const compte = async (email: string, role: string, tenantId = TENANT_A) => {
      const id = (await auth.createUser({ tenantId, email, password: MOT_DE_PASSE })).id;
      await runWithTenant(tenantId, () =>
        attributions.assignSystemRole(id, role, undefined as never, null),
      );
      return id;
    };
    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;

    compteAdmin = await compte('admin@a.tn', ROLES.TENANT_ADMIN);
    compteRh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    compteManager = await compte('manager@a.tn', ROLES.MANAGER);
    compteAuditeur = await compte('auditeur@a.tn', ROLES.AUDITOR);
    compteSalarie = await compte('salarie@a.tn', ROLES.EMPLOYEE);
    compteInactif = await compte('inactif@a.tn', ROLES.AUDITOR);
    comptePartant = await compte('partant@a.tn', ROLES.AUDITOR);
    compteCreateurPartant = await compte('createur-partant@a.tn', ROLES.HR_MANAGER);
    compteAutreEntreprise = await compte('rh@b.tn', ROLES.HR_MANAGER, TENANT_B);
    await couper(compteInactif);

    cookieAdmin = await cookie(compteAdmin);
    cookieRh = await cookie(compteRh);
    cookieManager = await cookie(compteManager);
    cookieAuditeur = await cookie(compteAuditeur);

    await runWithTenant(TENANT_A, async () => {
      site = (
        await prisma.db.site.create({
          data: {
            tenantId: TENANT_A,
            code: 'TUNIS',
            name: 'Tunis',
            country: 'TN',
            city: 'Tunis',
            timeZone: 'Africa/Tunis',
          },
          select: { id: true },
        })
      ).id;
      produit = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
          select: { id: true },
        })
      ).id;
      juridique = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'JUR', name: 'Juridique' },
          select: { id: true },
        })
      ).id;

      const dossier = async (
        matricule: string,
        options: { userId?: string; managerId?: string; departmentId?: string } = {},
      ) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: site,
              departmentId: produit,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...options,
            },
            select: { id: true },
          })
        ).id;

      await dossier('RH-001', { userId: compteRh });
      const manager = await dossier('M-001', { userId: compteManager });
      for (const index of [1, 2, 3]) await dossier(`E-00${String(index)}`, { managerId: manager });
      for (const index of [1, 2, 3]) await dossier(`A-00${String(index)}`);
      await dossier('J-001', { departmentId: juridique });
      await dossier('J-002', { departmentId: juridique });
    });
  });

  afterAll(async () => {
    await app.close();
  });

  // -------------------------------------------------------------------------

  describe('la planification (contrôleur)', () => {
    it('CA-4 — les destinataires proposables, avec la porte que chacun empruntera', async () => {
      const proposes = (
        await request(app.getHttpServer())
          .get(url('/rapports/planifications/destinataires'))
          .query({ indicateur: 'effectif' })
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as DestinataireEligible[];
      const porteDe = (userId: string) => proposes.find((p) => p.userId === userId)?.porte;

      expect(porteDe(compteRh)).toBe('RH');
      expect(porteDe(compteAdmin)).toBe('RH');
      expect(porteDe(compteAuditeur)).toBe('RH');
      expect(porteDe(compteManager)).toBe('EQUIPE');
      // Ne lit aucun rapport, ou n'est plus actif, ou n'est pas de la maison.
      expect(porteDe(compteSalarie)).toBeUndefined();
      expect(porteDe(compteInactif)).toBeUndefined();
      expect(porteDe(compteAutreEntreprise)).toBeUndefined();
      // Nommé par son dossier quand il en a un, par son adresse sinon.
      expect(proposes.find((p) => p.userId === compteRh)?.nom).toBe('Témoin RH-001');
      expect(proposes.find((p) => p.userId === compteAdmin)?.nom).toBe('admin@a.tn');

      // La permission propre de l'indicateur s'ajoute à la porte.
      const scores = (
        await request(app.getHttpServer())
          .get(url('/rapports/planifications/destinataires'))
          .query({ indicateur: 'distribution_scores' })
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as DestinataireEligible[];
      expect(scores.some((p) => p.userId === compteManager)).toBe(false);
      expect(scores.some((p) => p.userId === compteRh)).toBe(true);

      // `.strict()` : un sélecteur de plus est refusé.
      await request(app.getHttpServer())
        .get(url('/rapports/planifications/destinataires'))
        .query({ indicateur: 'effectif', role: 'MANAGER' })
        .set('Cookie', cookieRh)
        .expect(422);
    });

    it('CA-4 — une adresse externe est refusée par la forme', async () => {
      const refus = await creer(cookieRh, { destinataires: ['externe@exemple.tn'] }, 422);
      expect(refus.body.details[0]).toMatchObject({
        field: 'destinataires.0',
        rule: REFUS_PLANIFICATION.DESTINATAIRE_EXTERNE,
      });
    });

    it('CA-4 — un compte qui ne lirait pas le rapport est refusé, nommé par son rang', async () => {
      const refus = await creer(
        cookieRh,
        {
          destinataires: [compteRh, compteSalarie, compteInactif, compteAutreEntreprise],
        },
        422,
      );
      expect(refus.body.details).toEqual([
        {
          field: 'destinataires.1',
          rule: REFUS_PLANIFICATION.DESTINATAIRE_NON_ELIGIBLE,
          params: { userId: compteSalarie },
        },
        {
          field: 'destinataires.2',
          rule: REFUS_PLANIFICATION.DESTINATAIRE_NON_ELIGIBLE,
          params: { userId: compteInactif },
        },
        {
          field: 'destinataires.3',
          rule: REFUS_PLANIFICATION.DESTINATAIRE_NON_ELIGIBLE,
          params: { userId: compteAutreEntreprise },
        },
      ]);
    });

    it('un filtre inconnu répond 404 plutôt que d’envoyer un rapport d’entreprise', async () => {
      const inconnu = '01930000-0000-7000-8000-00000000dead';
      await creer(cookieRh, { destinataires: [compteRh], departementId: inconnu }, 404);
      await creer(cookieRh, { destinataires: [compteRh], siteId: inconnu }, 404);
    });

    it('le droit de planifier est une permission à part : ni le manager ni l’auditeur', async () => {
      await creer(cookieManager, { destinataires: [compteManager] }, 403);
      await request(app.getHttpServer())
        .get(url('/rapports/planifications'))
        .set('Cookie', cookieAuditeur)
        .expect(403);
    });

    it('crée une planification, consignée, avec sa prochaine échéance', async () => {
      const vue = (await creer(cookieRh, { destinataires: [compteManager, compteRh] }))
        .body as PlanificationRapportVue;
      s1 = vue.id;

      expect(vue).toMatchObject({
        indicateur: 'effectif',
        libelle: 'Effectif',
        periodicite: 'MENSUELLE',
        jourExecution: 1,
        format: 'LIEN',
        active: true,
        suspension: null,
        dernierPassage: null,
        prochaineEcheance: ECHEANCE,
        createur: { userId: compteRh, nom: 'Témoin RH-001' },
      });
      // Triés par compte, pas par ordre de saisie.
      expect(vue.destinataires.map((d) => d.userId)).toEqual(
        [compteManager, compteRh].sort((a, b) => a.localeCompare(b)),
      );

      const [entree] = await journal(
        AUDIT_ACTIONS.CREER,
        AUDIT_RESOURCES.PLANIFICATION_RAPPORT,
        s1,
      );
      expect(entree?.actorUserId).toBe(compteRh);
      expect(entree?.after).toMatchObject({
        indicateur: 'effectif',
        destinataires: [compteManager, compteRh].sort(),
      });

      const liste = await lister();
      expect(liste.politique).toEqual({ autorisees: false });
      expect(liste.planifications.map((p) => p.id)).toContain(s1);
    });

    it('modifier remplace en entier ; rien de changé, rien de consigné', async () => {
      const corps = planification({ destinataires: [compteRh, compteManager] });
      // Le même jeu, dans un autre ordre : ce n'est pas un changement.
      await request(app.getHttpServer())
        .put(url(`/rapports/planifications/${s1}`))
        .set('Cookie', cookieRh)
        .send(corps)
        .expect(200);
      expect(
        await journal(AUDIT_ACTIONS.MODIFIER, AUDIT_RESOURCES.PLANIFICATION_RAPPORT, s1),
      ).toHaveLength(0);

      const vue = (
        await request(app.getHttpServer())
          .put(url(`/rapports/planifications/${s1}`))
          .set('Cookie', cookieRh)
          .send({ ...corps, destinataires: [compteRh] })
          .expect(200)
      ).body as PlanificationRapportVue;
      expect(vue.destinataires.map((d) => d.userId)).toEqual([compteRh]);

      const [entree] = await journal(
        AUDIT_ACTIONS.MODIFIER,
        AUDIT_RESOURCES.PLANIFICATION_RAPPORT,
        s1,
      );
      expect(entree?.before).toMatchObject({ destinataires: [compteManager, compteRh].sort() });
      expect(entree?.after).toMatchObject({ destinataires: [compteRh] });

      // Et retour aux deux destinataires, pour la suite.
      await request(app.getHttpServer())
        .put(url(`/rapports/planifications/${s1}`))
        .set('Cookie', cookieRh)
        .send(corps)
        .expect(200);
    });

    it('une planification inconnue répond 404', async () => {
      const inconnue = '01930000-0000-7000-8000-00000000beef';
      await request(app.getHttpServer())
        .put(url(`/rapports/planifications/${inconnue}`))
        .set('Cookie', cookieRh)
        .send(planification({ destinataires: [compteRh] }))
        .expect(404);
      await etat(cookieRh, inconnue, false, 404);
    });
  });

  // -------------------------------------------------------------------------

  describe('la tâche — CA-1, CA-2 et l’idempotence', () => {
    it('avant l’échéance, rien n’est dû', async () => {
      // La veille, la dernière échéance atteinte précède la création.
      const veille = new Date(new Date(`${ECHEANCE}T08:00:00.000Z`).getTime() - 86_400_000);
      expect((await worker.executer(veille)).passages).toBe(0);
      expect(await envoisDe(s1)).toHaveLength(0);
    });

    it('CA-1, CA-2 — un envoi par destinataire, calculé sur son périmètre', async () => {
      const rapport = await worker.executer(le());
      expect(rapport).toMatchObject({ passages: 1, envoyes: 2, ecartes: 0, echecs: 0 });

      const rh = await envoiDe(s1, compteRh);
      const manager = await envoiDe(s1, compteManager);
      envoiRh = rh.id;
      envoiManager = manager.id;

      // Les RH lisent l'entreprise, le manager son équipe directe.
      expect(rh).toMatchObject({ status: 'ENVOYE', gate: 'RH', population: 10, attempts: 1 });
      expect(manager).toMatchObject({ status: 'ENVOYE', gate: 'EQUIPE', population: 3 });
      expect(rh.attachment).toBe(false);
      expect(rh.nextAttemptAt).toBeNull();

      // Chaque destinataire reçoit le type de sa porte, avec l'envoi pour ressource.
      const [noteRh] = await notifications(
        NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ENVOI,
        compteRh,
      );
      expect(noteRh).toMatchObject({ resourceId: envoiRh, variables: { rapport: 'Effectif' } });
      const [noteManager] = await notifications(
        NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ENVOI_EQUIPE,
        compteManager,
      );
      expect(noteManager?.resourceId).toBe(envoiManager);

      // CA-1 — un courriel par destinataire, un lien, aucune pièce jointe.
      const [courriel] = await courriels('manager@a.tn');
      expect(courriel?.bodyText).toContain(envoiManager);
      expect(courriel?.attachmentSealed).toBeNull();
    });

    it('idempotence — un second passage, même plus tard, ne crée ni passage ni envoi', async () => {
      expect(await worker.executer(le())).toMatchObject({ passages: 0, envoyes: 0 });
      expect(await worker.executer(le(2))).toMatchObject({ passages: 0, envoyes: 0 });
      expect(await envoisDe(s1)).toHaveLength(2);
      expect(await courriels('rh@a.tn')).toHaveLength(1);
    });

    it('la vue dit le dernier passage, et l’échéance servie n’est plus « prochaine »', async () => {
      const vue = await vueDe(s1);
      expect(vue?.dernierPassage).toEqual({
        echeance: ECHEANCE,
        periode: PERIODE,
        envoyes: 2,
        ecartes: 0,
        echecs: 0,
      });
      expect(vue?.prochaineEcheance).toBe(
        prochaineEcheance(MENSUELLE, decalerDeJours(ECHEANCE, 1)),
      );
    });
  });

  // -------------------------------------------------------------------------

  describe('CA-8 — le lien d’un courriel', () => {
    it('ouvre un indicateur et une période, et rien d’autre', async () => {
      const ouvert = (
        await request(app.getHttpServer())
          .get(url(`/rapports/envois/${envoiRh}`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as EnvoiRapportOuvert;
      expect(ouvert).toEqual({
        indicateur: 'effectif',
        debut: PERIODE.debut,
        fin: PERIODE.fin,
        departementId: null,
        siteId: null,
      });
    });

    it('l’envoi d’autrui répond 404, la relation est dans le `where`', async () => {
      await request(app.getHttpServer())
        .get(url(`/rapports/envois/${envoiRh}`))
        .set('Cookie', cookieManager)
        .expect(404);
      await request(app.getHttpServer())
        .get(url(`/rapports/envois/${envoiManager}`))
        .set('Cookie', cookieManager)
        .expect(200);
    });

    it('sans session, le contrôle d’accès s’applique : 401', async () => {
      await request(app.getHttpServer())
        .get(url(`/rapports/envois/${envoiRh}`))
        .expect(401);
    });
  });

  // -------------------------------------------------------------------------

  describe('CA-5 — la pièce jointe, décision de l’entreprise', () => {
    it('la politique se règle sous la confidentialité, pas sous le droit de planifier', async () => {
      await politique(cookieManager, true, 403);
      expect((await politique(cookieRh, false)).body).toEqual({ autorisees: false });
      expect(await journal(AUDIT_ACTIONS.MODIFIER, AUDIT_RESOURCES.ENTREPRISE)).toHaveLength(0);

      expect((await politique(cookieRh, true)).body).toEqual({ autorisees: true });
      const [entree] = await journal(AUDIT_ACTIONS.MODIFIER, AUDIT_RESOURCES.ENTREPRISE);
      expect(entree?.before).toEqual({ piecesJointesRapports: false });
      expect(entree?.after).toEqual({ piecesJointesRapports: true });
      expect((await lister()).politique).toEqual({ autorisees: true });
    });

    it('jointe à qui exporte, par la porte RH ; tracée comme un export avant la mise en file', async () => {
      const id = await creerId(cookieAdmin, {
        format: 'CSV',
        destinataires: [compteRh, compteAdmin, compteManager, compteAuditeur],
      });
      const rapport = await worker.executer(le());
      expect(rapport).toMatchObject({ passages: 1, envoyes: 4 });

      expect((await envoiDe(id, compteRh)).attachment).toBe(true);
      expect((await envoiDe(id, compteAdmin)).attachment).toBe(true);
      // Le manager n'exporte pas, l'auditeur non plus : le lien seul.
      expect((await envoiDe(id, compteManager)).attachment).toBe(false);
      expect((await envoiDe(id, compteAuditeur)).attachment).toBe(false);

      const exports = (await journal(AUDIT_ACTIONS.EXPORTER, AUDIT_RESOURCES.RAPPORT)).filter(
        (entree) => (entree.after as { planificationId?: string }).planificationId === id,
      );
      expect(exports).toHaveLength(2);
      expect(exports[0]?.actorUserId).toBeNull();
      expect(exports[0]?.after).toMatchObject({
        indicateur: 'effectif',
        canal: 'courriel',
        lignes: 10,
        periodeDebut: PERIODE.debut,
        periodeFin: PERIODE.fin,
      });
      expect(
        exports.map((e) => (e.after as { destinataireId: string }).destinataireId).sort(),
      ).toEqual([compteAdmin, compteRh].sort());

      // Scellée dans la file, jamais en clair.
      const joint = (await courriels('admin@a.tn')).find((c) => c.attachmentSealed !== null);
      expect(joint?.attachmentName).toMatch(/\.csv$/u);
      expect(joint?.attachmentType).toBe('text/csv; charset=utf-8');
      expect(joint?.attachmentSealed).not.toContain('Témoin');
      expect((await courriels('auditeur@a.tn')).every((c) => c.attachmentSealed === null)).toBe(
        true,
      );
    });

    it('sous le seuil de ré-identification, la composition ne sort pas : le lien part seul', async () => {
      const id = await creerId(cookieRh, {
        indicateur: 'absence_jours',
        format: 'CSV',
        departementId: juridique,
        destinataires: [compteRh],
      });
      expect(await worker.executer(le())).toMatchObject({ passages: 1, envoyes: 1, echecs: 0 });
      expect(await envoiDe(id, compteRh)).toMatchObject({
        status: 'ENVOYE',
        attachment: false,
        population: 2,
      });

      const ouvert = (
        await request(app.getHttpServer())
          .get(url(`/rapports/envois/${(await envoiDe(id, compteRh)).id}`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as EnvoiRapportOuvert;
      expect(ouvert.departementId).toBe(juridique);
    });
  });

  // -------------------------------------------------------------------------

  describe('CA-3 — un destinataire qui a perdu l’accès ne reçoit rien', () => {
    it('écarté pour sa permission ou son compte, signalé une fois au créateur', async () => {
      const id = await creerId(cookieRh, { destinataires: [comptePartant, compteAuditeur] });

      // L'un perd son rôle, l'autre son compte, entre la création et l'échéance.
      await runWithTenant(TENANT_A, () =>
        prisma.db.roleAssignment.deleteMany({ where: { userId: compteAuditeur } }),
      );
      await couper(comptePartant);

      const rapport = await worker.executer(le());
      expect(rapport).toMatchObject({ passages: 1, envoyes: 0, ecartes: 2 });
      expect(await envoiDe(id, compteAuditeur)).toMatchObject({
        status: 'ECARTE',
        exclusionReason: 'PERMISSION',
        nextAttemptAt: null,
      });
      expect(await envoiDe(id, comptePartant)).toMatchObject({
        status: 'ECARTE',
        exclusionReason: 'COMPTE_INACTIF',
      });
      expect(await courriels('partant@a.tn')).toHaveLength(0);

      const signalements = await notifications(
        NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_DESTINATAIRES_ECARTES,
        compteRh,
      );
      expect(signalements).toHaveLength(1);
      expect(signalements[0]).toMatchObject({
        resourceId: id,
        variables: { rapport: 'Effectif', nombre: 2 },
      });

      expect((await vueDe(id))?.dernierPassage).toMatchObject({ envoyes: 0, ecartes: 2 });
    });
  });

  // -------------------------------------------------------------------------

  describe('CA-7 — une génération en échec est notifiée et retentée une fois', () => {
    it('échoue, puis réussit à la nouvelle tentative, une heure après', async () => {
      const id = await creerId(cookieRh, { destinataires: [compteAdmin] });
      const espion = jest
        .spyOn(indicateurs, 'calculer')
        .mockRejectedValueOnce(new Error('panne de calcul'));
      try {
        expect(await worker.executer(le())).toMatchObject({ passages: 1, echecs: 1 });
      } finally {
        espion.mockRestore();
      }

      const echoue = await envoiDe(id, compteAdmin);
      expect(echoue).toMatchObject({ status: 'ECHEC', attempts: 1, lastError: 'panne de calcul' });
      expect(echoue.nextAttemptAt?.getTime()).toBe(le(1).getTime());

      const [note] = await notifications(NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ECHEC, compteRh);
      expect(note).toMatchObject({
        resourceId: id,
        variables: { rapport: 'Effectif', definitif: 0 },
      });

      // Une demi-heure plus tard : rien n'est encore à retenter.
      expect(await worker.executer(le(0.5))).toMatchObject({ envoyes: 0, echecs: 0 });

      expect(await worker.executer(le(1))).toMatchObject({ envoyes: 1, echecs: 0 });
      expect(await envoiDe(id, compteAdmin)).toMatchObject({
        status: 'ENVOYE',
        attempts: 2,
        lastError: null,
      });
    });

    it('deux échecs : on renonce, et le créateur l’apprend', async () => {
      const id = await creerId(cookieAdmin, { destinataires: [compteRh] });
      const espion = jest
        .spyOn(indicateurs, 'calculer')
        .mockRejectedValueOnce(new Error('première panne'))
        // Un rejet qui n'est pas une `Error` est consigné tel quel.
        .mockRejectedValueOnce('seconde panne');
      try {
        expect(await worker.executer(le())).toMatchObject({ passages: 1, echecs: 1 });
        expect(await worker.executer(le(1))).toMatchObject({ echecs: 1 });
      } finally {
        espion.mockRestore();
      }

      expect(await envoiDe(id, compteRh)).toMatchObject({
        status: 'ECHEC',
        attempts: 2,
        lastError: 'seconde panne',
        nextAttemptAt: null,
      });
      // Plus rien n'est attendu.
      expect(await worker.executer(le(5))).toMatchObject({ envoyes: 0, echecs: 0 });

      const notes = await notifications(
        NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_ECHEC,
        compteAdmin,
      );
      expect(notes[0]).toMatchObject({ resourceId: id });
      expect((await vueDe(id))?.dernierPassage).toMatchObject({ echecs: 1, envoyes: 0 });
    });
  });

  // -------------------------------------------------------------------------

  describe('CA-6 — le créateur quitte l’entreprise', () => {
    let orpheline = '';

    it('la planification est suspendue, sans acteur, et signalée aux RH', async () => {
      const cookieCreateur = `hrp_session=${
        (await app.get(AuthService).ouvrirSession(compteCreateurPartant)).token
      }`;
      orpheline = await creerId(cookieCreateur, { destinataires: [compteRh] });
      await couper(compteCreateurPartant);

      const rapport = await worker.executer(le());
      expect(rapport.suspendues).toBe(1);
      // Suspendue avant tout envoi : elle ne part pas une fois de plus.
      expect(await envoisDe(orpheline)).toHaveLength(0);

      const [entree] = await journal(
        AUDIT_ACTIONS.SUSPENDRE,
        AUDIT_RESOURCES.PLANIFICATION_RAPPORT,
        orpheline,
      );
      expect(entree?.actorUserId).toBeNull();
      expect(entree?.after).toMatchObject({
        active: false,
        motif: 'CREATEUR_PARTI',
        createurId: compteCreateurPartant,
      });

      // La population RH : tous ceux qui planifient à l'échelle de l'entreprise.
      const signales = (
        await notifications(NOTIFICATION_TYPES.RAPPORTS_PLANIFICATION_SUSPENDUE)
      ).filter((n) => n.resourceId === orpheline);
      expect(signales.map((n) => n.recipientUserId).sort()).toEqual([compteAdmin, compteRh].sort());
      expect(signales[0]?.variables).toEqual({
        rapport: 'Effectif',
        createur: 'createur-partant@a.tn',
      });

      const vue = await vueDe(orpheline);
      expect(vue).toMatchObject({ active: false, prochaineEcheance: null });
      expect(vue?.suspension?.motif).toBe('CREATEUR_PARTI');

      // Un second passage ne suspend rien de plus.
      expect((await worker.executer(le())).suspendues).toBe(0);
    });

    it('la reprendre, c’est s’en charger : elle repart d’aujourd’hui', async () => {
      const vue = (await etat(cookieRh, orpheline, true)).body as PlanificationRapportVue;
      expect(vue).toMatchObject({
        active: true,
        suspension: null,
        createur: { userId: compteRh },
        prochaineEcheance: ECHEANCE,
      });

      const [entree] = await journal(
        AUDIT_ACTIONS.CHANGER_STATUT,
        AUDIT_RESOURCES.PLANIFICATION_RAPPORT,
        orpheline,
      );
      expect(entree?.actorUserId).toBe(compteRh);
      expect(entree?.before).toEqual({
        active: false,
        suspension: 'CREATEUR_PARTI',
        createurId: compteCreateurPartant,
      });
      expect(entree?.after).toEqual({ active: true, suspension: null, createurId: compteRh });

      expect(await worker.executer(le())).toMatchObject({ suspendues: 0, passages: 1 });
      expect((await envoiDe(orpheline, compteRh)).status).toBe('ENVOYE');
    });

    it('une pause voulue n’est pas une suspension, et ne change pas de créateur', async () => {
      const vue = (await etat(cookieRh, s1, false)).body as PlanificationRapportVue;
      expect(vue).toMatchObject({ active: false, suspension: null, prochaineEcheance: null });
      // Le même état une seconde fois ne consigne rien.
      await etat(cookieRh, s1, false);
      expect(
        await journal(AUDIT_ACTIONS.CHANGER_STATUT, AUDIT_RESOURCES.PLANIFICATION_RAPPORT, s1),
      ).toHaveLength(1);

      const reprise = (await etat(cookieAdmin, s1, true)).body as PlanificationRapportVue;
      expect(reprise.createur.userId).toBe(compteRh);
    });
  });

  // -------------------------------------------------------------------------

  describe('ce qui n’est pas dû', () => {
    it('une entreprise sans le module des rapports n’envoie rien', async () => {
      const id = await creerId(cookieRh, { destinataires: [compteRh] });
      const modules = (
        await runWithoutTenant('modules (test)', () =>
          prisma.db.tenant.findUniqueOrThrow({
            where: { id: TENANT_A },
            select: { activeModules: true },
          }),
        )
      ).activeModules;
      const regler = (activeModules: string[]) =>
        runWithoutTenant('modules (test)', () =>
          prisma.db.tenant.update({ where: { id: TENANT_A }, data: { activeModules } }),
        );

      await regler(modules.filter((module) => module !== 'rapports'));
      try {
        expect((await worker.executer(le())).passages).toBe(0);
      } finally {
        await regler(modules);
      }
      expect(await envoisDe(id)).toHaveLength(0);
      expect((await worker.executer(le())).passages).toBe(1);
    });

    it('une échéance antérieure à la création ou à la reprise n’est pas due', async () => {
      const id = await creerId(cookieRh, { destinataires: [compteRh] });
      await runWithTenant(TENANT_A, () =>
        prisma.db.reportSchedule.update({
          where: { id },
          data: { startsOn: new Date('2099-01-15T00:00:00.000Z') },
        }),
      );
      expect((await worker.executer(le())).passages).toBe(0);
      // La prochaine échéance part de la date de reprise, pas d'aujourd'hui.
      expect((await vueDe(id))?.prochaineEcheance).toBe('2099-02-01');
    });
  });

  // -------------------------------------------------------------------------

  describe('la minuterie', () => {
    it('deux réveils simultanés ne font qu’un passage, et une panne ne remonte pas', async () => {
      const tick = (worker as unknown as { tick: () => Promise<void> }).tick.bind(worker);
      let liberer: () => void = () => undefined;
      const espion = jest.spyOn(worker, 'executer').mockImplementationOnce(
        () =>
          new Promise((resoudre) => {
            liberer = () => {
              resoudre({ suspendues: 0, passages: 0, envoyes: 0, ecartes: 0, echecs: 0 });
            };
          }),
      );
      try {
        const premier = tick();
        await tick();
        expect(espion).toHaveBeenCalledTimes(1);
        liberer();
        await premier;

        espion.mockRejectedValueOnce(new Error('base injoignable'));
        await expect(tick()).resolves.toBeUndefined();
        expect(espion).toHaveBeenCalledTimes(2);
      } finally {
        espion.mockRestore();
      }
    });
  });
});
