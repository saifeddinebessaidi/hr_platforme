import { Test } from '@nestjs/testing';
import { NOTIFICATION_TYPES, REFUS_DECISION, ROLES, type DemandeFiche } from '@hrp/shared';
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
import { DesactivationService } from '../users/desactivation.service';
import { ReaffectationValideurWorker } from './reaffectation.worker';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Désignation du valideur — `RG-CON-04`, `TST-012` (HRP-063).
 *
 * Ce qui s'y vérifie :
 *
 *  • le manager direct est désigné, et **figé** (`CA-1`, `CA-6`) ;
 *  • **nul ne valide sa propre demande**, ni par la cascade ni par appel
 *    direct, et pas davantage en cumulant Manager et Responsable RH
 *    (`CA-2`, `CA-4`, `TST-012`) ;
 *  • un employé sans manager revient aux **RH**, sans que personne ne soit
 *    nommé (`CA-3`) ;
 *  • un valideur coupé après la soumission est **réaffecté** aux RH et
 *    signalé (`CA-5`).
 */
describe('Désignation du valideur de congé — RG-CON-04', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let reaffectation: ReaffectationValideurWorker;
  let desactivation: DesactivationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const MOTIF = 'Effectif insuffisant sur la période demandée';

  let compteSalarie = '';
  let compteManager = '';
  let compteDirectrice = '';
  let compteRh = '';
  let cookieSalarie = '';
  let cookieManager = '';
  let cookieDirectrice = '';
  let cookieRh = '';

  let dossierSalarie = '';
  let dossierManager = '';
  let dossierDirectrice = '';
  let typeCp = '';

  const SEMAINE = { debut: '2027-06-07', fin: '2027-06-08' };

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
    reaffectation = module.get(ReaffectationValideurWorker);
    desactivation = module.get(DesactivationService);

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
    compteDirectrice = await creer('directrice@a.tn');
    compteRh = await creer('rh@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);
      await attributions.assignSystemRole(compteDirectrice, ROLES.MANAGER);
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

      const dossier = async (matricule: string, userId?: string) =>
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
              ...(userId ? { userId } : {}),
            },
            select: { id: true },
          })
        ).id;

      dossierDirectrice = await dossier('A-000', compteDirectrice);
      dossierManager = await dossier('A-001', compteManager);
      dossierSalarie = await dossier('A-002', compteSalarie);

      await prisma.db.employee.update({
        where: { id: dossierManager },
        data: { managerId: dossierDirectrice },
      });
      await prisma.db.employee.update({
        where: { id: dossierSalarie },
        data: { managerId: dossierManager },
      });
    });

    cookieSalarie = await cookie(compteSalarie);
    cookieManager = await cookie(compteManager);
    cookieDirectrice = await cookie(compteDirectrice);
    cookieRh = await cookie(compteRh);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Outillage
  // -------------------------------------------------------------------------

  const crediter = async (employeId: string, quantite = 20) => {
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

  const demander = async (cookie: string): Promise<DemandeFiche> =>
    (
      await request(app.getHttpServer())
        .post(url('/conges/demandes'))
        .set('Cookie', cookie)
        .send({ typeCongeId: typeCp, ...SEMAINE })
        .expect(201)
    ).body as DemandeFiche;

  const file = async (cookie: string): Promise<DemandeFiche[]> =>
    (
      await request(app.getHttpServer())
        .get(url('/conges/demandes/a-valider'))
        .set('Cookie', cookie)
        .expect(200)
    ).body as DemandeFiche[];

  const regleDe = (reponse: request.Response): string =>
    String((reponse.body as { details?: { rule?: string }[] }).details?.[0]?.rule ?? '');

  const sansManager = async (employeId: string) => {
    await runWithoutTenant('contrôle (test)', () =>
      prisma.db.employee.update({ where: { id: employeId }, data: { managerId: null } }),
    );
  };

  // -------------------------------------------------------------------------
  // CA-1, CA-6 — le manager direct, figé
  // -------------------------------------------------------------------------

  it('désigne le manager direct et le prévient', async () => {
    await crediter(dossierSalarie);
    const demande = await demander(cookieSalarie);

    expect(demande.valideurSource).toBe('MANAGER');
    expect(demande.valideurId).toBe(compteManager);
    expect((await file(cookieManager)).map((ligne) => ligne.id)).toEqual([demande.id]);

    const prevenu = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.count({
        where: {
          recipientUserId: compteManager,
          type: NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER,
        },
      }),
    );
    expect(prevenu).toBe(1);
  });

  it('fige le valideur : un changement de manager ne le reprend pas — CA-6', async () => {
    await crediter(dossierSalarie);
    const demande = await demander(cookieSalarie);

    await runWithoutTenant('contrôle (test)', () =>
      prisma.db.employee.update({
        where: { id: dossierSalarie },
        data: { managerId: dossierDirectrice },
      }),
    );

    // Le valideur n'est pas recalculé à la lecture : il a été écrit une
    // fois, et c'est ce qui rend la file stable.
    // Relue par les RH : l'ancien manager n'a plus ce dossier dans sa
    // portée, ce qui est précisément l'effet du changement.
    const relue = (
      await request(app.getHttpServer())
        .get(url(`/conges/demandes/${demande.id}`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as DemandeFiche;

    expect(relue.valideurId).toBe(compteManager);
  });

  // -------------------------------------------------------------------------
  // CA-2 — le manager qui pose son propre congé
  // -------------------------------------------------------------------------

  it('désigne le N+1 du manager, jamais le manager lui-même', async () => {
    await crediter(dossierManager);
    const demande = await demander(cookieManager);

    expect(demande.valideurId).toBe(compteDirectrice);
    expect(await file(cookieManager)).toEqual([]);
  });

  it('passe aux RH quand le manager n’a plus de compte utilisable', async () => {
    // « En son absence » ne veut pas dire « sans ligne dans la table » : un
    // manager dont le compte est coupé ne traitera rien, et le désigner
    // laisserait la demande dans une file que personne n'ouvre.
    await crediter(dossierSalarie);
    await runWithTenant(TENANT_A, () =>
      prisma.db.user.update({ where: { id: compteManager }, data: { status: 'DISABLED' } }),
    );

    const demande = await demander(cookieSalarie);

    expect(demande.valideurSource).toBe('RH');
    expect(demande.valideurId).toBeNull();
  });

  // -------------------------------------------------------------------------
  // CA-3 — l'employé sans manager
  // -------------------------------------------------------------------------

  it('renvoie aux RH, sans nommer personne', async () => {
    await crediter(dossierDirectrice);
    const demande = await demander(cookieDirectrice);

    expect(demande.valideurSource).toBe('RH');
    expect(demande.valideurId).toBeNull();

    // Visible dans la file des RH, et **seulement** là : un manager, dont la
    // portée est son équipe, ne voit pas ce qui revient à l'entreprise.
    expect((await file(cookieRh)).map((ligne) => ligne.id)).toEqual([demande.id]);
    expect(await file(cookieManager)).toEqual([]);

    const prevenu = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.count({
        where: { recipientUserId: compteRh, type: NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER },
      }),
    );
    expect(prevenu).toBe(1);
  });

  it('laisse la demande sans valideur plutôt que de la refuser', async () => {
    // Le premier jour d'une entreprise : ni manager, ni responsable RH.
    await runWithoutTenant('contrôle (test)', () =>
      prisma.db.roleAssignment.deleteMany({ where: { userId: compteRh } }),
    );
    await crediter(dossierDirectrice);

    const demande = await demander(cookieDirectrice);
    expect(demande.valideurSource).toBe('RH');
  });

  // -------------------------------------------------------------------------
  // CA-4, TST-012 — nul ne valide sa propre demande, par aucun chemin
  // -------------------------------------------------------------------------

  it('refuse au manager sa propre demande, par la portée — TST-012', async () => {
    await crediter(dossierManager);
    const demande = await demander(cookieManager);

    // **404 et non 403** : la portée refuse la première, et celle d'un
    // manager est son équipe directe — il n'y figure pas lui-même. La règle
    // absolue n'intervient que là où la portée ne suffit pas, c'est-à-dire
    // pour un responsable RH (le test suivant).
    await request(app.getHttpServer())
      .post(url(`/conges/demandes/${demande.id}/valider`))
      .set('Cookie', cookieManager)
      .send({})
      .expect(404);
  });

  it('refuse au compte cumulant Manager et Responsable RH — CA-4', async () => {
    // Le piège : il détient `conges.demande.valider` en portée entreprise,
    // sa propre demande est donc dans sa portée, et la portée ne suffit pas
    // à le refuser. C'est la règle absolue qui le refuse.
    await runWithTenant(TENANT_A, () =>
      attributions.assignSystemRole(compteManager, ROLES.HR_MANAGER),
    );
    await sansManager(dossierManager);
    await crediter(dossierManager);

    const demande = await demander(cookieManager);
    expect(demande.valideurSource).toBe('RH');

    const refus = await request(app.getHttpServer())
      .post(url(`/conges/demandes/${demande.id}/refuser`))
      .set('Cookie', cookieManager)
      .send({ motif: MOTIF })
      .expect(403);
    expect(regleDe(refus)).toBe(REFUS_DECISION.AUTO_VALIDATION);

    // Ni dans sa propre file, bien qu'il soit RH et qu'elle soit « aux RH ».
    expect(await file(cookieManager)).toEqual([]);
    // L'autre responsable RH, lui, la voit.
    expect((await file(cookieRh)).map((ligne) => ligne.id)).toEqual([demande.id]);
  });

  it('refuse en base, pas seulement au service', async () => {
    await crediter(dossierSalarie);
    const demande = await demander(cookieSalarie);

    // L'écran n'est pas le seul chemin d'écriture : une mise à jour directe
    // doit échouer aussi.
    await expect(
      runWithoutTenant('contrôle (test)', () =>
        prisma.db.leaveRequest.update({
          where: { id: demande.id },
          data: { decidedAt: new Date(), decidedByUserId: compteSalarie },
        }),
      ),
    ).rejects.toThrow(/sa propre demande/);
  });

  // -------------------------------------------------------------------------
  // CA-5 — le valideur coupé après la soumission
  // -------------------------------------------------------------------------

  it('réaffecte aux RH la demande d’un valideur désactivé, et les prévient', async () => {
    await crediter(dossierSalarie);
    const demande = await demander(cookieSalarie);

    await runWithTenant(TENANT_A, async () => {
      await prisma.db.user.update({ where: { id: compteManager }, data: { status: 'DISABLED' } });
    });

    expect(await reaffectation.executer()).toEqual({ reaffectees: 1 });

    const relue = (
      await request(app.getHttpServer())
        .get(url(`/conges/demandes/${demande.id}`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as DemandeFiche;

    expect(relue.valideurSource).toBe('RH');
    expect(relue.valideurId).toBeNull();
    expect((await file(cookieRh)).map((ligne) => ligne.id)).toEqual([demande.id]);

    const prevenu = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.count({
        where: {
          recipientUserId: compteRh,
          type: NOTIFICATION_TYPES.CONGES_DEMANDE_REAFFECTEE,
        },
      }),
    );
    expect(prevenu).toBe(1);
  });

  it('consigne la réaffectation sans acteur — personne ne l’a décidée', async () => {
    await crediter(dossierSalarie);
    const demande = await demander(cookieSalarie);
    await runWithTenant(TENANT_A, () =>
      prisma.db.user.update({ where: { id: compteManager }, data: { status: 'DISABLED' } }),
    );
    await reaffectation.executer();

    const entree = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.journalAudit.findFirst({
        where: { resourceId: demande.id, action: 'reaffecter' },
        select: { actorUserId: true, after: true },
      }),
    );

    expect(entree?.actorUserId).toBeNull();
    expect(entree?.after).toMatchObject({ valideurSource: 'RH' });
  });

  it('ne réaffecte pas deux fois, et rattrape en une passe — l’idempotence', async () => {
    await crediter(dossierSalarie);
    await demander(cookieSalarie);
    await runWithTenant(TENANT_A, () =>
      prisma.db.user.update({ where: { id: compteManager }, data: { status: 'DISABLED' } }),
    );

    expect(await reaffectation.executer()).toEqual({ reaffectees: 1 });
    // La sélection est « valideur inutilisable », pas « coupé hier » : une
    // demande déjà ré-aiguillée n'a plus de valideur à vérifier.
    expect(await reaffectation.executer()).toEqual({ reaffectees: 0 });
  });

  it('laisse la coupure signaler sans réaffecter — HRP-025', async () => {
    await crediter(dossierSalarie);
    await demander(cookieSalarie);

    const effets = await runWithTenant(TENANT_A, () => desactivation.couper(compteManager));

    // Le collecteur **signale** : couper un accès est souvent un geste
    // d'urgence, et il ne doit rien écrire d'autre que ce qu'il ferme.
    expect(effets.reaffectations).toEqual([
      { domaine: 'conges', type: 'demande_conge', nombre: 1 },
    ]);

    const encore = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveRequest.count({ where: { approverUserId: compteManager } }),
    );
    expect(encore).toBe(1);
  });
});
