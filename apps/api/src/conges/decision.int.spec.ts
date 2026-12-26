import { Test } from '@nestjs/testing';
import {
  NOTIFICATION_TYPES,
  REFUS_DECISION,
  ROLES,
  type DemandeDetail,
  type DemandeFiche,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AUDIT_ACTIONS } from '../common/audit/audit-entry';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Détail et décision d'une demande de congé — `LEA-REQ-002` (HRP-062).
 *
 * Cinq choses s'y vérifient, et `TST-011` en est le cœur :
 *
 *  • le valideur voit **le contexte** et pas seulement la demande — solde,
 *    absences de l'équipe, historique du demandeur (`CA-1`) ;
 *  • un refus **exige un motif** et **rend les jours** (`CA-2`, `TST-011`) ;
 *  • une validation transforme la réservation en **prise** (`CA-3`) ;
 *  • un second valideur apprend **qui** a tranché et **quand** (`CA-4`) ;
 *  • la demande d'un dossier hors portée répond **404** (`CA-5`).
 */
describe('Décision sur une demande de congé — LEA-REQ-002', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const MOTIF = 'Effectif insuffisant sur la période demandée';

  let cookieSalarie = '';
  let cookieManager = '';
  let cookieAutreManager = '';
  let compteSalarie = '';
  let compteManager = '';
  let compteAutreManager = '';
  let compteCollegue = '';
  let cookieCollegue = '';
  let cookieRh = '';
  let dossierSalarie = '';
  let dossierManager = '';
  let dossierCollegue = '';
  let typeCp = '';
  let departementId = '';

  /** Lundi 7 au mardi 8 juin 2027 : deux jours ouvrés, et dans le futur. */
  const DEUX_JOURS = { debut: '2027-06-07', fin: '2027-06-08' };

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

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
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.leaveBalanceMovement.deleteMany({});
      await prisma.db.leaveRequest.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.notification.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    const creer = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    compteSalarie = await creer('salarie@a.tn');
    compteManager = await creer('manager@a.tn');
    compteAutreManager = await creer('autre-manager@a.tn');
    compteCollegue = await creer('collegue@a.tn');
    const compteRh = await creer('rh@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);
      await attributions.assignSystemRole(compteAutreManager, ROLES.MANAGER);
      await attributions.assignSystemRole(compteCollegue, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteRh, ROLES.HR_MANAGER);

      typeCp = (
        await prisma.db.leaveType.create({
          data: { tenantId: TENANT_A, code: 'CP', name: 'Congé payé', color: '#2e7d32' },
          select: { id: true },
        })
      ).id;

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
        data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
        select: { id: true },
      });
      departementId = departement.id;

      const dossier = async (matricule: string, userId?: string) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: site.id,
              departmentId: departement.id,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(userId ? { userId } : {}),
            },
            select: { id: true },
          })
        ).id;

      dossierManager = await dossier('A-000', compteManager);
      dossierSalarie = await dossier('A-001', compteSalarie);
      dossierCollegue = await dossier('A-002', compteCollegue);
      await dossier('A-003', compteAutreManager);

      await prisma.db.employee.updateMany({
        where: { id: { in: [dossierSalarie, dossierCollegue] } },
        data: { managerId: dossierManager },
      });
    });

    cookieSalarie = await cookie(compteSalarie);
    cookieManager = await cookie(compteManager);
    cookieAutreManager = await cookie(compteAutreManager);
    cookieCollegue = await cookie(compteCollegue);
    cookieRh = await cookie(compteRh);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Outillage
  // -------------------------------------------------------------------------

  const crediter = async (quantite: number, employeId = dossierSalarie) => {
    await runWithTenant(TENANT_A, () =>
      prisma.db.leaveBalanceMovement.create({
        data: {
          tenantId: TENANT_A,
          employeeId: employeId,
          leaveTypeId: typeCp,
          nature: 'ACQUISITION',
          quantityHalfDays: quantite,
          effectiveOn: new Date('2026-01-01T00:00:00.000Z'),
          period: '2026',
        },
      }),
    );
  };

  /** Pose une demande par l'API, pour que la réservation soit réelle. */
  const demander = async (periode = DEUX_JOURS): Promise<DemandeFiche> =>
    (
      await request(app.getHttpServer())
        .post(url('/conges/demandes'))
        .set('Cookie', cookieSalarie)
        .send({ typeCongeId: typeCp, ...periode })
        .expect(201)
    ).body as DemandeFiche;

  const decider = (id: string, geste: string, corps: object, cookie = cookieManager) =>
    request(app.getHttpServer())
      .post(url(`/conges/demandes/${id}/${geste}`))
      .set('Cookie', cookie)
      .send(corps);

  const disponible = async (employeId = dossierSalarie): Promise<number> => {
    const lignes = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveBalanceMovement.findMany({
        where: { employeeId: employeId, leaveTypeId: typeCp },
        select: { quantityHalfDays: true },
      }),
    );
    return lignes.reduce((total, ligne) => total + ligne.quantityHalfDays, 0);
  };

  const natures = async (demandeId: string): Promise<string[]> => {
    const lignes = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveBalanceMovement.findMany({
        where: { requestId: demandeId },
        select: { nature: true },
        orderBy: { createdAt: 'asc' },
      }),
    );
    return lignes.map((ligne) => ligne.nature);
  };

  const regleDe = (reponse: request.Response): string =>
    String((reponse.body as { details?: { rule?: string }[] }).details?.[0]?.rule ?? '');

  const paramsDe = (reponse: request.Response): Record<string, unknown> =>
    ((reponse.body as { details?: { params?: Record<string, unknown> }[] }).details?.[0]?.params ??
      {}) as Record<string, unknown>;

  // -------------------------------------------------------------------------
  // CA-1 — le détail et son contexte
  // -------------------------------------------------------------------------

  it('rend le demandeur, le décompte, le solde et les absences de l’équipe', async () => {
    await crediter(20);
    await crediter(20, dossierCollegue);

    // Un collègue déjà absent sur la période : c'est précisément ce qui fait
    // décider autrement.
    await runWithTenant(TENANT_A, () =>
      prisma.db.leaveRequest.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierCollegue,
          leaveTypeId: typeCp,
          startDate: new Date('2027-06-07T00:00:00.000Z'),
          endDate: new Date('2027-06-08T00:00:00.000Z'),
          halfDays: 4,
          status: 'APPROVED',
          decidedAt: new Date(),
          decidedByUserId: compteManager,
        },
      }),
    );

    const demande = await demander();
    const detail = (
      await request(app.getHttpServer())
        .get(url(`/conges/demandes/${demande.id}`))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as DemandeDetail;

    expect(detail.demandeur).toEqual({
      employeId: dossierSalarie,
      nom: 'Témoin A-001',
      poste: 'Ingénieure',
      departement: 'Produit',
      site: 'Tunis',
    });
    expect(detail.decompte.demiJournees).toBe(4);
    expect(detail.decompte.jours).toHaveLength(2);
    expect(detail.soldeLisible).toBe(true);
    // 20 acquis, 4 demandés : la réservation est déjà au registre, elle ne se
    // retranche pas une seconde fois. Mêmes chiffres que l'aperçu du demandeur.
    expect(detail.soldeDemiJournees).toBe(20);
    expect(detail.soldeApresDemiJournees).toBe(16);
    expect(detail.absencesEquipe).toEqual([
      {
        employeId: expect.any(String) as unknown as string,
        nom: 'Témoin A-002',
        debut: '2027-06-07',
        fin: '2027-06-08',
      },
    ]);
    expect(detail.peutDecider).toBe(true);
    expect(detail.decision).toBeNull();
  });

  it('garde le même solde avant / après une fois validée, et rien de retenu une fois refusée', async () => {
    await crediter(20);
    const lire = async (id: string): Promise<DemandeDetail> =>
      (
        await request(app.getHttpServer())
          .get(url(`/conges/demandes/${id}`))
          .set('Cookie', cookieManager)
          .expect(200)
      ).body as DemandeDetail;
    const trancher = (id: string, geste: string, body: object) =>
      request(app.getHttpServer())
        .post(url(`/conges/demandes/${id}/${geste}`))
        .set('Cookie', cookieManager)
        .send(body);

    const refusee = await demander({ debut: '2027-05-03', fin: '2027-05-04' });
    expect(
      (await trancher(refusee.id, 'refuser', { motif: 'Effectif insuffisant' })).status,
    ).toBeLessThan(300);
    expect(await lire(refusee.id)).toMatchObject({
      soldeDemiJournees: 20,
      soldeApresDemiJournees: 20,
    });

    const validee = await demander();
    expect((await trancher(validee.id, 'valider', {})).status).toBeLessThan(300);
    expect(await lire(validee.id)).toMatchObject({
      soldeDemiJournees: 20,
      soldeApresDemiJournees: 16,
    });
  });

  it('rend l’historique des demandes du demandeur, sans celle qu’on regarde', async () => {
    await crediter(40);
    const ancienne = await demander({ debut: '2027-05-03', fin: '2027-05-04' });
    const demande = await demander();

    const detail = (
      await request(app.getHttpServer())
        .get(url(`/conges/demandes/${demande.id}`))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as DemandeDetail;

    expect(detail.historique.map((ligne) => ligne.id)).toEqual([ancienne.id]);
  });

  it('ferme le solde — `null`, pas zéro — à qui n’a pas le droit de le lire', async () => {
    await crediter(20);
    const demande = await demander();

    // Le chargé RH consulte les demandes sans détenir `conges.solde.consulter`.
    const compteCharge = (
      await auth.createUser({ tenantId: TENANT_A, email: 'charge@a.tn', password: MOT_DE_PASSE })
    ).id;
    await runWithTenant(TENANT_A, () =>
      attributions.assignSystemRole(compteCharge, ROLES.HR_OFFICER, 'DEPARTEMENT', departementId),
    );

    const detail = (
      await request(app.getHttpServer())
        .get(url(`/conges/demandes/${demande.id}`))
        .set('Cookie', await cookie(compteCharge))
        .expect(200)
    ).body as DemandeDetail;

    // Un zéro se lirait « cette personne n'a plus rien », ce qui est une
    // information, et fausse.
    expect(detail.soldeLisible).toBe(false);
    expect(detail.soldeDemiJournees).toBeNull();
    expect(detail.soldeApresDemiJournees).toBeNull();
    expect(detail.peutDecider).toBe(false);
  });

  // -------------------------------------------------------------------------
  // CA-2, TST-011 — le refus
  // -------------------------------------------------------------------------

  it('refuse 422 un refus sans motif — EXI-CON-04', async () => {
    await crediter(20);
    const demande = await demander();

    await decider(demande.id, 'refuser', {}).expect(422);
    await decider(demande.id, 'refuser', { motif: 'non' }).expect(422);

    // Rien n'a bougé : ni le statut, ni les jours.
    expect((await relire(demande.id)).statut).toBe('EN_ATTENTE');
    expect(await natures(demande.id)).toEqual(['RESERVATION']);
  });

  // CA-CON-02 de la documentation produit : un refus rend les jours et dit pourquoi.
  it('restitue les 2 jours et notifie l’employé avec le motif — TST-011, CA-CON-02', async () => {
    await crediter(20);
    const demande = await demander();
    expect(demande.demiJournees).toBe(4);
    expect(await disponible()).toBe(16);

    const refusee = (await decider(demande.id, 'refuser', { motif: MOTIF }).expect(200))
      .body as DemandeFiche;

    expect(refusee.statut).toBe('REFUSEE');
    expect(refusee.decideLe).not.toBeNull();
    // Deux jours rendus : le disponible revient à ce qu'il était.
    expect(await disponible()).toBe(20);
    // Une libération **ajoutée**, jamais la réservation réécrite : la table
    // est en ajout seul, et ce qui a été retenu doit rester lisible.
    expect(await natures(demande.id)).toEqual(['RESERVATION', 'LIBERATION']);

    const notification = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.findFirst({
        where: { recipientUserId: compteSalarie, type: NOTIFICATION_TYPES.CONGES_DEMANDE_REFUSEE },
        select: { variables: true, resourceId: true },
      }),
    );
    expect(notification?.resourceId).toBe(demande.id);
    expect(notification?.variables).toMatchObject({ motif: MOTIF, debut: DEUX_JOURS.debut });
  });

  it('consigne la décision au journal d’audit, avec son motif et l’avant / après', async () => {
    await crediter(20);
    const demande = await demander();
    await decider(demande.id, 'refuser', { motif: MOTIF }).expect(200);

    const entree = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.journalAudit.findFirst({
        where: { resourceId: demande.id, action: 'decider' },
        select: { actorUserId: true, reason: true, before: true, after: true },
      }),
    );

    expect(entree?.actorUserId).toBe(compteManager);
    expect(entree?.reason).toBe(MOTIF);
    expect(entree?.before).toMatchObject({ statut: 'EN_ATTENTE' });
    expect(entree?.after).toMatchObject({ statut: 'REFUSEE' });
  });

  // -------------------------------------------------------------------------
  // CA-3 — la validation
  // -------------------------------------------------------------------------

  it('transforme la réservation en prise effective et notifie l’employé', async () => {
    await crediter(20);
    const demande = await demander();

    const validee = (await decider(demande.id, 'valider', {}).expect(200)).body as DemandeFiche;

    expect(validee.statut).toBe('VALIDEE');
    // **Deux mouvements et non un** : la libération solde l'attente, la prise
    // consomme. Réécrire la réservation effacerait ce qui a été retenu.
    expect(await natures(demande.id)).toEqual(['RESERVATION', 'LIBERATION', 'PRISE']);
    expect(await disponible()).toBe(16);

    const notification = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.count({
        where: { recipientUserId: compteSalarie, type: NOTIFICATION_TYPES.CONGES_DEMANDE_VALIDEE },
      }),
    );
    expect(notification).toBe(1);
  });

  it('fait apparaître l’absence au calendrier d’équipe une fois validée', async () => {
    await crediter(20);
    await crediter(20, dossierCollegue);
    const demande = await demander();

    // Avant la décision, rien : une demande en attente n'est pas une absence.
    expect(await absencesVuesDuCollegue()).toEqual([]);

    await decider(demande.id, 'valider', {}).expect(200);

    expect(await absencesVuesDuCollegue()).toEqual([
      {
        employeId: expect.any(String) as unknown as string,
        nom: 'Témoin A-001',
        debut: DEUX_JOURS.debut,
        fin: DEUX_JOURS.fin,
      },
    ]);
  });

  // -------------------------------------------------------------------------
  // CA-4 — la double décision
  // -------------------------------------------------------------------------

  it('dit au second valideur qui a tranché et quand — CA-4', async () => {
    await crediter(20);
    const demande = await demander();
    await decider(demande.id, 'valider', {}).expect(200);

    const conflit = await decider(demande.id, 'refuser', { motif: MOTIF }).expect(409);

    expect(regleDe(conflit)).toBe(REFUS_DECISION.DEJA_TRAITEE);
    expect(paramsDe(conflit)).toMatchObject({ statut: 'VALIDEE', par: 'Témoin A-000' });
    expect(String(paramsDe(conflit)['le'] ?? '')).not.toBe('');

    // Et le solde n'a pas bougé une seconde fois.
    expect(await natures(demande.id)).toEqual(['RESERVATION', 'LIBERATION', 'PRISE']);
  });

  it('ne laisse passer qu’une seule de deux décisions simultanées — CA-4', async () => {
    await crediter(20);
    const demande = await demander();

    const [a, b] = await Promise.all([
      decider(demande.id, 'valider', {}),
      decider(demande.id, 'refuser', { motif: MOTIF }),
    ]);

    const codes = [a.status, b.status].sort((x, y) => x - y);
    expect(codes).toEqual([200, 409]);

    // Le point du test : **un seul** jeu de mouvements, quelle que soit celle
    // des deux qui est passée.
    const mouvements = await natures(demande.id);
    expect(mouvements.filter((nature) => nature === 'LIBERATION')).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // CA-5 — la portée
  // -------------------------------------------------------------------------

  it('répond 404 à un manager qui n’est pas celui du demandeur', async () => {
    await crediter(20);
    const demande = await demander();

    await request(app.getHttpServer())
      .get(url(`/conges/demandes/${demande.id}`))
      .set('Cookie', cookieAutreManager)
      .expect(404);

    // **404 et non 403** : hors portée, la demande n'existe pas — dire 403
    // confirmerait qu'elle existe.
    await decider(demande.id, 'valider', {}, cookieAutreManager).expect(404);
  });

  it('refuse 403 au demandeur lui-même, qui n’a pas le droit de valider', async () => {
    await crediter(20);
    const demande = await demander();

    // Il voit sa demande — c'est la sienne —, il ne la tranche pas.
    await request(app.getHttpServer())
      .get(url(`/conges/demandes/${demande.id}`))
      .set('Cookie', cookieSalarie)
      .expect(200);
    await decider(demande.id, 'valider', {}, cookieSalarie).expect(403);
  });

  it('ne met dans la file du valideur que ce qui l’attend', async () => {
    await crediter(20);
    const demande = await demander();

    const file = async (cookie: string): Promise<DemandeFiche[]> =>
      (
        await request(app.getHttpServer())
          .get(url('/conges/demandes/a-valider'))
          .set('Cookie', cookie)
          .expect(200)
      ).body as DemandeFiche[];

    expect((await file(cookieManager)).map((ligne) => ligne.id)).toEqual([demande.id]);
    expect(await file(cookieAutreManager)).toEqual([]);

    await decider(demande.id, 'valider', {}).expect(200);
    expect(await file(cookieManager)).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // L'annulation — HRP-062 (CA-7) puis HRP-064
  // -------------------------------------------------------------------------

  it('restitue les jours d’une demande validée dont la période n’a pas commencé', async () => {
    await crediter(20);
    const demande = await demander();
    await decider(demande.id, 'valider', {}).expect(200);
    expect(await disponible()).toBe(16);

    const annulee = (await decider(demande.id, 'annuler', { motif: MOTIF }, cookieRh).expect(200))
      .body as DemandeFiche;

    expect(annulee.statut).toBe('ANNULEE');
    expect(await disponible()).toBe(20);

    const notification = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.count({
        where: { recipientUserId: compteSalarie, type: NOTIFICATION_TYPES.CONGES_DEMANDE_ANNULEE },
      }),
    );
    expect(notification).toBe(1);
  });

  it('exige un motif de qui annule la demande d’un autre — CA-6', async () => {
    await crediter(20);
    const demande = await demander();
    await decider(demande.id, 'valider', {}).expect(200);

    await decider(demande.id, 'annuler', { motif: 'tant pis' }, cookieRh).expect(422);
    await decider(demande.id, 'annuler', {}, cookieRh).expect(422);
  });

  // -------------------------------------------------------------------------
  // HRP-064, CA-1 et CA-2 — le droit de l'employé
  // -------------------------------------------------------------------------

  it('laisse l’employé retirer sa demande en attente, sans motif — CA-1', async () => {
    await crediter(20);
    const demande = await demander();
    expect(await disponible()).toBe(16);

    const retiree = (await decider(demande.id, 'annuler', {}, cookieSalarie).expect(200))
      .body as DemandeFiche;

    expect(retiree.statut).toBe('ANNULEE');
    expect(await disponible()).toBe(20);
    // Une libération, jamais une retouche de l'acquis (`RG-CON-02`).
    expect(await natures(demande.id)).toEqual(['RESERVATION', 'LIBERATION']);

    // Le **valideur** est prévenu, pas le demandeur : c'est lui qui avait
    // quelque chose à faire.
    const vers = async (userId: string) =>
      runWithoutTenant('contrôle (test)', () =>
        prisma.db.notification.count({
          where: { recipientUserId: userId, type: NOTIFICATION_TYPES.CONGES_DEMANDE_RETIREE },
        }),
      );
    expect(await vers(compteManager)).toBe(1);
    expect(await vers(compteSalarie)).toBe(0);
  });

  it('laisse l’employé défaire une absence accordée qui n’a pas commencé — CA-2', async () => {
    await crediter(20);
    const demande = await demander();
    await decider(demande.id, 'valider', {}).expect(200);
    expect(await disponible()).toBe(16);

    await decider(demande.id, 'annuler', {}, cookieSalarie).expect(200);

    expect(await disponible()).toBe(20);
    expect(await natures(demande.id)).toEqual(['RESERVATION', 'LIBERATION', 'PRISE', 'LIBERATION']);
  });

  it('refuse à l’employé une absence déjà commencée, et le renvoie aux RH — CA-3', async () => {
    await crediter(20);
    const demande = await demander();
    await decider(demande.id, 'valider', {}).expect(200);
    await reculerLaPeriode(demande.id, 1, 0);

    const refus = await decider(demande.id, 'annuler', {}, cookieSalarie).expect(409);
    expect(regleDe(refus)).toBe(REFUS_DECISION.ANNULATION_RESERVEE_RH);
    // Refusée, donc rien n'a bougé : un refus qui restituerait à moitié
    // serait pire que le refus lui-même.
    expect(await disponible()).toBe(16);
  });

  it('répond 404 à qui annule la demande d’un collègue — CA-4', async () => {
    await crediter(20);
    const demande = await demander();

    // La portée suffit : `conges.demande.annuler` est `propre` pour un
    // salarié, et la demande d'un autre **n'existe pas**.
    await decider(demande.id, 'annuler', {}, cookieCollegue).expect(404);
    expect(await disponible()).toBe(16);
  });

  it('refuse d’annuler ce qui est déjà clos — CA-5', async () => {
    await crediter(20);
    const demande = await demander();
    await decider(demande.id, 'annuler', {}, cookieSalarie).expect(200);

    const refus = await decider(demande.id, 'annuler', {}, cookieSalarie).expect(409);
    expect(regleDe(refus)).toBe(REFUS_DECISION.DEJA_TRAITEE);
    // Idempotence du solde : la seconde tentative ne rend rien de plus.
    expect(await disponible()).toBe(20);
  });

  // -------------------------------------------------------------------------
  // HRP-064, CA-6 — le prorata
  // -------------------------------------------------------------------------

  it('ne restitue que les jours à venir d’une absence en cours — CA-6', async () => {
    await crediter(200);
    // Quatre semaines, pour qu'il reste des jours ouvrés de part et d'autre
    // d'aujourd'hui quel que soit le jour de la semaine où le test tourne.
    const demande = await demander({ debut: '2027-06-07', fin: '2027-07-05' });
    await decider(demande.id, 'valider', {}).expect(200);
    const avant = await disponible();

    // La période est ramenée autour d'aujourd'hui : l'absence a commencé.
    await reculerLaPeriode(demande.id, 14, 14);

    const vue = (
      await request(app.getHttpServer())
        .get(url(`/conges/demandes/${demande.id}`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as DemandeDetail;

    expect(vue.annulation.autorise).toBe(true);
    expect(vue.annulation.prorata).toBe(true);
    expect(vue.annulation.restitutionDemiJournees).toBeGreaterThan(0);
    expect(vue.annulation.restitutionDemiJournees).toBeLessThan(demande.demiJournees);

    await decider(demande.id, 'annuler', { motif: MOTIF }, cookieRh).expect(200);

    // Ce que l'écran annonçait est **exactement** ce qui a été rendu : deux
    // chiffres qui se contrediraient vaudraient moins que pas de chiffre.
    expect((await disponible()) - avant).toBe(vue.annulation.restitutionDemiJournees);
  });

  it('refuse en base une annulation par un tiers sans motif — HRP-064', async () => {
    await crediter(20);
    const demande = await demander();

    // L'écran n'est pas le seul chemin d'écriture : la règle est posée au
    // schéma, au service et **en base**, comme le motif de refus (`HRP-062`).
    await expect(
      runWithTenant(TENANT_A, () =>
        prisma.db.leaveRequest.update({
          where: { id: demande.id },
          data: {
            status: 'CANCELLED',
            decidedAt: new Date(),
            decidedByUserId: compteManager,
            decisionReason: 'trop tard',
          },
        }),
      ),
    ).rejects.toThrow();

    // Le demandeur, lui, retire sa demande sans un mot : `HRP-063` avait posé
    // « nul ne décide de sa propre demande » sans distinguer les gestes, et
    // ce ticket en ouvre un.
    await expect(
      runWithTenant(TENANT_A, () =>
        prisma.db.leaveRequest.update({
          where: { id: demande.id },
          data: { status: 'CANCELLED', decidedAt: new Date(), decidedByUserId: compteSalarie },
        }),
      ),
    ).resolves.toBeTruthy();
  });

  it('refuse toujours en base une validation de sa propre demande — TST-012', async () => {
    await crediter(20);
    const demande = await demander();

    await expect(
      runWithTenant(TENANT_A, () =>
        prisma.db.leaveRequest.update({
          where: { id: demande.id },
          data: { status: 'APPROVED', decidedAt: new Date(), decidedByUserId: compteSalarie },
        }),
      ),
    ).rejects.toThrow();
  });

  it('consigne les jours restitués au journal d’audit — HRP-064', async () => {
    await crediter(20);
    const demande = await demander();
    await decider(demande.id, 'annuler', {}, cookieSalarie).expect(200);

    const entree = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.journalAudit.findFirst({
        where: { resourceId: demande.id, action: AUDIT_ACTIONS.DECIDER },
        orderBy: { occurredAt: 'desc' },
      }),
    );

    expect(entree?.actorUserId).toBe(compteSalarie);
    expect(
      (entree?.after as { joursRestituesDemiJournees?: number } | null)?.joursRestituesDemiJournees,
    ).toBe(4);
  });

  // -------------------------------------------------------------------------
  // Outillage dépendant du contexte
  // -------------------------------------------------------------------------

  /**
   * Ramène la période d'une demande autour d'aujourd'hui.
   *
   * Les contrôles de `HRP-061` refusent une période passée à la création :
   * une absence en cours ne peut donc naître que d'une demande future dont
   * les dates ont bougé — ce qui est aussi ce qui se passe en vrai, le temps
   * passant.
   */
  async function reculerLaPeriode(id: string, avantJours: number, apresJours: number) {
    const jour = (decalage: number) =>
      new Date(Date.now() + decalage * 86_400_000).toISOString().slice(0, 10);

    await runWithoutTenant('réamorçage (test)', () =>
      prisma.db.leaveRequest.update({
        where: { id },
        data: {
          startDate: new Date(`${jour(-avantJours)}T00:00:00.000Z`),
          endDate: new Date(`${jour(apresJours)}T00:00:00.000Z`),
        },
      }),
    );
  }

  async function relire(id: string): Promise<DemandeFiche> {
    return (
      await request(app.getHttpServer())
        .get(url(`/conges/demandes/${id}`))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as DemandeFiche;
  }

  /**
   * Ce que le collègue voit de l'équipe, via l'aperçu de `HRP-060`.
   *
   * Vu **de l'autre membre de l'équipe** et non du demandeur : les absences
   * d'équipe excluent toujours celui qui regarde.
   */
  async function absencesVuesDuCollegue(): Promise<unknown> {
    const reponse = await request(app.getHttpServer())
      .post(url('/conges/demandes/simuler'))
      .set('Cookie', cookieCollegue)
      .send({ typeCongeId: typeCp, debut: '2027-06-07', fin: '2027-06-08' })
      .expect(200);
    return (reponse.body as { absencesEquipe: unknown[] }).absencesEquipe;
  }
});
