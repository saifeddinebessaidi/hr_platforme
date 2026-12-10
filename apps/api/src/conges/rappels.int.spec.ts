import { Test } from '@nestjs/testing';
import { NOTIFICATION_TYPES, ROLES, type DemandeFiche } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS } from '../common/audit/audit-entry';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { RappelsCongesWorker } from './rappels.worker';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Rappels et courriels du circuit de congés (HRP-066, `EXI-SOC-05`).
 *
 * Cinq choses s'y vérifient :
 *
 *  • une demande soumise part **dans l'application et par courriel** (`CA-1`) ;
 *  • le courriel ne porte **ni motif ni type de congé** (`CA-2`) — le filet
 *    principal est le type du gabarit, celui-ci est le second ;
 *  • la relance part **une fois**, même si la tâche repasse (`CA-3`, `CA-6`) ;
 *  • l'escalade prévient les RH et **part au journal d'audit** (`CA-4`) ;
 *  • une demande dont le congé commence dans moins de 48 h est signalée
 *    **sans avoir attendu** le délai de relance (`CA-5`).
 */
describe('Rappels du circuit de congés', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let rappels: RappelsCongesWorker;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const MOTIF_REFUS = 'Effectif insuffisant sur la période demandée';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie = '';
  let cookieManager = '';
  let compteSalarie = '';
  let compteManager = '';
  let compteRh = '';
  let dossierSalarie = '';
  let dossierManager = '';
  let typeCp = '';

  /** Lundi 7 au mardi 8 juin 2027 : deux jours ouvrés, loin devant. */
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
    rappels = module.get(RappelsCongesWorker);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.leaveRequestReminder.deleteMany({});
      await prisma.db.leaveBalanceMovement.deleteMany({});
      await prisma.db.leaveRequest.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.emailMessage.deleteMany({});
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
    compteRh = await creer('rh@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);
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

      const dossier = async (matricule: string, userId: string) =>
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
              userId,
            },
            select: { id: true },
          })
        ).id;

      dossierManager = await dossier('A-000', compteManager);
      dossierSalarie = await dossier('A-001', compteSalarie);
      await dossier('A-002', compteRh);

      await prisma.db.employee.update({
        where: { id: dossierSalarie },
        data: { managerId: dossierManager },
      });
    });

    cookieSalarie = await cookie(compteSalarie);
    cookieManager = await cookie(compteManager);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Outillage
  // -------------------------------------------------------------------------

  const crediter = async (quantite: number) => {
    await runWithTenant(TENANT_A, () =>
      prisma.db.leaveBalanceMovement.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierSalarie,
          leaveTypeId: typeCp,
          nature: 'ACQUISITION',
          quantityHalfDays: quantite,
          effectiveOn: new Date('2026-01-01T00:00:00.000Z'),
          period: '2026',
        },
      }),
    );
  };

  const demander = async (periode = DEUX_JOURS): Promise<DemandeFiche> =>
    (
      await request(app.getHttpServer())
        .post(url('/conges/demandes'))
        .set('Cookie', cookieSalarie)
        .send({ typeCongeId: typeCp, ...periode })
        .expect(201)
    ).body as DemandeFiche;

  /**
   * Rapproche le départ d'une demande, pour simuler l'imminence.
   *
   * « Dans moins de 48 h » est une **distance au départ**, et la poser
   * directement à la création ferait dépendre le test du jour où la suite
   * s'exécute : un vendredi, aucun des deux jours suivants n'est travaillé,
   * et `HRP-059` refuse une absence entièrement chômée (même raison que
   * `jourOuvre`, un cran plus loin).
   */
  const partirDans = async (id: string, jours: number) => {
    const date = new Date(Date.now() + jours * 86_400_000);
    await runWithoutTenant('réamorçage (test)', () =>
      prisma.db.leaveRequest.update({
        where: { id },
        data: { startDate: date, endDate: date },
      }),
    );
  };

  /** Recule la soumission d'une demande, pour simuler l'attente. */
  const attendreDepuis = async (id: string, jours: number) => {
    await runWithoutTenant('réamorçage (test)', () =>
      prisma.db.leaveRequest.update({
        where: { id },
        data: { submittedAt: new Date(Date.now() - jours * 86_400_000) },
      }),
    );
  };

  const courriels = async (destinataire?: string) =>
    runWithoutTenant('contrôle (test)', () =>
      prisma.db.emailMessage.findMany({
        where: destinataire ? { recipient: destinataire } : {},
        select: { recipient: true, template: true, subject: true, bodyText: true },
      }),
    );

  const notifications = async (type: string, destinataire: string) =>
    runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.count({ where: { type, recipientUserId: destinataire } }),
    );

  const rappelsEnBase = async () =>
    runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveRequestReminder.findMany({ select: { kind: true } }),
    );

  /**
   * Le même décalage, **reporté au prochain jour travaillé**.
   *
   * Une absence entièrement posée sur un week-end est refusée (`HRP-059`) :
   * sans ce report, le test échouerait les jours où le décalage tombe un
   * samedi — une suite dont le résultat dépend du jour où on la lance ne dit
   * plus rien.
   */
  const jourOuvre = (decalage: number): string => {
    let date = new Date(Date.now() + decalage * 86_400_000);
    while (date.getUTCDay() === 0 || date.getUTCDay() === 6) {
      date = new Date(date.getTime() + 86_400_000);
    }
    return date.toISOString().slice(0, 10);
  };

  // -------------------------------------------------------------------------
  // CA-1, CA-2 — les déclencheurs immédiats
  // -------------------------------------------------------------------------

  it('prévient le valideur dans l’application et par courriel — CA-1', async () => {
    await crediter(20);
    await demander();

    expect(await notifications(NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER, compteManager)).toBe(1);

    const envoyes = await courriels('manager@a.tn');
    expect(envoyes).toHaveLength(1);
    expect(envoyes[0]?.template).toBe('notification-plateforme');
    expect(envoyes[0]?.subject).toBe('Une demande de congé attend votre décision');
  });

  it('n’écrit ni motif ni type de congé dans le courriel de refus — CA-2', async () => {
    await crediter(20);
    const demande = await demander();

    await request(app.getHttpServer())
      .post(url(`/conges/demandes/${demande.id}/refuser`))
      .set('Cookie', cookieManager)
      .send({ motif: MOTIF_REFUS })
      .expect(200);

    // La notification, elle, porte bien le motif : c'est le canal interne.
    const dansLApplication = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.findFirst({
        where: {
          type: NOTIFICATION_TYPES.CONGES_DEMANDE_REFUSEE,
          recipientUserId: compteSalarie,
        },
        select: { variables: true },
      }),
    );
    expect(JSON.stringify(dansLApplication?.variables)).toContain(MOTIF_REFUS);

    // Le courriel ne le porte pas, et ne porte pas davantage le type.
    const envoyes = await courriels('salarie@a.tn');
    expect(envoyes).toHaveLength(1);
    const corpus = `${envoyes[0]?.subject ?? ''}\n${envoyes[0]?.bodyText ?? ''}`;
    expect(corpus).not.toContain(MOTIF_REFUS);
    expect(corpus).not.toContain('Congé payé');
    // Il porte un lien vers la plateforme, et c'est tout son office.
    expect(corpus).toContain(`/conges/${demande.id}`);
  });

  it('n’envoie aucun courriel à qui la permission a écarté', async () => {
    await crediter(20);
    const demande = await demander();

    // Le demandeur n'a pas `conges.demande.valider` : il ne reçoit ni la
    // notification du valideur, ni son courriel.
    expect(await notifications(NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER, compteSalarie)).toBe(0);
    expect(await courriels('salarie@a.tn')).toHaveLength(0);
    expect(demande.id).toBeTruthy();
  });

  // -------------------------------------------------------------------------
  // CA-3, CA-6 — la relance, une seule fois
  // -------------------------------------------------------------------------

  it('relance le valideur au bout de 48 h, une seule fois — CA-3, CA-6', async () => {
    await crediter(20);
    const demande = await demander();
    await attendreDepuis(demande.id, 3);

    const premier = await rappels.executer();
    expect(premier.envoyes).toBe(1);
    expect(await notifications(NOTIFICATION_TYPES.CONGES_DEMANDE_RAPPEL, compteManager)).toBe(1);

    // La tâche repasse le même jour : rien de plus ne part (`CA-6`).
    const second = await rappels.executer();
    expect(second.envoyes).toBe(0);
    expect(second.dejaEnvoyes).toBe(1);
    expect(await notifications(NOTIFICATION_TYPES.CONGES_DEMANDE_RAPPEL, compteManager)).toBe(1);
  });

  it('ne relance rien avant le délai', async () => {
    await crediter(20);
    await demander();

    expect((await rappels.executer()).envoyes).toBe(0);
    expect(await rappelsEnBase()).toHaveLength(0);
  });

  it('ne relance pas une demande déjà tranchée', async () => {
    await crediter(20);
    const demande = await demander();
    await attendreDepuis(demande.id, 3);

    await request(app.getHttpServer())
      .post(url(`/conges/demandes/${demande.id}/valider`))
      .set('Cookie', cookieManager)
      .send({})
      .expect(200);

    expect((await rappels.executer()).envoyes).toBe(0);
  });

  // -------------------------------------------------------------------------
  // CA-4 — l'escalade
  // -------------------------------------------------------------------------

  it('prévient les RH au bout de cinq jours et le consigne — CA-4', async () => {
    await crediter(20);
    const demande = await demander();
    await attendreDepuis(demande.id, 6);

    const rapport = await rappels.executer();

    // Relance **et** escalade : un serveur arrêté une semaine rattrape en
    // une passe, pas en deux.
    expect(rapport.envoyes).toBe(2);
    expect((await rappelsEnBase()).map((rappel) => rappel.kind).sort()).toEqual([
      'ESCALADE',
      'RELANCE',
    ]);
    expect(await notifications(NOTIFICATION_TYPES.CONGES_DEMANDE_ESCALADE, compteRh)).toBe(1);
    // Le valideur n'est pas le destinataire de l'escalade : elle prévient
    // ceux qui vont devoir reprendre la demande.
    expect(await notifications(NOTIFICATION_TYPES.CONGES_DEMANDE_ESCALADE, compteManager)).toBe(0);

    const entree = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.journalAudit.findFirst({
        where: { resourceId: demande.id, action: AUDIT_ACTIONS.ESCALADER },
      }),
    );
    // Aucun acteur : personne ne l'a décidée, un délai s'est écoulé.
    expect(entree).not.toBeNull();
    expect(entree?.actorUserId).toBeNull();
  });

  // -------------------------------------------------------------------------
  // CA-5 — l'urgence
  // -------------------------------------------------------------------------

  it('signale une demande dont le congé commence dans moins de 48 h — CA-5', async () => {
    await crediter(20);
    // Posée aujourd'hui pour après-demain : elle n'a attendu personne.
    const demande = await demander({ debut: jourOuvre(2), fin: jourOuvre(2) });
    await partirDans(demande.id, 2);

    const rapport = await rappels.executer();

    expect(rapport.envoyes).toBe(1);
    expect((await rappelsEnBase()).map((rappel) => rappel.kind)).toEqual(['URGENCE']);
    expect(
      await notifications(NOTIFICATION_TYPES.CONGES_DEMANDE_RAPPEL_URGENT, compteManager),
    ).toBe(1);
  });

  it('ne signale pas une demande dont le congé est encore loin', async () => {
    await crediter(20);
    await demander({ debut: jourOuvre(10), fin: jourOuvre(10) });

    expect((await rappels.executer()).envoyes).toBe(0);
  });
});
