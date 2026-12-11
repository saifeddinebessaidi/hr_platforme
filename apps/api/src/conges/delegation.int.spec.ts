import { Test } from '@nestjs/testing';
import {
  NOTIFICATION_TYPES,
  REFUS_DELEGATION,
  ROLES,
  type DemandeDetail,
  type DemandeEnAttente,
  type DemandeFiche,
  type Delegation,
} from '@hrp/shared';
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
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { DelegationsWorker } from './delegations.worker';
import { jourCourant } from './solde.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Délégation de la validation des congés — `EXI-CON-06`, `RG-CON-04`
 * (HRP-127).
 *
 * Ce qui s'y vérifie, **par le contrôleur** :
 *
 *  • la création, ses refus de saisie (422) et de situation (409), dont la
 *    chaîne (`CA-7`) ; les deux portes — la sienne, celle des RH ;
 *  • la prise d'effet annoncée **une fois** au délégataire et à l'équipe
 *    (`CA-5`), tout de suite ou par la tâche ;
 *  • la résolution qui désigne le délégataire, sa décision tracée avec le
 *    titulaire du droit (`CA-1`, `CA-3`) et le délégant informé (`CA-8`) ;
 *  • la révocation immédiate (`CA-6`) et l'expiration (`CA-2`), qui
 *    refusent en 403 nommé ; la demande du délégant lui-même (`CA-4`).
 */
describe('Délégation de la validation des congés — HRP-127', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let worker: DelegationsWorker;
  let notifications: NotificationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const MOTIF = 'Effectif insuffisant sur la période demandée';
  const CONGE = { debut: '2027-06-07', fin: '2027-06-08' };

  /** Un jour civil décalé d'aujourd'hui (UTC, comme `jourCourant`). */
  const jourDecale = (jours: number): string => {
    const date = new Date(`${jourCourant()}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + jours);
    return date.toISOString().slice(0, 10);
  };

  let compteSalarie = '';
  let compteManager = '';
  let compteDirectrice = '';
  let compteRemplacant = '';
  let compteAutreManager = '';
  let compteRh = '';
  let cookieSalarie = '';
  let cookieManager = '';
  let cookieRemplacant = '';
  let cookieAutreManager = '';
  let cookieRh = '';

  let dossierSalarie = '';
  let dossierManager = '';
  let dossierDirectrice = '';
  let dossierRemplacant = '';
  let dossierSansCompte = '';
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
    worker = module.get(DelegationsWorker);
    notifications = module.get(NotificationService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.delegation.deleteMany({});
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
    compteRemplacant = await creer('remplacant@a.tn');
    compteAutreManager = await creer('autre.manager@a.tn');
    compteRh = await creer('rh@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);
      await attributions.assignSystemRole(compteDirectrice, ROLES.MANAGER);
      await attributions.assignSystemRole(compteRemplacant, ROLES.MANAGER);
      await attributions.assignSystemRole(compteAutreManager, ROLES.MANAGER);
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

      const dossier = async (matricule: string, nom: string, userId?: string) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: nom,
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

      dossierDirectrice = await dossier('A-000', 'Directrice', compteDirectrice);
      dossierManager = await dossier('A-001', 'Manager', compteManager);
      dossierSalarie = await dossier('A-002', 'Salarie', compteSalarie);
      dossierRemplacant = await dossier('A-003', 'Remplacant', compteRemplacant);
      await dossier('A-004', 'AutreManager', compteAutreManager);
      dossierSansCompte = await dossier('A-005', 'SansCompte');

      // Directrice → Manager → Salarié ; le remplaçant est un pair du manager.
      for (const [id, managerId] of [
        [dossierManager, dossierDirectrice],
        [dossierSalarie, dossierManager],
        [dossierRemplacant, dossierDirectrice],
        [dossierSansCompte, dossierManager],
      ] as const) {
        await prisma.db.employee.update({ where: { id }, data: { managerId } });
      }
    });

    cookieSalarie = await cookie(compteSalarie);
    cookieManager = await cookie(compteManager);
    cookieRemplacant = await cookie(compteRemplacant);
    cookieAutreManager = await cookie(compteAutreManager);
    cookieRh = await cookie(compteRh);
  });

  afterEach(() => {
    jest.restoreAllMocks();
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

  const demander = async (cookieDemandeur: string): Promise<DemandeFiche> =>
    (
      await request(app.getHttpServer())
        .post(url('/conges/demandes'))
        .set('Cookie', cookieDemandeur)
        .send({ typeCongeId: typeCp, ...CONGE })
        .expect(201)
    ).body as DemandeFiche;

  const file = async (cookieValideur: string): Promise<DemandeEnAttente[]> =>
    (
      await request(app.getHttpServer())
        .get(url('/conges/demandes/a-valider'))
        .set('Cookie', cookieValideur)
        .expect(200)
    ).body as DemandeEnAttente[];

  const deleguer = (cookieDelegant: string, corps: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(url('/conges/delegations'))
      .set('Cookie', cookieDelegant)
      .send(corps);

  /** Le manager confie son équipe au remplaçant, d'aujourd'hui à J+5. */
  const deleguerAuRemplacant = async (): Promise<Delegation> =>
    (
      await deleguer(cookieManager, {
        delegataireEmployeId: dossierRemplacant,
        debut: jourCourant(),
        fin: jourDecale(5),
      }).expect(201)
    ).body as Delegation;

  const valider = (cookieValideur: string, id: string) =>
    request(app.getHttpServer())
      .post(url(`/conges/demandes/${id}/valider`))
      .set('Cookie', cookieValideur)
      .send({});

  const regleDe = (reponse: request.Response): string =>
    String((reponse.body as { details?: { rule?: string }[] }).details?.[0]?.rule ?? '');
  const champDe = (reponse: request.Response): string =>
    String((reponse.body as { details?: { field?: string }[] }).details?.[0]?.field ?? '');

  /** Une délégation écrite directement, pour fabriquer le passé. */
  const inserer = async (
    delegant: string,
    delegataire: string,
    debut: string,
    fin: string,
    effetAnnonce = true,
  ): Promise<string> =>
    runWithTenant(
      TENANT_A,
      async () =>
        (
          await prisma.db.delegation.create({
            data: {
              tenantId: TENANT_A,
              domain: 'CONGES',
              delegatorUserId: delegant,
              delegateUserId: delegataire,
              startsOn: new Date(`${debut}T00:00:00Z`),
              endsOn: new Date(`${fin}T00:00:00Z`),
              createdByUserId: delegant,
              ...(effetAnnonce ? { effectNotifiedAt: new Date() } : {}),
            },
            select: { id: true },
          })
        ).id,
    );

  const notificationsDe = (destinataire: string, type: string) =>
    runWithoutTenant('contrôle (test)', () =>
      prisma.db.notification.count({ where: { recipientUserId: destinataire, type } }),
    );

  const journal = async (action: string, ressource: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { tenantId: TENANT_A, action, resourceType: ressource },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  // -------------------------------------------------------------------------
  // Création — la sienne
  // -------------------------------------------------------------------------

  describe('création par le délégant', () => {
    it('crée une délégation active, l’audite et l’annonce aussitôt — CA-5', async () => {
      const delegation = await deleguerAuRemplacant();

      expect(delegation).toMatchObject({
        domaine: 'CONGES',
        delegant: { userId: compteManager, nom: 'Témoin Manager' },
        delegataire: { userId: compteRemplacant, nom: 'Témoin Remplacant' },
        debut: jourCourant(),
        fin: jourDecale(5),
        etat: 'ACTIVE',
        creeeParNom: 'Témoin Manager',
        revoqueeLe: null,
        actions: { revoquer: true },
      });

      // Le délégataire est prévenu, et l'équipe du délégant — partis et
      // dossiers sans compte exclus.
      expect(
        await notificationsDe(compteRemplacant, NOTIFICATION_TYPES.CONGES_DELEGATION_RECUE),
      ).toBe(1);
      expect(
        await notificationsDe(compteSalarie, NOTIFICATION_TYPES.CONGES_DELEGATION_EQUIPE),
      ).toBe(1);

      const entrees = await journal('creer', 'delegation');
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.actorUserId).toBe(compteManager);
      expect(entrees[0]?.after).toMatchObject({
        delegantUserId: compteManager,
        delegataireUserId: compteRemplacant,
      });

      // Une seule annonce : la tâche du jour n'a plus rien à dire.
      expect(await worker.executer()).toEqual({ annoncees: 0 });
    });

    it('une délégation à venir ne s’annonce pas encore — CA-5', async () => {
      const reponse = await deleguer(cookieManager, {
        delegataireEmployeId: dossierRemplacant,
        debut: jourDecale(3),
        fin: jourDecale(6),
      }).expect(201);

      expect((reponse.body as Delegation).etat).toBe('A_VENIR');
      expect(
        await notificationsDe(compteRemplacant, NOTIFICATION_TYPES.CONGES_DELEGATION_RECUE),
      ).toBe(0);
      expect(await worker.executer()).toEqual({ annoncees: 0 });
    });

    it('refuse un délégataire sans le droit de valider — la délégation est un périmètre', async () => {
      const reponse = await deleguer(cookieManager, {
        delegataireEmployeId: dossierSalarie,
        debut: jourCourant(),
        fin: jourDecale(2),
      }).expect(422);
      expect(regleDe(reponse)).toBe(REFUS_DELEGATION.SANS_DROIT);
    });

    it('refuse un délégataire au compte désactivé', async () => {
      await runWithoutTenant('contrôle (test)', () =>
        prisma.db.user.update({ where: { id: compteRemplacant }, data: { status: 'DISABLED' } }),
      );
      const reponse = await deleguer(cookieManager, {
        delegataireEmployeId: dossierRemplacant,
        debut: jourCourant(),
        fin: jourDecale(2),
      }).expect(422);
      expect(regleDe(reponse)).toBe(REFUS_DELEGATION.COMPTE_INUTILISABLE);
    });

    it('refuse un dossier sans compte, et répond 404 sur un dossier inconnu', async () => {
      const sansCompte = await deleguer(cookieManager, {
        delegataireEmployeId: dossierSansCompte,
        debut: jourCourant(),
        fin: jourDecale(2),
      }).expect(422);
      expect(regleDe(sansCompte)).toBe(REFUS_DELEGATION.SANS_COMPTE);
      expect(champDe(sansCompte)).toBe('delegataireEmployeId');

      await deleguer(cookieManager, {
        delegataireEmployeId: '01930000-0000-7000-8000-00000000dead',
        debut: jourCourant(),
        fin: jourDecale(2),
      }).expect(404);
    });

    it.each([
      ['soi-même', 'delegataireEmployeId', REFUS_DELEGATION.SOI_MEME, 0, 2, true],
      ['fin avant le début', 'fin', REFUS_DELEGATION.DATES, 3, 1, false],
      ['dans le passé', 'debut', REFUS_DELEGATION.PASSEE, -1, 2, false],
      ['trop longue', 'fin', REFUS_DELEGATION.TROP_LONGUE, 0, 180, false],
    ] as const)(
      'refuse en 422 une saisie mal formée : %s',
      async (_cas, champ, regle, debut, fin, soiMeme) => {
        const reponse = await deleguer(cookieManager, {
          delegataireEmployeId: soiMeme ? dossierManager : dossierRemplacant,
          debut: jourDecale(debut),
          fin: jourDecale(fin),
        }).expect(422);
        expect(regleDe(reponse)).toBe(regle);
        expect(champDe(reponse)).toBe(champ);
      },
    );

    it('refuse la chaîne A → B, B → C en 409 — CA-7', async () => {
      await deleguerAuRemplacant();
      const reponse = await deleguer(cookieRemplacant, {
        delegataireEmployeId: dossierDirectrice,
        debut: jourDecale(1),
        fin: jourDecale(3),
      }).expect(409);
      expect(regleDe(reponse)).toBe(REFUS_DELEGATION.CHAINE);
      expect(champDe(reponse)).toBe('delegataireEmployeId');
    });

    it('refuse un second remplaçant sur une période qui recouvre la première', async () => {
      await deleguerAuRemplacant();
      const reponse = await deleguer(cookieManager, {
        delegataireEmployeId: dossierDirectrice,
        debut: jourDecale(4),
        fin: jourDecale(8),
      }).expect(409);
      expect(regleDe(reponse)).toBe(REFUS_DELEGATION.CHEVAUCHEMENT);
    });

    it('ferme la création au salarié et la route d’administration au manager', async () => {
      await deleguer(cookieSalarie, {
        delegataireEmployeId: dossierRemplacant,
        debut: jourCourant(),
        fin: jourDecale(2),
      }).expect(403);
      await request(app.getHttpServer())
        .get(url('/conges/delegations/entreprise'))
        .set('Cookie', cookieManager)
        .expect(403);
    });
  });

  // -------------------------------------------------------------------------
  // Création et lecture — la porte des RH
  // -------------------------------------------------------------------------

  describe('administration par les RH', () => {
    it('les RH désignent le délégant d’un manager parti sans prévoir', async () => {
      const reponse = await request(app.getHttpServer())
        .post(url('/conges/delegations/entreprise'))
        .set('Cookie', cookieRh)
        .send({
          delegantEmployeId: dossierManager,
          delegataireEmployeId: dossierRemplacant,
          debut: jourCourant(),
          fin: jourDecale(2),
        })
        .expect(201);
      const delegation = reponse.body as Delegation;

      expect(delegation.delegant.userId).toBe(compteManager);
      // Le compte RH n'a pas de dossier : aucun nom à afficher plutôt qu'un vide.
      expect(delegation.creeeParNom).toBeNull();
      expect(delegation.actions.revoquer).toBe(true);

      const toutes = (
        await request(app.getHttpServer())
          .get(url('/conges/delegations/entreprise'))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as Delegation[];
      expect(toutes.map((d) => d.id)).toEqual([delegation.id]);
    });

    it('refuse un délégant sans compte', async () => {
      const reponse = await request(app.getHttpServer())
        .post(url('/conges/delegations/entreprise'))
        .set('Cookie', cookieRh)
        .send({
          delegantEmployeId: dossierSansCompte,
          delegataireEmployeId: dossierRemplacant,
          debut: jourCourant(),
          fin: jourDecale(2),
        })
        .expect(422);
      expect(regleDe(reponse)).toBe(REFUS_DELEGATION.SANS_COMPTE);
      expect(champDe(reponse)).toBe('delegantEmployeId');
    });

    it('rend une liste vide quand l’entreprise n’en a aucune', async () => {
      const toutes = await request(app.getHttpServer())
        .get(url('/conges/delegations/entreprise'))
        .set('Cookie', cookieRh)
        .expect(200);
      expect(toutes.body).toEqual([]);
    });
  });

  describe('les miennes', () => {
    it('le délégant et le délégataire la voient, l’un seul peut la révoquer', async () => {
      const delegation = await deleguerAuRemplacant();

      const duDelegant = (
        await request(app.getHttpServer())
          .get(url('/conges/delegations'))
          .set('Cookie', cookieManager)
          .expect(200)
      ).body as Delegation[];
      expect(duDelegant.map((d) => [d.id, d.actions.revoquer])).toEqual([[delegation.id, true]]);

      const duDelegataire = (
        await request(app.getHttpServer())
          .get(url('/conges/delegations'))
          .set('Cookie', cookieRemplacant)
          .expect(200)
      ).body as Delegation[];
      expect(duDelegataire.map((d) => [d.id, d.actions.revoquer])).toEqual([
        [delegation.id, false],
      ]);

      const dUnTiers = await request(app.getHttpServer())
        .get(url('/conges/delegations'))
        .set('Cookie', cookieAutreManager)
        .expect(200);
      expect(dUnTiers.body).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — révocation
  // -------------------------------------------------------------------------

  describe('révocation — CA-6', () => {
    const revoquer = (cookieActeur: string, id: string, administrer = false) =>
      request(app.getHttpServer())
        .post(url(`/conges/delegations/${administrer ? 'entreprise/' : ''}${id}/revoquer`))
        .set('Cookie', cookieActeur)
        .send({});

    it('le délégant révoque : effet immédiat, audité, et pas deux fois', async () => {
      const delegation = await deleguerAuRemplacant();

      const reponse = await revoquer(cookieManager, delegation.id).expect(200);
      expect(reponse.body).toMatchObject({
        id: delegation.id,
        etat: 'REVOQUEE',
        actions: { revoquer: false },
      });

      const entrees = await journal('revoquer_delegation', 'delegation');
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.actorUserId).toBe(compteManager);
      expect(entrees[0]?.before).toEqual({ etat: 'ACTIVE' });

      const encore = await revoquer(cookieManager, delegation.id).expect(409);
      expect(regleDe(encore)).toBe(REFUS_DELEGATION.TERMINEE);
    });

    it('le délégataire ne révoque pas : elle n’existe pas pour lui', async () => {
      const delegation = await deleguerAuRemplacant();
      await revoquer(cookieRemplacant, delegation.id).expect(404);
      await revoquer(cookieManager, '01930000-0000-7000-8000-00000000dead').expect(404);
    });

    it('refuse un identifiant mal formé en 422', async () => {
      await revoquer(cookieManager, 'pas-un-identifiant').expect(422);
    });

    it('les RH révoquent celle d’un autre par la porte d’administration', async () => {
      const delegation = await deleguerAuRemplacant();
      const reponse = await revoquer(cookieRh, delegation.id, true).expect(200);
      expect((reponse.body as Delegation).etat).toBe('REVOQUEE');
    });

    it('une délégation échue ne se révoque plus', async () => {
      const id = await inserer(compteManager, compteRemplacant, jourDecale(-10), jourDecale(-2));
      const reponse = await revoquer(cookieManager, id).expect(409);
      expect(regleDe(reponse)).toBe(REFUS_DELEGATION.TERMINEE);
    });

    it('une révocation qui arrive en second ne réécrit rien', async () => {
      const delegation = await deleguerAuRemplacant();
      // Le passage concurrent est simulé : la ligne est révoquée entre la
      // lecture et l'écriture conditionnée.
      const modele = prisma.db.delegation as unknown as {
        findFirst: (args: unknown) => Promise<unknown>;
      };
      const findFirst = modele.findFirst.bind(modele);
      jest.spyOn(modele, 'findFirst').mockImplementationOnce(async (args: unknown) => {
        const ligne = await findFirst(args);
        await runWithoutTenant('concurrence (test)', () =>
          prisma.db.delegation.update({
            where: { id: delegation.id },
            data: { revokedAt: new Date() },
          }),
        );
        return ligne;
      });
      const reponse = await revoquer(cookieManager, delegation.id).expect(409);
      expect(regleDe(reponse)).toBe(REFUS_DELEGATION.TERMINEE);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — la tâche du jour
  // -------------------------------------------------------------------------

  describe('annonce par la tâche — CA-5', () => {
    it('annonce une fois la délégation qui a commencé, l’équipe sans le délégataire', async () => {
      // Le remplaçant est aussi dans l'équipe : il reçoit l'annonce qui lui
      // est propre, pas celle de l'équipe.
      await runWithoutTenant('contrôle (test)', () =>
        prisma.db.employee.update({
          where: { id: dossierRemplacant },
          data: { managerId: dossierManager },
        }),
      );
      await inserer(compteManager, compteRemplacant, jourDecale(-1), jourDecale(2), false);

      expect(await worker.executer()).toEqual({ annoncees: 1 });
      expect(await worker.executer()).toEqual({ annoncees: 0 });

      expect(
        await notificationsDe(compteRemplacant, NOTIFICATION_TYPES.CONGES_DELEGATION_RECUE),
      ).toBe(1);
      expect(
        await notificationsDe(compteRemplacant, NOTIFICATION_TYPES.CONGES_DELEGATION_EQUIPE),
      ).toBe(0);
      expect(
        await notificationsDe(compteSalarie, NOTIFICATION_TYPES.CONGES_DELEGATION_EQUIPE),
      ).toBe(1);
    });

    it('une annonce en échec ne fait pas échouer la création, et ne se rejoue pas', async () => {
      jest.spyOn(notifications, 'envoyer').mockRejectedValueOnce(new Error('panne'));
      const delegation = await deleguerAuRemplacant();
      expect(delegation.etat).toBe('ACTIVE');
      expect(await worker.executer()).toEqual({ annoncees: 0 });
    });
  });

  // -------------------------------------------------------------------------
  // CA-1, CA-3, CA-8 — trancher par délégation
  // -------------------------------------------------------------------------

  describe('décision par délégation', () => {
    it('désigne le délégataire, qui la trouve dans sa file — CA-1', async () => {
      await deleguerAuRemplacant();
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);

      expect(demande.valideurSource).toBe('DELEGUE');
      expect(demande.valideurId).toBe(compteRemplacant);
      expect((await file(cookieRemplacant)).map((l) => l.id)).toEqual([demande.id]);
      /*
       * Le manager la voit aussi pendant la délégation : la clause
       * `DELEGATE` + équipe de `fileAValider` ne regarde pas la date. Il
       * garde de toute façon la main par la portée (« la portée d'abord »).
       */
      expect((await file(cookieManager)).map((l) => l.id)).toEqual([demande.id]);

      const detail = (
        await request(app.getHttpServer())
          .get(url(`/conges/demandes/${demande.id}`))
          .set('Cookie', cookieRemplacant)
          .expect(200)
      ).body as DemandeDetail;
      expect(detail.peutDecider).toBe(true);
      expect(detail.agissantPour).toEqual({ nom: 'Témoin Manager' });
    });

    it('le délégataire valide ; l’audit nomme qui a agi et au nom de qui — CA-3, CA-8', async () => {
      const delegation = await deleguerAuRemplacant();
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);

      const reponse = await valider(cookieRemplacant, demande.id).expect(200);
      expect((reponse.body as DemandeFiche).statut).toBe('VALIDEE');

      const entrees = await journal('decider', 'demande_conge');
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.actorUserId).toBe(compteRemplacant);
      expect(entrees[0]?.after).toMatchObject({
        statut: 'VALIDEE',
        agissantPour: { delegationId: delegation.id, delegantUserId: compteManager },
      });

      expect(
        await notificationsDe(compteManager, NOTIFICATION_TYPES.CONGES_DECISION_PAR_DELEGATION),
      ).toBe(1);

      // CA-8 — le délégant revient : la décision reste prise.
      await request(app.getHttpServer())
        .post(url(`/conges/delegations/${delegation.id}/revoquer`))
        .set('Cookie', cookieManager)
        .send({})
        .expect(200);
      const relue = (
        await request(app.getHttpServer())
          .get(url(`/conges/demandes/${demande.id}`))
          .set('Cookie', cookieManager)
          .expect(200)
      ).body as DemandeDetail;
      expect(relue.statut).toBe('VALIDEE');
    });

    it('le délégataire refuse, motif exigé comme pour quiconque', async () => {
      await deleguerAuRemplacant();
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);

      const reponse = await request(app.getHttpServer())
        .post(url(`/conges/demandes/${demande.id}/refuser`))
        .set('Cookie', cookieRemplacant)
        .send({ motif: MOTIF })
        .expect(200);
      expect((reponse.body as DemandeFiche).statut).toBe('REFUSEE');
    });

    it('l’information du délégant en échec ne défait pas la décision — CA-8', async () => {
      await deleguerAuRemplacant();
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);

      jest.spyOn(notifications, 'envoyer').mockRejectedValueOnce(new Error('panne'));
      const reponse = await valider(cookieRemplacant, demande.id).expect(200);
      expect((reponse.body as DemandeFiche).statut).toBe('VALIDEE');
    });

    it('annuler une absence accordée reste un geste RH : 404 au délégataire', async () => {
      await deleguerAuRemplacant();
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);
      await valider(cookieRemplacant, demande.id).expect(200);

      await request(app.getHttpServer())
        .post(url(`/conges/demandes/${demande.id}/annuler`))
        .set('Cookie', cookieRemplacant)
        .send({ motif: MOTIF })
        .expect(404);
    });

    it('un tiers sans délégation reçoit 404, sans explication', async () => {
      await deleguerAuRemplacant();
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);

      await valider(cookieAutreManager, demande.id).expect(404);
      await request(app.getHttpServer())
        .get(url(`/conges/demandes/${demande.id}`))
        .set('Cookie', cookieAutreManager)
        .expect(404);
      await valider(cookieAutreManager, '01930000-0000-7000-8000-00000000dead').expect(404);
    });

    it('une délégation active ne couvre pas un dossier hors de l’équipe du délégant', async () => {
      await deleguerAuRemplacant();
      // Un dossier sans manager : la délégation n'a rien à y couvrir.
      await runWithoutTenant('contrôle (test)', () =>
        prisma.db.employee.update({ where: { id: dossierSalarie }, data: { managerId: null } }),
      );
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);
      expect(demande.valideurSource).toBe('RH');

      await valider(cookieRemplacant, demande.id).expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2, CA-6 — la délégation qui a cessé
  // -------------------------------------------------------------------------

  describe('délégation terminée — CA-2, CA-6', () => {
    it('révoquée : le délégataire est refusé en 403 nommé, le manager reprend la main', async () => {
      const delegation = await deleguerAuRemplacant();
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);

      await request(app.getHttpServer())
        .post(url(`/conges/delegations/${delegation.id}/revoquer`))
        .set('Cookie', cookieManager)
        .send({})
        .expect(200);

      const refus = await valider(cookieRemplacant, demande.id).expect(403);
      expect(regleDe(refus)).toBe(REFUS_DELEGATION.EXPIREE);
      const lecture = await request(app.getHttpServer())
        .get(url(`/conges/demandes/${demande.id}`))
        .set('Cookie', cookieRemplacant)
        .expect(403);
      expect(regleDe(lecture)).toBe(REFUS_DELEGATION.EXPIREE);

      // Sans qu'aucune tâche l'ait réaffectée, la demande revient au manager.
      expect(await file(cookieRemplacant)).toEqual([]);
      expect((await file(cookieManager)).map((l) => l.id)).toEqual([demande.id]);
      await valider(cookieManager, demande.id).expect(200);
    });

    it('expirée : le délégataire est refusé, la demande va au manager — CA-2', async () => {
      await inserer(compteManager, compteRemplacant, jourDecale(-10), jourDecale(-1));
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);
      expect(demande.valideurSource).toBe('MANAGER');
      expect(demande.valideurId).toBe(compteManager);

      const refus = await valider(cookieRemplacant, demande.id).expect(403);
      expect(regleDe(refus)).toBe(REFUS_DELEGATION.EXPIREE);
    });

    it('à venir : rien n’est encore délégué, 404 au futur délégataire', async () => {
      await inserer(compteManager, compteRemplacant, jourDecale(2), jourDecale(4));
      await crediter(dossierSalarie);
      const demande = await demander(cookieSalarie);
      expect(demande.valideurSource).toBe('MANAGER');

      await valider(cookieRemplacant, demande.id).expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — la règle absolue l'emporte
  // -------------------------------------------------------------------------

  describe('demande du délégant — CA-4', () => {
    it('remonte au manager du délégant, et le délégataire est refusé en 403', async () => {
      await deleguerAuRemplacant();
      await crediter(dossierManager);
      const demande = await demander(cookieManager);

      expect(demande.valideurSource).toBe('MANAGER');
      expect(demande.valideurId).toBe(compteDirectrice);
      expect(await file(cookieRemplacant)).toEqual([]);

      const refus = await valider(cookieRemplacant, demande.id).expect(403);
      expect(regleDe(refus)).toBe(REFUS_DELEGATION.DEMANDE_DU_DELEGANT);
    });

    it('le délégataire demandeur ne se désigne pas : la demande part aux RH — TST-012', async () => {
      // La directrice confie son équipe au manager, qui en fait partie.
      await deleguer(await cookie(compteDirectrice), {
        delegataireEmployeId: dossierManager,
        debut: jourCourant(),
        fin: jourDecale(3),
      }).expect(201);
      await crediter(dossierManager);
      const demande = await demander(cookieManager);

      expect(demande.valideurSource).toBe('RH');
      expect(demande.valideurId).toBeNull();
      expect((await file(cookieManager)).map((l) => l.id)).not.toContain(demande.id);
      // Ni la portée ni la délégation ne lui ouvrent sa propre demande.
      await valider(cookieManager, demande.id).expect(404);
    });
  });
});
