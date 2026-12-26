import { Test } from '@nestjs/testing';
import { ROLES, SCOPES, type ActionPilotage, type ActionsDuJour } from '@hrp/shared';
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
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * « À traiter aujourd'hui » — le centre d'actions des RH.
 *
 * Tout passe par le **contrôleur**, cookie compris : la question est celle du
 * droit, de la portée et des sections gardées, et l'éprouver sur le service
 * aurait éprouvé le mauvais chemin (`HRP-080`).
 */
describe('Centre d’actions RH — GET /pilotage/actions', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const jourDans = (jours: number) =>
    new Date(Date.now() + jours * 86_400_000).toISOString().slice(0, 10);
  const date = (jour: string) => new Date(`${jour}T00:00:00.000Z`);

  let cookieRh = '';
  let cookieRhProduit = '';
  let cookieCharge = '';
  let cookieManager = '';
  let cookieSalarie = '';
  let cookieAuditeur = '';
  let compteManager = '';
  let compteRhProduit = '';
  let site = '';
  let depProduit = '';
  let depCommerce = '';
  let typeConge = '';
  let dossierProduit = '';
  let dossierCommerce = '';

  const lire = async (cookie: string): Promise<ActionsDuJour> =>
    (
      await request(app.getHttpServer())
        .get(url('/pilotage/actions'))
        .set('Cookie', cookie)
        .expect(200)
    ).body as ActionsDuJour;

  const section = (vue: ActionsDuJour, source: string): readonly ActionPilotage[] | undefined => {
    const trouvee = vue.sections.find((s) => s.source === source);
    if (!trouvee) return undefined;
    if (trouvee.actions.etat !== 'ok') throw new Error(`section ${source} en échec`);
    return trouvee.actions.valeur;
  };

  const dossier = async (
    matricule: string,
    departementId: string,
    options: { userId?: string; managerId?: string } = {},
  ): Promise<string> =>
    runWithTenant(
      TENANT_A,
      async () =>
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
              departmentId: departementId,
              status: 'ACTIVE',
              hireDate: date('2020-01-01'),
              ...(options.userId ? { userId: options.userId } : {}),
              ...(options.managerId ? { managerId: options.managerId } : {}),
            },
            select: { id: true },
          })
        ).id,
    );

  const demandeEnAttente = (
    employeId: string,
    options: { soumiseIlYA: number; debutDans: number; valideur?: string },
  ) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.leaveRequest.create({
        data: {
          tenantId: TENANT_A,
          employeeId: employeId,
          leaveTypeId: typeConge,
          startDate: date(jourDans(options.debutDans)),
          endDate: date(jourDans(options.debutDans + 2)),
          halfDays: 6,
          status: 'PENDING',
          submittedAt: new Date(Date.now() - options.soumiseIlYA * 86_400_000),
          ...(options.valideur
            ? { approverUserId: options.valideur, approverSource: 'MANAGER' as const }
            : { approverSource: 'HR' as const }),
        },
        select: { id: true },
      }),
    );

  // Le demandeur n'est pas le lecteur par défaut : une demande qu'on a
  // déposée soi-même n'est pas une action pour soi (quatre yeux).
  const changementEnAttente = (employeId: string, creeIlYA: number, demandeur = compteManager) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.employeeChangeRequest.create({
        data: {
          tenantId: TENANT_A,
          employeeId: employeId,
          before: { jobTitle: 'Ingénieure' },
          changes: { jobTitle: 'Ingénieure principale' },
          requestedByUserId: demandeur,
          createdAt: new Date(Date.now() - creeIlYA * 86_400_000),
        },
        select: { id: true },
      }),
    );

  const document = (employeId: string, expireLe: string) =>
    runWithTenant(TENANT_A, async () => {
      const fichier = await prisma.db.file.create({
        data: {
          tenantId: TENANT_A,
          storageKey: `tenant/${TENANT_A}/employe_document/2026/${crypto.randomUUID()}`,
          originalName: 'piece.pdf',
          fileType: 'PDF',
          sizeBytes: 1_024,
          checksum: 'a'.repeat(64),
          domain: 'employe_document',
        },
        select: { id: true },
      });
      await prisma.db.employeeDocument.create({
        data: {
          tenantId: TENANT_A,
          employeeId: employeId,
          fileId: fichier.id,
          title: 'Titre de séjour',
          category: 'AUTRE',
          expiresOn: date(expireLe),
        },
      });
    });

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const compte = async (
      email: string,
      role?: string,
      portee?: { scope: string; ref: string },
    ) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      if (role) {
        await runWithTenant(TENANT_A, () =>
          attributions.assignSystemRole(id, role, portee?.scope as never, portee?.ref ?? null),
        );
      }
      return id;
    };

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
      depProduit = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
          select: { id: true },
        })
      ).id;
      depCommerce = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'COM', name: 'Commerce' },
          select: { id: true },
        })
      ).id;
      typeConge = (
        await prisma.db.leaveType.create({
          data: { tenantId: TENANT_A, code: 'CP', name: 'Congé payé', color: '#2e7d32' },
          select: { id: true },
        })
      ).id;
    });

    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const rhProduit = await compte('rh-produit@a.tn', ROLES.HR_MANAGER, {
      scope: SCOPES.DEPARTEMENT,
      ref: depProduit,
    });
    const charge = await compte('charge@a.tn', ROLES.HR_OFFICER, {
      scope: SCOPES.DEPARTEMENT,
      ref: depProduit,
    });
    compteManager = await compte('manager@a.tn', ROLES.MANAGER);
    const salarie = await compte('salarie@a.tn');
    const auditeur = await compte('auditeur@a.tn', ROLES.AUDITOR);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    compteRhProduit = rhProduit;
    cookieRh = await cookie(rh);
    cookieRhProduit = await cookie(rhProduit);
    cookieCharge = await cookie(charge);
    cookieManager = await cookie(compteManager);
    cookieSalarie = await cookie(salarie);
    cookieAuditeur = await cookie(auditeur);

    const dossierManager = await dossier('M-001', depProduit, { userId: compteManager });
    await dossier('S-001', depProduit, { userId: salarie });
    dossierProduit = await dossier('E-001', depProduit, { managerId: dossierManager });
    dossierCommerce = await dossier('E-002', depCommerce);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.leaveRequest.deleteMany({});
      await prisma.db.checklist.deleteMany({});
      await prisma.db.employeeDocument.deleteMany({});
      await prisma.db.employeeChangeRequest.deleteMany({});
    });
  });

  // -------------------------------------------------------------------------
  // Le droit
  // -------------------------------------------------------------------------

  it.each([
    ['un salarié', () => cookieSalarie],
    ['un manager', () => cookieManager],
    ['un auditeur', () => cookieAuditeur],
  ])('refuse %s en 403 — l’écran est celui des RH', async (_nom, cookie) => {
    await request(app.getHttpServer())
      .get(url('/pilotage/actions'))
      .set('Cookie', cookie())
      .expect(403);
  });

  it('refuse sans session en 401', async () => {
    await request(app.getHttpServer()).get(url('/pilotage/actions')).expect(401);
  });

  // -------------------------------------------------------------------------
  // Tout est vert
  // -------------------------------------------------------------------------

  it('dit « à jour » quand rien n’attend, avec ses cinq sections lisibles', async () => {
    const vue = await lire(cookieRh);

    expect(vue.aJour).toBe(true);
    expect(vue.compte).toEqual({ EN_RETARD: 0, AUJOURDHUI: 0, BIENTOT: 0 });
    expect(vue.sections.map((s) => s.source)).toEqual([
      'CONGES',
      'EVALUATIONS',
      'CHECKLISTS',
      'DOCUMENTS',
      'MODIFICATIONS_DOSSIER',
    ]);
    for (const s of vue.sections) expect(s.actions).toEqual({ etat: 'ok', valeur: [] });
  });

  // -------------------------------------------------------------------------
  // Qui doit agir, et pour quand
  // -------------------------------------------------------------------------

  it('nomme le manager qui doit valider, et les RH pour ce qui leur revient', async () => {
    const enRetard = await demandeEnAttente(dossierProduit, {
      soumiseIlYA: 3,
      debutDans: 20,
      valideur: compteManager,
    });
    await demandeEnAttente(dossierCommerce, { soumiseIlYA: 0, debutDans: 1 });

    const vue = await lire(cookieRh);
    const conges = section(vue, 'CONGES') ?? [];

    expect(vue.aJour).toBe(false);
    expect(conges.map((a) => [a.responsable, a.severite, a.nombre])).toEqual([
      [{ type: 'PERSONNE', id: compteManager, nom: 'Témoin M-001' }, 'EN_RETARD', 1],
      [{ type: 'RH' }, 'AUJOURDHUI', 1],
    ]);
    expect(conges[0]?.elements[0]).toMatchObject({
      id: enRetard.id,
      libelle: 'Témoin E-001',
      lien: `/conges/${enRetard.id}`,
      // L'échéance est le jour de la relance : deux jours après la soumission.
      echeance: jourDans(-1),
    });
  });

  it('montre « bientôt » sans rougir l’écran', async () => {
    await demandeEnAttente(dossierProduit, {
      soumiseIlYA: 0,
      debutDans: 30,
      valideur: compteManager,
    });

    const vue = await lire(cookieRh);

    expect(vue.aJour).toBe(true);
    expect(vue.compte.BIENTOT).toBe(1);
  });

  it('confie aux RH une tâche de checklist sans titulaire, échue', async () => {
    await runWithTenant(TENANT_A, () =>
      prisma.db.checklist.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierProduit,
          type: 'INTEGRATION',
          referenceDate: date(jourDans(-5)),
          tasks: {
            create: [
              {
                tenantId: TENANT_A,
                label: 'Remettre le badge',
                dueDate: date(jourDans(-2)),
                position: 0,
              },
              // Hors de l'horizon d'une semaine : rien à dire aujourd'hui.
              {
                tenantId: TENANT_A,
                label: 'Point à un mois',
                dueDate: date(jourDans(25)),
                position: 1,
              },
            ],
          },
        },
      }),
    );

    const checklists = section(await lire(cookieRh), 'CHECKLISTS') ?? [];

    expect(checklists).toHaveLength(1);
    expect(checklists[0]).toMatchObject({
      responsable: { type: 'PERSONNE_A_DESIGNER' },
      severite: 'EN_RETARD',
      nombre: 1,
    });
    expect(checklists[0]?.elements[0]).toMatchObject({
      libelle: 'Remettre le badge',
      sujet: 'Témoin E-001',
      lien: `/employes/${dossierProduit}?onglet=checklists`,
    });
  });

  it('signale un document expiré aux RH', async () => {
    await document(dossierProduit, jourDans(-3));
    await document(dossierProduit, jourDans(90));

    const documents = section(await lire(cookieRh), 'DOCUMENTS') ?? [];

    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      responsable: { type: 'RH' },
      severite: 'EN_RETARD',
      nombre: 1,
    });
  });

  it('confie aux RH une modification de dossier qui attend son approbation', async () => {
    const ancienne = await changementEnAttente(dossierProduit, 3);
    await changementEnAttente(dossierCommerce, 0);

    const vue = await lire(cookieRh);
    const modifications = section(vue, 'MODIFICATIONS_DOSSIER') ?? [];

    expect(vue.aJour).toBe(false);
    // Une demande qui a dépassé le délai de traitement est en retard ; la
    // plus récente est à traiter aujourd'hui. Les deux vont « aux RH ».
    expect(modifications).toHaveLength(1);
    expect(modifications[0]).toMatchObject({
      responsable: { type: 'RH' },
      severite: 'EN_RETARD',
      nombre: 2,
      lien: '/employes/changements',
    });
    expect(modifications[0]?.elements.map((e) => e.severite).sort()).toEqual([
      'AUJOURDHUI',
      'EN_RETARD',
    ]);
    expect(modifications[0]?.elements.find((e) => e.id === ancienne.id)).toMatchObject({
      libelle: 'Témoin E-001',
      lien: `/employes/${dossierProduit}`,
      echeance: jourDans(-1),
    });

    // La portée de la route s'applique : le RH du Produit ne voit pas celle
    // du Commerce.
    const produit = section(await lire(cookieRhProduit), 'MODIFICATIONS_DOSSIER') ?? [];
    expect(produit[0]?.elements.map((e) => e.id)).toEqual([ancienne.id]);
  });

  it('n’annonce pas à un RH la modification qu’il a lui-même demandée', async () => {
    const sienne = await changementEnAttente(dossierProduit, 1, compteRhProduit);

    // Il ne peut pas la trancher : elle n'est pas « à faire » pour lui…
    const produit = section(await lire(cookieRhProduit), 'MODIFICATIONS_DOSSIER') ?? [];
    expect(produit.flatMap((groupe) => groupe.elements.map((e) => e.id))).toEqual([]);

    // … mais elle l'est pour un autre responsable RH.
    const autre = section(await lire(cookieRh), 'MODIFICATIONS_DOSSIER') ?? [];
    expect(autre.flatMap((groupe) => groupe.elements.map((e) => e.id))).toEqual([sienne.id]);
  });

  // -------------------------------------------------------------------------
  // La portée et les sections gardées
  // -------------------------------------------------------------------------

  it('applique la portée de la route : un RH de département ne voit que le sien', async () => {
    await demandeEnAttente(dossierProduit, {
      soumiseIlYA: 3,
      debutDans: 20,
      valideur: compteManager,
    });
    await demandeEnAttente(dossierCommerce, { soumiseIlYA: 3, debutDans: 20 });
    await document(dossierCommerce, jourDans(-3));

    const vue = await lire(cookieRhProduit);

    expect((section(vue, 'CONGES') ?? []).map((a) => a.responsable.type)).toEqual(['PERSONNE']);
    expect(section(vue, 'DOCUMENTS')).toEqual([]);
  });

  it('omet une section dont l’appelant ne détient pas la permission', async () => {
    await demandeEnAttente(dossierProduit, {
      soumiseIlYA: 3,
      debutDans: 20,
      valideur: compteManager,
    });

    // Le chargé RH n'a pas `conges.demande.valider` : la section est
    // **absente**, pas vide — vide dirait « rien à faire ».
    const vue = await lire(cookieCharge);
    expect(vue.sections.map((s) => s.source)).not.toContain('CONGES');
    expect(vue.sections.map((s) => s.source)).toContain('CHECKLISTS');
  });
});
