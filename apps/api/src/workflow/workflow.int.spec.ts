import { Test } from '@nestjs/testing';
import { NOTIFICATION_TYPES, ROLES, type DemandeFiche, type WorkflowFiche } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Circuits de validation configurables — `CFG-WFL-001` (HRP-067).
 *
 * Sept choses s'y vérifient, une par critère :
 *
 *  • un circuit à une étape « manager direct » se comporte comme `HRP-063` ;
 *  • une demande courte saute l'étape conditionnelle et se finalise ;
 *  • une demande longue passe en seconde étape, et son valideur est prévenu ;
 *  • un refus referme la demande sans déclencher la suite ;
 *  • une demande en cours garde le circuit de sa soumission ;
 *  • la règle absolue prime sur la configuration ;
 *  • un circuit sans étape est refusé.
 */
describe('Circuits de validation — CFG-WFL-001', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const MOTIF = 'Effectif insuffisant sur la période demandée';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  /** Cinq jours ouvrés : lundi 7 au vendredi 11 juin 2027. */
  const CINQ_JOURS = { debut: '2027-06-07', fin: '2027-06-11' };
  /** Quinze jours ouvrés : lundi 7 au vendredi 25 juin 2027. */
  const QUINZE_JOURS = { debut: '2027-06-07', fin: '2027-06-25' };
  /** Quinze autres, en juillet : `RG-CON-01` interdit le chevauchement. */
  const QUINZE_JOURS_JUILLET = { debut: '2027-07-05', fin: '2027-07-23' };

  let cookieSalarie = '';
  let cookieManager = '';
  let cookieRh = '';
  let cookieAdmin = '';
  let compteSalarie = '';
  let compteManager = '';
  let compteRh = '';
  let dossierSalarie = '';
  let dossierManager = '';
  let typeCp = '';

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
      await prisma.db.leaveRequestReminder.deleteMany({});
      await prisma.db.leaveBalanceMovement.deleteMany({});
      await prisma.db.leaveRequest.deleteMany({});
      await prisma.db.workflowStep.deleteMany({});
      await prisma.db.workflow.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.notification.deleteMany({});
      await prisma.db.emailMessage.deleteMany({});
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
    const compteAdmin = await creer('admin@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);
      await attributions.assignSystemRole(compteRh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(compteAdmin, ROLES.TENANT_ADMIN);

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
    cookieRh = await cookie(compteRh);
    cookieAdmin = await cookie(compteAdmin);

    await crediter(200);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Outillage
  // -------------------------------------------------------------------------

  async function crediter(quantite: number, employeId = dossierSalarie) {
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
  }

  const enregistrer = (etapes: unknown[], cookieAppelant = cookieAdmin, attendu = 201) =>
    request(app.getHttpServer())
      .post(url('/workflows'))
      .set('Cookie', cookieAppelant)
      .send({ domaine: 'CONGES', etapes })
      .expect(attendu);

  const demander = async (periode = CINQ_JOURS, cookieAppelant = cookieSalarie) =>
    (
      await request(app.getHttpServer())
        .post(url('/conges/demandes'))
        .set('Cookie', cookieAppelant)
        .send({ typeCongeId: typeCp, ...periode })
        .expect(201)
    ).body as DemandeFiche;

  const decider = (id: string, geste: string, corps: object, cookieAppelant: string) =>
    request(app.getHttpServer())
      .post(url(`/conges/demandes/${id}/${geste}`))
      .set('Cookie', cookieAppelant)
      .send(corps);

  /** La ligne en base : c'est elle qui dit l'état réel du circuit. */
  const relire = async (id: string) =>
    runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveRequest.findUniqueOrThrow({
        where: { id },
        select: {
          status: true,
          approverUserId: true,
          approverSource: true,
          workflowId: true,
          workflowStep: true,
        },
      }),
    );

  /** Les étapes de `CA-2` et `CA-3` : manager, puis RH au-delà de dix jours. */
  const DEUX_ETAPES = [
    { typeValideur: 'MANAGER', echeanceJours: 2 },
    {
      typeValideur: 'RH',
      condition: { champ: 'dureeJours', operateur: 'SUP', valeur: 10 },
      echeanceJours: 5,
    },
  ];

  // -------------------------------------------------------------------------
  // CA-7 — l'enregistrement
  // -------------------------------------------------------------------------

  it('refuse un circuit sans étape — CA-7', async () => {
    await enregistrer([], cookieAdmin, 422);
  });

  it('refuse l’enregistrement à qui ne configure pas', async () => {
    // Le responsable RH lit le circuit, il ne le dessine pas.
    await enregistrer([{ typeValideur: 'MANAGER' }], cookieRh, 403);
    await request(app.getHttpServer()).get(url('/workflows')).set('Cookie', cookieRh).expect(200);
    await request(app.getHttpServer())
      .get(url('/workflows'))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  it('numérote les versions et consigne la création', async () => {
    const premiere = (await enregistrer([{ typeValideur: 'MANAGER' }])).body as WorkflowFiche;
    const seconde = (await enregistrer(DEUX_ETAPES)).body as WorkflowFiche;

    expect(premiere.version).toBe(1);
    expect(seconde.version).toBe(2);

    const liste = (
      await request(app.getHttpServer())
        .get(url('/workflows?domaine=CONGES'))
        .set('Cookie', cookieAdmin)
        .expect(200)
    ).body as WorkflowFiche[];

    // La plus récente en tête, et c'est elle qui s'applique.
    expect(liste.map((version) => version.version)).toEqual([2, 1]);
    expect(liste[0]?.enVigueur).toBe(true);
    expect(liste[1]?.enVigueur).toBe(false);

    const entree = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.journalAudit.findFirst({
        where: { resourceType: AUDIT_RESOURCES.WORKFLOW, action: AUDIT_ACTIONS.CREER },
        orderBy: { occurredAt: 'desc' },
      }),
    );
    expect((entree?.after as { version?: number } | null)?.version).toBe(2);
  });

  // -------------------------------------------------------------------------
  // CA-1 — une étape « manager direct » ≡ HRP-063
  // -------------------------------------------------------------------------

  it('se comporte comme HRP-063 avec une seule étape « manager direct » — CA-1', async () => {
    await enregistrer([{ typeValideur: 'MANAGER' }]);

    const demande = await demander();
    expect(demande.valideurId).toBe(compteManager);
    expect(demande.valideurSource).toBe('MANAGER');

    await decider(demande.id, 'valider', {}, cookieManager).expect(200);

    const apres = await relire(demande.id);
    expect(apres.status).toBe('APPROVED');
  });

  it('applique la cascade de HRP-063 quand aucun circuit n’est configuré', async () => {
    // L'absence de configuration n'est pas une absence de circuit : c'est le
    // circuit par défaut, et aucune entreprise n'a à le dessiner.
    const demande = await demander();
    expect(demande.valideurId).toBe(compteManager);
    expect(demande.workflowId).toBeNull();
    expect(demande.etapeCircuit).toBeNull();
  });

  // -------------------------------------------------------------------------
  // CA-2, CA-3 — la condition d'étape
  // -------------------------------------------------------------------------

  it('finalise une demande de cinq jours en une étape — CA-2', async () => {
    await enregistrer(DEUX_ETAPES);

    const demande = await demander(CINQ_JOURS);
    expect(demande.etapeCircuit).toBe(1);

    await decider(demande.id, 'valider', {}, cookieManager).expect(200);

    // La seconde étape ne la vise pas : elle ne doit pas la bloquer.
    const apres = await relire(demande.id);
    expect(apres.status).toBe('APPROVED');
    expect(apres.workflowStep).toBe(1);
  });

  it('passe une demande de quinze jours en seconde étape — CA-3', async () => {
    await enregistrer(DEUX_ETAPES);

    const demande = await demander(QUINZE_JOURS);
    expect(demande.demiJournees).toBe(30);

    await decider(demande.id, 'valider', {}, cookieManager).expect(200);

    const apres = await relire(demande.id);
    // Elle change de main, pas d'état.
    expect(apres.status).toBe('PENDING');
    expect(apres.workflowStep).toBe(2);
    expect(apres.approverSource).toBe('HR');
    expect(apres.approverUserId).toBeNull();

    // Le valideur de l'étape suivante est prévenu.
    const prevenus = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.count({
        where: {
          type: NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER,
          recipientUserId: compteRh,
          resourceId: demande.id,
        },
      }),
    );
    expect(prevenus).toBe(1);

    // Le solde n'a pas bougé : la réservation tient jusqu'au bout du circuit.
    expect(await natures(demande.id)).toEqual(['RESERVATION']);

    // La seconde étape finalise.
    await decider(demande.id, 'valider', {}, cookieRh).expect(200);
    expect((await relire(demande.id)).status).toBe('APPROVED');
    expect(await natures(demande.id)).toEqual(['RESERVATION', 'LIBERATION', 'PRISE']);
  });

  // -------------------------------------------------------------------------
  // CA-4 — le refus referme tout
  // -------------------------------------------------------------------------

  it('referme la demande sur un refus, sans déclencher la suite — CA-4', async () => {
    await enregistrer(DEUX_ETAPES);
    const demande = await demander(QUINZE_JOURS);

    await decider(demande.id, 'refuser', { motif: MOTIF }, cookieManager).expect(200);

    const apres = await relire(demande.id);
    expect(apres.status).toBe('REJECTED');
    // L'étape n'a pas avancé : un refus ne passe pas la main.
    expect(apres.workflowStep).toBe(1);
    // Et les jours sont rendus tout de suite.
    expect(await natures(demande.id)).toEqual(['RESERVATION', 'LIBERATION']);
  });

  // -------------------------------------------------------------------------
  // CA-5 — le versionnement
  // -------------------------------------------------------------------------

  it('laisse une demande en cours sur le circuit de sa soumission — CA-5', async () => {
    const premiere = (await enregistrer(DEUX_ETAPES)).body as WorkflowFiche;
    const demande = await demander(QUINZE_JOURS);
    expect(demande.workflowId).toBe(premiere.id);

    // L'administrateur réduit le circuit à une étape…
    const seconde = (await enregistrer([{ typeValideur: 'MANAGER' }])).body as WorkflowFiche;
    expect(seconde.id).not.toBe(premiere.id);

    // …la demande en cours suit toujours l'ancien, et passe en seconde étape.
    await decider(demande.id, 'valider', {}, cookieManager).expect(200);
    const apres = await relire(demande.id);
    expect(apres.status).toBe('PENDING');
    expect(apres.workflowStep).toBe(2);
    expect(apres.workflowId).toBe(premiere.id);

    // Une demande neuve, elle, prend le circuit en vigueur.
    const neuve = await demander(QUINZE_JOURS_JUILLET);
    expect(neuve.workflowId).toBe(seconde.id);
  });

  it('refuse en base de réécrire une version — CA-5', async () => {
    const version = (await enregistrer([{ typeValideur: 'MANAGER' }])).body as WorkflowFiche;

    // Une demande garde l'identifiant de sa version : encore faut-il que
    // cette version dise toujours la même chose.
    await expect(
      runWithoutTenant('contrôle (test)', () =>
        prisma.db.workflowStep.updateMany({
          where: { workflowId: version.id },
          data: { approverType: 'RH' },
        }),
      ),
    ).rejects.toThrow();
  });

  // -------------------------------------------------------------------------
  // CA-6 — la règle absolue prime
  // -------------------------------------------------------------------------

  it('reporte au niveau supérieur quand l’étape désigne le demandeur — CA-6', async () => {
    // Une étape qui nomme le manager… pour une demande **du manager**.
    await enregistrer([{ typeValideur: 'PERSONNE', valideurRef: compteManager }]);

    await crediter(100, dossierManager);
    const demande = await demander(CINQ_JOURS, cookieManager);

    // Ni refusée, ni confiée à lui-même : remontée aux RH.
    expect(demande.valideurSource).toBe('RH');
    expect(demande.valideurId).toBeNull();
  });

  it('reporte du manager au N+2 quand le manager est le demandeur — CA-6', async () => {
    // Le manager a lui-même un manager : c'est le « niveau supérieur ».
    await runWithoutTenant('réamorçage (test)', async () => {
      const dossierRh = await prisma.db.employee.findFirstOrThrow({
        where: { userId: compteRh },
        select: { id: true },
      });
      await prisma.db.employee.update({
        where: { id: dossierManager },
        data: { managerId: dossierRh.id },
      });
    });

    await enregistrer([{ typeValideur: 'MANAGER' }]);
    await crediter(100, dossierManager);

    const demande = await demander(CINQ_JOURS, cookieManager);
    // Le manager du manager, et non les RH par défaut : `CA-6` dit bien
    // « reportée au niveau supérieur ».
    expect(demande.valideurId).toBe(compteRh);
    expect(demande.valideurSource).toBe('MANAGER');
  });

  // -------------------------------------------------------------------------
  // Outillage dépendant du contexte
  // -------------------------------------------------------------------------

  async function natures(demandeId: string): Promise<string[]> {
    const lignes = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveBalanceMovement.findMany({
        where: { requestId: demandeId },
        select: { nature: true },
        orderBy: { createdAt: 'asc' },
      }),
    );
    return lignes.map((ligne) => ligne.nature);
  }
});
