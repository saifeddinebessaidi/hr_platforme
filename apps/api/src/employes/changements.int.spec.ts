import { Test } from '@nestjs/testing';
import { ROLES, type ChangementDossier } from '@hrp/shared';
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

/**
 * Changements structurants à quatre yeux.
 *
 * Ce qui ne s'éprouve qu'ici, par l'API : qu'un `PATCH` de fiche ne
 * **s'applique pas** quand il touche au poste ou au rattachement, que celui
 * qui demande **ne peut pas** approuver, que l'approbation applique par le
 * chemin ordinaire (historique compris), et que la boucle de hiérarchie est
 * **rejouée** au moment d'approuver — la hiérarchie a pu bouger entre-temps.
 */
describe('Changements de dossier à quatre yeux', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh: string;
  let cookieRh2: string;
  let cookieManager: string;
  let depId: string;
  let siteId: string;
  let autreDepId: string;
  let employeId: string;
  let chefId: string;
  let tiersId: string;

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
          departmentId: depId,
          siteId,
          status: 'ACTIVE',
          hireDate: new Date('2026-03-01T00:00:00.000Z'),
          ...surcharge,
        },
        select: { id: true },
      }),
    );

  const patcher = (corps: Record<string, unknown>, cookie = cookieRh, id = employeId) =>
    request(app.getHttpServer())
      .patch(url(`/employes/${id}`))
      .set('Cookie', cookie)
      .send(corps);

  const geste = (id: string, verbe: string, cookie: string, corps: object = {}) =>
    request(app.getHttpServer())
      .post(url(`/employes/changements/${id}/${verbe}`))
      .set('Cookie', cookie)
      .send(corps);

  const dossier = () =>
    runWithTenant(TENANT_A, () =>
      prisma.db.employee.findUniqueOrThrow({
        where: { id: employeId },
        select: { jobTitle: true, firstName: true, departmentId: true, managerId: true },
      }),
    );

  const demander = async (corps: Record<string, unknown>): Promise<ChangementDossier> => {
    const reponse = await patcher(corps).expect(200);
    return reponse.body.changement as ChangementDossier;
  };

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
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employeeChangeRequest.deleteMany({});
      await prisma.db.notification.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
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
    const rh2 = await compte('rh2@a.tn');
    const manager = await compte('manager@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(rh2, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(manager, ROLES.MANAGER);
      siteId = (
        await prisma.db.site.create({
          data: {
            tenantId: TENANT_A,
            code: 'TUNIS',
            name: 'Siège',
            country: 'TN',
            city: 'Tunis',
            timeZone: 'Africa/Tunis',
          },
          select: { id: true },
        })
      ).id;
      depId = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
          select: { id: true },
        })
      ).id;
      autreDepId = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'RH', name: 'Ressources humaines' },
          select: { id: true },
        })
      ).id;
    });

    chefId = (
      await creerDossier({
        employeeNumber: 'M-001',
        firstName: 'Sami',
        workEmail: 'sami@a.tn',
        userId: manager,
      })
    ).id;
    tiersId = (
      await creerDossier({ employeeNumber: 'T-001', firstName: 'Leila', workEmail: 'leila@a.tn' })
    ).id;
    employeId = (await creerDossier({ employeeNumber: 'E-001', managerId: chefId })).id;

    cookieRh = `hrp_session=${(await auth.ouvrirSession(rh)).token}`;
    cookieRh2 = `hrp_session=${(await auth.ouvrirSession(rh2)).token}`;
    cookieManager = `hrp_session=${(await auth.ouvrirSession(manager)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  it('un champ structurant devient une demande ; le reste s’enregistre aussitôt', async () => {
    const reponse = await patcher({ poste: 'Architecte', prenom: 'Aminata' }).expect(200);

    expect(reponse.body.prenom).toBe('Aminata');
    expect(reponse.body.poste).toBe('Développeuse');
    const changement = reponse.body.changement as ChangementDossier;
    expect(changement.statut).toBe('EN_ATTENTE');
    expect(changement.lignes).toEqual([
      { champ: 'poste', avant: 'Développeuse', apres: 'Architecte' },
    ]);
    // Le demandeur lit qu'il ne peut pas trancher, et pourquoi.
    expect(changement.actions).toMatchObject({ decider: false, annuler: true });
    expect(changement.actions.motif).toBe('PROPRE_DEMANDE');

    expect(await dossier()).toMatchObject({ jobTitle: 'Développeuse', firstName: 'Aminata' });

    const bandeau = await request(app.getHttpServer())
      .get(url(`/employes/${employeId}/changement`))
      .set('Cookie', cookieRh2)
      .expect(200);
    expect(bandeau.body.changement.id).toBe(changement.id);
    expect(bandeau.body.changement.actions.decider).toBe(true);
  });

  it('une valeur identique n’ouvre aucune demande', async () => {
    const reponse = await patcher({ poste: 'Développeuse', departementId: depId }).expect(200);
    expect(reponse.body.changement).toBeNull();
  });

  it('le demandeur ne peut pas approuver sa propre demande (403 consigné)', async () => {
    const changement = await demander({ poste: 'Architecte' });

    const refus = await geste(changement.id, 'approuver', cookieRh).expect(403);
    expect(refus.body.details).toEqual([{ field: 'demandeur', rule: 'changement-propre-demande' }]);
    expect((await dossier()).jobTitle).toBe('Développeuse');

    const traces = await runWithTenant(TENANT_A, () =>
      prisma.db.journalAudit.count({
        where: { resourceType: 'changement_dossier', action: 'acces_refuse' },
      }),
    );
    expect(traces).toBe(1);
  });

  it('un autre RH approuve : le changement s’applique, historique compris', async () => {
    const changement = await demander({ poste: 'Architecte', departementId: autreDepId });

    const approuve = await geste(changement.id, 'approuver', cookieRh2).expect(201);
    expect(approuve.body.statut).toBe('APPROUVEE');
    expect(approuve.body.decideur.id).toBeDefined();
    expect(await dossier()).toMatchObject({ jobTitle: 'Architecte', departmentId: autreDepId });

    const historique = await request(app.getHttpServer())
      .get(url(`/employes/${employeId}/historique`))
      .set('Cookie', cookieRh)
      .expect(200);
    expect(historique.body.length).toBeGreaterThan(0);

    // Une décision prise ne se reprend pas.
    const encore = await geste(changement.id, 'rejeter', cookieRh2, {
      motif: 'Trop tard pour refuser.',
    }).expect(409);
    expect(encore.body.details[0].rule).toBe('changement-deja-traitee');
  });

  it('une seule demande en attente par dossier (409)', async () => {
    await demander({ poste: 'Architecte' });
    const refus = await patcher({ departementId: autreDepId }).expect(409);
    expect(refus.body.details[0].rule).toBe('changement-deja-en-attente');
  });

  it('rejeter exige un motif ; le dossier ne bouge pas', async () => {
    const changement = await demander({ poste: 'Architecte' });

    await geste(changement.id, 'rejeter', cookieRh2, {}).expect(422);
    await geste(changement.id, 'rejeter', cookieRh2, { motif: 'court' }).expect(422);

    const rejete = await geste(changement.id, 'rejeter', cookieRh2, {
      motif: 'Le poste n’existe pas dans la grille.',
    }).expect(201);
    expect(rejete.body.statut).toBe('REJETEE');
    expect(rejete.body.motifRejet).toBe('Le poste n’existe pas dans la grille.');
    expect((await dossier()).jobTitle).toBe('Développeuse');
  });

  it('seul le demandeur retire sa demande', async () => {
    const changement = await demander({ poste: 'Architecte' });

    const refus = await geste(changement.id, 'annuler', cookieRh2).expect(403);
    expect(refus.body.details[0].rule).toBe('changement-annulation-reservee-demandeur');

    const retire = await geste(changement.id, 'annuler', cookieRh).expect(201);
    expect(retire.body.statut).toBe('ANNULEE');

    // Retirée, elle libère la place : une nouvelle demande peut être déposée.
    await demander({ poste: 'Architecte senior' });
  });

  it('la boucle de hiérarchie est rejouée à l’approbation', async () => {
    const changement = await demander({ managerId: tiersId });

    // Entre-temps, le tiers est rattaché à l'employé : approuver fermerait
    // une boucle employé → tiers → employé.
    await runWithTenant(TENANT_A, () =>
      prisma.db.employee.update({ where: { id: tiersId }, data: { managerId: employeId } }),
    );

    await geste(changement.id, 'approuver', cookieRh2).expect(409);

    const relu = await request(app.getHttpServer())
      .get(url(`/employes/changements/${changement.id}`))
      .set('Cookie', cookieRh2)
      .expect(200);
    // La transaction a tout défait : la demande attend toujours.
    expect(relu.body.statut).toBe('EN_ATTENTE');
    expect((await dossier()).managerId).toBe(chefId);
  });

  it('la file est réservée aux approbateurs', async () => {
    const changement = await demander({ poste: 'Architecte' });

    const file = await request(app.getHttpServer())
      .get(url('/employes/changements'))
      .set('Cookie', cookieRh2)
      .expect(200);
    expect(file.body.map((ligne: ChangementDossier) => ligne.id)).toEqual([changement.id]);

    await request(app.getHttpServer())
      .get(url('/employes/changements'))
      .set('Cookie', cookieManager)
      .expect(403);
  });

  it('une demande inconnue répond 404', async () => {
    await geste('00000000-0000-7000-8000-000000000000', 'approuver', cookieRh2).expect(404);
  });

  it('la base refuse qu’un demandeur tranche sa propre demande', async () => {
    const changement = await demander({ poste: 'Architecte' });
    await expect(
      runWithTenant(TENANT_A, () =>
        prisma.db.employeeChangeRequest.update({
          where: { id: changement.id },
          data: {
            status: 'APPROUVEE',
            decidedByUserId: changement.demandeur.id,
            decidedAt: new Date(),
          },
        }),
      ),
    ).rejects.toThrow(/employee_change_request_quatre_yeux/);
  });
});
