import { Test } from '@nestjs/testing';
import { ROLES, type ApercuDemande, type DemandeFiche } from '@hrp/shared';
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
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Demandes de congé — écran `LEA-REQ-001` (HRP-060).
 *
 * Ce qui se vérifie ici tient en quatre points :
 *
 *  • l'aperçu rend **ce que l'envoi fera** — un aperçu qui dirait autre chose
 *    serait pire que pas d'aperçu du tout (`CA-1`, `CA-3`) ;
 *  • l'aperçu **n'engage rien** : aucun mouvement de solde n'en sort ;
 *  • la création et la réservation sont **atomiques** — un solde insuffisant
 *    ne laisse pas de demande derrière lui ;
 *  • l'employé vient de la **session** (`RG-SEC-02`) : aucun identifiant
 *    dans le corps n'en change le destinataire.
 */
describe('Demandes de congé — endpoints', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie = '';
  let cookieManager = '';
  let dossierSalarie = '';
  let dossierCollegue = '';
  let dossierManager = '';
  let compteManager = '';
  let typeCp = '';
  let typeSansSolde = '';
  let typeJustificatif = '';

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  /**
   * Lundi 7 au vendredi 11 juin 2027 : cinq jours ouvrés pleins, et surtout
   * **dans le futur** — depuis `HRP-061`, une période close est refusée
   * (`CA-6`), et des dates passées feraient échouer ces tests pour une
   * raison qui n'est pas celle qu'ils éprouvent.
   */
  const SEMAINE = { debut: '2027-06-07', fin: '2027-06-11' };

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

    const salarie = await creer('salarie@a.tn');
    compteManager = await creer('manager@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(salarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);

      const type = async (
        code: string,
        options: { deductsBalance?: boolean; requiresProof?: boolean } = {},
      ) =>
        (
          await prisma.db.leaveType.create({
            data: { tenantId: TENANT_A, code, name: code, color: '#2e7d32', ...options },
            select: { id: true },
          })
        ).id;

      typeCp = await type('CP');
      typeSansSolde = await type('SANS-SOLDE', { deductsBalance: false });
      typeJustificatif = await type('MALADIE', { requiresProof: true });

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
        data: { tenantId: TENANT_A, code: 'DIR', name: 'Direction' },
        select: { id: true },
      });

      const dossier = async (matricule: string, options: { userId?: string } = {}) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Poste',
              siteId: site.id,
              departmentId: departement.id,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(options.userId ? { userId: options.userId } : {}),
            },
            select: { id: true },
          })
        ).id;

      dossierManager = await dossier('A-000', { userId: compteManager });
      dossierSalarie = await dossier('A-001', { userId: salarie });
      dossierCollegue = await dossier('A-002');

      await prisma.db.employee.updateMany({
        where: { id: { in: [dossierSalarie, dossierCollegue] } },
        data: { managerId: dossierManager },
      });
    });

    cookieSalarie = await cookie(salarie);
    cookieManager = await cookie(compteManager);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  /** Pose un droit : un mouvement d'acquisition, plus court qu'une règle. */
  const crediter = async (quantite: number, employeId = dossierSalarie, typeId = typeCp) => {
    await runWithTenant(TENANT_A, () =>
      prisma.db.leaveBalanceMovement.create({
        data: {
          tenantId: TENANT_A,
          employeeId: employeId,
          leaveTypeId: typeId,
          nature: 'ACQUISITION',
          quantityHalfDays: quantite,
          effectiveOn: new Date('2026-01-01T00:00:00.000Z'),
          period: '2026',
        },
      }),
    );
  };

  const simuler = (corps: object, cookie = cookieSalarie) =>
    request(app.getHttpServer())
      .post(url('/conges/demandes/simuler'))
      .set('Cookie', cookie)
      .send(corps);

  const envoyer = (corps: object, cookie = cookieSalarie) =>
    request(app.getHttpServer()).post(url('/conges/demandes')).set('Cookie', cookie).send(corps);

  // -------------------------------------------------------------------------
  // Les types proposés à qui demande un congé
  // -------------------------------------------------------------------------

  it('rend les types de congé à un salarié, sans la permission de politique', async () => {
    const reponse = await request(app.getHttpServer())
      .get(url('/conges/demandes/types'))
      .set('Cookie', cookieSalarie)
      .expect(200);

    expect((reponse.body as { code: string }[]).map(({ code }) => code).sort()).toEqual([
      'CP',
      'MALADIE',
      'SANS-SOLDE',
    ]);
    // L'écran de paramétrage, lui, reste fermé.
    await request(app.getHttpServer())
      .get(url('/conges/types'))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  it('refuse les types de congé sans session', async () => {
    await request(app.getHttpServer()).get(url('/conges/demandes/types')).expect(401);
  });

  // -------------------------------------------------------------------------
  // CA-1 et CA-3 — l'aperçu
  // -------------------------------------------------------------------------

  it('rend le décompte et le solde avant / après, sans rien engager', async () => {
    await crediter(20);

    const reponse = await simuler({ typeCongeId: typeCp, ...SEMAINE }).expect(200);
    const apercu = reponse.body as ApercuDemande;

    expect(apercu.decompte.demiJournees).toBe(10);
    expect(apercu.soldeAvantDemiJournees).toBe(20);
    expect(apercu.soldeApresDemiJournees).toBe(10);
    expect(apercu.suffisant).toBe(true);

    // Un aperçu qui réserverait transformerait une hésitation en
    // consommation : rien n'est écrit.
    const mouvements = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveBalanceMovement.count({ where: { nature: 'RESERVATION' } }),
    );
    expect(mouvements).toBe(0);
  });

  it('annonce l’insuffisance de solde — CA-3', async () => {
    await crediter(6);

    const apercu = (await simuler({ typeCongeId: typeCp, ...SEMAINE }).expect(200))
      .body as ApercuDemande;

    expect(apercu.suffisant).toBe(false);
    expect(apercu.soldeApresDemiJournees).toBe(-4);
  });

  it('ne demande jamais de solde à un congé qui n’en décompte pas', async () => {
    const apercu = (await simuler({ typeCongeId: typeSansSolde, ...SEMAINE }).expect(200))
      .body as ApercuDemande;

    expect(apercu.decompteDuSolde).toBe(false);
    expect(apercu.suffisant).toBe(true);
    expect(apercu.decompte.demiJournees).toBe(10);
  });

  it('annonce le justificatif exigé par le type — CA-2', async () => {
    const apercu = (await simuler({ typeCongeId: typeJustificatif, ...SEMAINE }).expect(200))
      .body as ApercuDemande;

    expect(apercu.justificatifRequis).toBe(true);
  });

  it('refuse 422 une fin antérieure au début — CA-4', async () => {
    await simuler({ typeCongeId: typeCp, debut: '2027-06-11', fin: '2027-06-07' }).expect(422);
  });

  it('rend les mêmes jours que l’envoi retiendra — CA-1', async () => {
    await crediter(20);

    const apercu = (await simuler({ typeCongeId: typeCp, ...SEMAINE }).expect(200))
      .body as ApercuDemande;
    const envoyee = (await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(201))
      .body as DemandeFiche;

    // Le point du test : une seule vérité. Si les deux divergeaient, l'écran
    // promettrait un chiffre que le serveur ne tiendrait pas.
    expect(envoyee.demiJournees).toBe(apercu.decompte.demiJournees);
  });

  // -------------------------------------------------------------------------
  // CA-6 — les absences de l'équipe
  // -------------------------------------------------------------------------

  it('montre les collègues absents comme « Absent(e) », sans type ni motif', async () => {
    await runWithTenant(TENANT_A, () =>
      prisma.db.leaveRequest.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierCollegue,
          leaveTypeId: typeJustificatif,
          startDate: new Date('2027-06-09T00:00:00.000Z'),
          endDate: new Date('2027-06-10T00:00:00.000Z'),
          halfDays: 4,
          status: 'APPROVED',
          decidedAt: new Date(),
          decidedByUserId: compteManager,
          reason: 'Hospitalisation',
        },
      }),
    );

    const apercu = (await simuler({ typeCongeId: typeCp, ...SEMAINE }).expect(200))
      .body as ApercuDemande;

    expect(apercu.absencesEquipe).toEqual([
      // `employeId` est entré avec `HRP-072` : il sert à regrouper les jours
      // d'une grille et n'apprend rien que l'annuaire ne dise déjà.
      {
        employeId: expect.any(String) as unknown as string,
        nom: 'Témoin A-002',
        debut: '2027-06-09',
        fin: '2027-06-10',
      },
    ]);

    // `RG-CON-05` n'est pas paramétrable : ni le type, ni le motif, ni la
    // couleur ne doivent pouvoir sortir par ce chemin.
    const corps = JSON.stringify(apercu.absencesEquipe);
    expect(corps).not.toContain('MALADIE');
    expect(corps).not.toContain('Hospitalisation');
    expect(corps).not.toContain(typeJustificatif);
  });

  it('tait l’absence d’un type que les collègues ne voient pas', async () => {
    await runWithTenant(TENANT_A, async () => {
      const discret = await prisma.db.leaveType.create({
        data: {
          tenantId: TENANT_A,
          code: 'DISCRET',
          name: 'Discret',
          color: '#000000',
          visibleToColleagues: false,
        },
        select: { id: true },
      });
      await prisma.db.leaveRequest.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierCollegue,
          leaveTypeId: discret.id,
          startDate: new Date('2027-06-09T00:00:00.000Z'),
          endDate: new Date('2027-06-10T00:00:00.000Z'),
          halfDays: 4,
          status: 'APPROVED',
          decidedAt: new Date(),
          decidedByUserId: compteManager,
        },
      });
    });

    const apercu = (await simuler({ typeCongeId: typeCp, ...SEMAINE }).expect(200))
      .body as ApercuDemande;

    expect(apercu.absencesEquipe).toEqual([]);
  });

  it('ignore une demande de collègue encore en attente', async () => {
    await runWithTenant(TENANT_A, () =>
      prisma.db.leaveRequest.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierCollegue,
          leaveTypeId: typeCp,
          startDate: new Date('2027-06-09T00:00:00.000Z'),
          endDate: new Date('2027-06-10T00:00:00.000Z'),
          halfDays: 4,
        },
      }),
    );

    const apercu = (await simuler({ typeCongeId: typeCp, ...SEMAINE }).expect(200))
      .body as ApercuDemande;

    expect(apercu.absencesEquipe).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // CA-5 — l'envoi
  // -------------------------------------------------------------------------

  it('enregistre la demande, retient le solde et notifie le valideur', async () => {
    await crediter(20);

    const demande = (
      await envoyer({ typeCongeId: typeCp, ...SEMAINE, motif: 'Vacances' }).expect(201)
    ).body as DemandeFiche;

    expect(demande).toMatchObject({
      employeId: dossierSalarie,
      statut: 'EN_ATTENTE',
      demiJournees: 10,
      motif: 'Vacances',
      valideurId: compteManager,
    });

    const reservation = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveBalanceMovement.findFirst({
        where: { requestId: demande.id, nature: 'RESERVATION' },
        select: { quantityHalfDays: true },
      }),
    );
    expect(reservation?.quantityHalfDays).toBe(-10);

    const notifications = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.findMany({
        where: { recipientUserId: compteManager },
        select: { type: true, resourceId: true },
      }),
    );
    expect(notifications).toEqual([{ type: 'conges.demande.a_valider', resourceId: demande.id }]);
  });

  it('n’enregistre rien quand le solde ne suffit pas — la transaction tient', async () => {
    await crediter(6);

    await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(409);

    // Le point du test : pas de demande orpheline. Créée d'un côté et
    // réservée de l'autre, elle aurait survécu au refus.
    const restantes = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveRequest.count({}),
    );
    expect(restantes).toBe(0);
  });

  it('déduit l’employé de la session, jamais du corps — RG-SEC-02', async () => {
    await crediter(20);

    const demande = (
      await envoyer({ typeCongeId: typeCp, ...SEMAINE, employeId: dossierCollegue }).expect(201)
    ).body as DemandeFiche;

    expect(demande.employeId).toBe(dossierSalarie);
  });

  it('consigne la création au journal d’audit', async () => {
    await crediter(20);
    const demande = (await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(201))
      .body as DemandeFiche;

    const entrees = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.journalAudit.findMany({ where: { resourceType: 'demande_conge' } }),
    );
    expect(entrees).toHaveLength(1);
    expect(entrees[0]).toMatchObject({ action: 'creer', resourceId: demande.id });
  });

  it('refuse 422 un justificatif qui n’en est pas un', async () => {
    await crediter(20);

    const fichier = await runWithTenant(TENANT_A, () =>
      prisma.db.file.create({
        data: {
          tenantId: TENANT_A,
          storageKey: `tenant/${TENANT_A}/employe_document/2026/temoin`,
          originalName: 'contrat.pdf',
          fileType: 'PDF',
          sizeBytes: 10,
          checksum: 'a'.repeat(64),
          domain: 'employe_document',
        },
        select: { id: true },
      }),
    );

    // Un document employé n'est pas un justificatif de congé : l'accepter
    // attacherait une pièce confidentielle à une demande que le manager ouvre.
    await envoyer({ typeCongeId: typeCp, ...SEMAINE, justificatifId: fichier.id }).expect(422);
  });

  it('refuse 422 une demande dont aucun jour ne se décompte', async () => {
    await crediter(20);
    // Samedi 12 et dimanche 13 juin 2027.
    await envoyer({ typeCongeId: typeCp, debut: '2027-06-12', fin: '2027-06-13' }).expect(422);
  });

  // -------------------------------------------------------------------------
  // Lecture et portée
  // -------------------------------------------------------------------------

  it('rend ses propres demandes à l’employé', async () => {
    await crediter(20);
    await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(201);

    const reponse = await request(app.getHttpServer())
      .get(url('/conges/demandes'))
      .set('Cookie', cookieSalarie)
      .expect(200);

    expect(reponse.body).toHaveLength(1);
    expect((reponse.body as DemandeFiche[])[0]).toMatchObject({ typeCode: 'CP' });
  });

  it('refuse 404 la demande d’un collègue, jamais 403', async () => {
    const autre = await runWithTenant(TENANT_A, () =>
      prisma.db.leaveRequest.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierCollegue,
          leaveTypeId: typeCp,
          startDate: new Date('2027-06-07T00:00:00.000Z'),
          endDate: new Date('2027-06-11T00:00:00.000Z'),
          halfDays: 10,
        },
        select: { id: true },
      }),
    );

    await request(app.getHttpServer())
      .get(url(`/conges/demandes/${autre.id}`))
      .set('Cookie', cookieSalarie)
      .expect(404);

    // Le manager, lui, la voit : sa portée est `equipe`.
    await request(app.getHttpServer())
      .get(url(`/conges/demandes/${autre.id}`))
      .set('Cookie', cookieManager)
      .expect(200);
  });

  it('explique le décompte jour par jour', async () => {
    await crediter(20);
    const demande = (await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(201))
      .body as DemandeFiche;

    const reponse = await request(app.getHttpServer())
      .get(url(`/conges/demandes/${demande.id}/decompte`))
      .set('Cookie', cookieSalarie)
      .expect(200);

    expect(reponse.body.jours).toHaveLength(5);
    expect(reponse.body.demiJournees).toBe(10);
  });

  it('refuse 401 sans session', async () => {
    await request(app.getHttpServer())
      .post(url('/conges/demandes/simuler'))
      .send({ typeCongeId: typeCp, ...SEMAINE })
      .expect(401);
  });
});
