import { Test } from '@nestjs/testing';
import {
  PREFIXE_ANONYME,
  REFUS_DEJA_ANONYMISE,
  REFUS_DOSSIER_NON_PARTI,
  REFUS_TRAITEMENT_MANQUANT,
  ROLES,
  anonymiserDossier,
  type ApercuAnonymisation,
  type DemandeAcces,
  type LigneRapportRetention,
  type ExportPersonnel,
  type PolitiqueComplete,
  type RapportRetention,
  type ResumeExportPersonnel,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { FichiersService } from '../fichiers/fichiers.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';
import { RetentionWorker } from './retention.worker';

/**
 * Données et confidentialité (`HRP-099`, écran `CFG-PRV-001`).
 *
 * Montée telle qu'elle tourne : garde globale, isolation, portée, audit.
 *
 * Ce qui se vérifie ici et nulle part ailleurs : qu'un export ne contient
 * **aucune** donnée d'un tiers (`CA-8`) — éprouvé en passant le fichier
 * entier au crible du nom d'une collègue, et non champ par champ —, qu'une
 * anonymisation laisse debout congés et évaluations (`CA-3`), et qu'un
 * dossier encore en poste la refuse (`CA-7`).
 */
describe('Données et confidentialité', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let fichiers: FichiersService;
  let worker: RetentionWorker;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh = '';
  let cookieAdmin = '';
  let cookieAuditeur = '';
  let cookieSalarie = '';

  let socle: { siteId: string; departementId: string };
  let rhUserId = '';
  let partiId = '';
  let activeId = '';
  let collegueId = '';

  /** Le nom de la collègue : le crible de `CA-8`. Distinctif à dessein. */
  const NOM_COLLEGUE = 'Zorglubette';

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
          departmentId: socle.departementId,
          siteId: socle.siteId,
          status: 'ACTIVE',
          hireDate: new Date('2020-03-01T00:00:00.000Z'),
          ...surcharge,
        },
        select: { id: true },
      }),
    );

  const politique = async (cookie = cookieAdmin): Promise<PolitiqueComplete> =>
    (
      await request(app.getHttpServer())
        .get(url('/confidentialite/retention'))
        .set('Cookie', cookie)
        .expect(200)
    ).body as PolitiqueComplete;

  const regler = (categorie: string, mois: number | null, cookie = cookieAdmin) =>
    request(app.getHttpServer())
      .patch(url('/confidentialite/retention'))
      .set('Cookie', cookie)
      .send({ categorie, mois });

  const creerDemande = (corps: Record<string, unknown>, cookie = cookieAdmin) =>
    request(app.getHttpServer())
      .post(url('/confidentialite/demandes'))
      .set('Cookie', cookie)
      .send({
        employeId: partiId,
        type: 'ACCES',
        demandeur: 'Amina',
        recueLe: '2026-11-02',
        ...corps,
      });

  const journalDe = (action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({ where: { action }, orderBy: { occurredAt: 'asc' } }),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);
    fichiers = module.get(FichiersService);
    worker = module.get(RetentionWorker);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.privacyRequest.deleteMany({});
      await prisma.db.retentionPolicy.deleteMany({});
      await prisma.db.leaveBalanceMovement.deleteMany({});
      await prisma.db.leaveRequest.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.documentAccessLog.deleteMany({});
      await prisma.db.employeeDocument.deleteMany({});
      await prisma.db.file.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.user.deleteMany({});
    });
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
    const rh = await compte('rh@a.tn');
    rhUserId = rh;
    const admin = await compte('admin@a.tn');
    const auditeur = await compte('audit@a.tn');
    const salarie = await compte('salarie@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(admin, ROLES.TENANT_ADMIN);
      await attributions.assignSystemRole(auditeur, ROLES.AUDITOR);
      await attributions.assignSystemRole(salarie, ROLES.EMPLOYEE);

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
      const dep = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });
      socle = { siteId: site.id, departementId: dep.id };
    });

    partiId = (
      await creerDossier({
        employeeNumber: 'E-001',
        workEmail: 'partie@a.tn',
        status: 'LEFT',
        departureDate: new Date('2021-01-31T00:00:00.000Z'),
        userId: salarie,
        personalPhone: '+216 20 000 000',
      })
    ).id;
    activeId = (
      await creerDossier({ employeeNumber: 'E-002', workEmail: 'active@a.tn', firstName: 'Nour' })
    ).id;
    collegueId = (
      await creerDossier({
        employeeNumber: 'E-003',
        workEmail: 'collegue@a.tn',
        firstName: NOM_COLLEGUE,
        lastName: 'Distinctive',
      })
    ).id;

    cookieRh = `hrp_session=${(await auth.ouvrirSession(rh)).token}`;
    cookieAdmin = `hrp_session=${(await auth.ouvrirSession(admin)).token}`;
    cookieAuditeur = `hrp_session=${(await auth.ouvrirSession(auditeur)).token}`;
    cookieSalarie = `hrp_session=${(await auth.ouvrirSession(salarie)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Autorisation
  // -------------------------------------------------------------------------

  describe('autorisation', () => {
    it('refuse l’écran à un salarié, et l’ouvre en lecture seule à un auditeur', async () => {
      await request(app.getHttpServer())
        .get(url('/confidentialite/retention'))
        .set('Cookie', cookieSalarie)
        .expect(403);

      await request(app.getHttpServer())
        .get(url('/confidentialite/retention'))
        .set('Cookie', cookieAuditeur)
        .expect(200);

      // Lire, jamais écrire : c'est toute la raison d'être des deux
      // permissions (`HRP-034`, `HRP-077`).
      await regler('conges', 60, cookieAuditeur).expect(403);
    });

    it('refuse l’anonymisation à l’administrateur : elle est confiée aux rôles RH', async () => {
      await request(app.getHttpServer())
        .get(url(`/employes/${partiId}/donnees/anonymisation`))
        .set('Cookie', cookieAdmin)
        .expect(403);

      await request(app.getHttpServer())
        .get(url(`/employes/${partiId}/donnees/anonymisation`))
        .set('Cookie', cookieRh)
        .expect(200);
    });

    it('répond 404 sur une demande d’une autre entreprise, jamais 403', async () => {
      const ailleurs = await runWithoutTenant('témoin (test)', async () => {
        const site = await prisma.db.site.create({
          data: {
            tenantId: TENANT_B,
            code: 'SFAX',
            name: 'Sfax',
            country: 'TN',
            city: 'Sfax',
            timeZone: 'Africa/Tunis',
          },
          select: { id: true },
        });
        const dep = await prisma.db.department.create({
          data: { tenantId: TENANT_B, code: 'OPS', name: 'Ops' },
          select: { id: true },
        });
        const dossier = await prisma.db.employee.create({
          data: {
            tenantId: TENANT_B,
            employeeNumber: 'B-001',
            firstName: 'Témoin',
            lastName: 'de B',
            workEmail: 'temoin@b.tn',
            jobTitle: 'Ops',
            departmentId: dep.id,
            siteId: site.id,
            hireDate: new Date('2026-01-01T00:00:00.000Z'),
          },
          select: { id: true },
        });
        return prisma.db.privacyRequest.create({
          data: {
            tenantId: TENANT_B,
            employeeId: dossier.id,
            type: 'ACCES',
            requester: 'Témoin',
            receivedOn: new Date('2026-01-01T00:00:00.000Z'),
          },
          select: { id: true },
        });
      });

      await request(app.getHttpServer())
        .patch(url(`/confidentialite/demandes/${ailleurs.id}`))
        .set('Cookie', cookieAdmin)
        .send({ statut: 'TRAITEE', traitement: 'réponse de la batterie' })
        .expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-1, CA-5 — rétention
  // -------------------------------------------------------------------------

  describe('rétention — CA-1, CA-5', () => {
    it('rend les six catégories, réglées ou non, avec leur durée indicative', async () => {
      const vue = await politique();

      expect(vue.categories.map((ligne) => ligne.categorie)).toEqual([
        'dossier_employe',
        'documents',
        'conges',
        'evaluations',
        'journal_audit',
        'journaux_techniques',
      ]);
      // Rien n'est réglé : rien ne se purge, et l'écran le dit.
      expect(vue.categories.every((ligne) => ligne.mois === null)).toBe(true);
      expect(vue.categories[0]?.traitement).toBe('ANONYMISER');
      expect(vue.categories[0]?.moisIndicatifs).toBe(60);
    });

    it('règle une durée, puis la débranche — et ne consigne que ce qui change', async () => {
      await regler('conges', 36).expect(200);
      expect((await politique()).categories.find((l) => l.categorie === 'conges')?.mois).toBe(36);

      // Régler sur la même valeur n'est pas un geste (`HRP-039`).
      await regler('conges', 36).expect(200);
      expect(await journalDe(AUDIT_ACTIONS.MODIFIER)).toHaveLength(1);

      await regler('conges', null).expect(200);
      expect((await politique()).categories.find((l) => l.categorie === 'conges')?.mois).toBeNull();
    });

    it('refuse zéro mois, qui purgerait le jour même', async () => {
      await regler('conges', 0).expect(422);
    });

    it('annonce en aperçu exactement ce que le passage fera — CA-1', async () => {
      await regler('dossier_employe', 1).expect(200);

      const apercu = (
        await request(app.getHttpServer())
          .get(url('/confidentialite/retention/apercu'))
          .set('Cookie', cookieAdmin)
          .expect(200)
      ).body as RapportRetention;

      const annonce = apercu.categories.find((l) => l.categorie === 'dossier_employe');
      expect(annonce?.lignes).toBe(1);
      expect(annonce?.coupure).not.toBeNull();

      const rapports = await worker.passer();
      const fait = rapports[0]?.categories.find((l) => l.categorie === 'dossier_employe');
      expect(fait?.lignes).toBe(annonce?.lignes);
    });

    it('simule une durée que personne n’a encore réglée', async () => {
      const simuler = (categorie: string, mois: number | null) =>
        request(app.getHttpServer())
          .post(url('/confidentialite/retention/simuler'))
          .set('Cookie', cookieAdmin)
          .send({ categorie, mois })
          .expect(200);

      // Un dossier parti depuis 2021 : échu à un mois, pas à six cents.
      expect(((await simuler('dossier_employe', 1)).body as LigneRapportRetention).lignes).toBe(1);
      expect(((await simuler('dossier_employe', 600)).body as LigneRapportRetention).lignes).toBe(
        0,
      );

      // Et la simulation n'a rien écrit : la politique reste vierge.
      const apres = await politique();
      expect(apres.categories.find((l) => l.categorie === 'dossier_employe')?.mois).toBeNull();
    });

    it('purge le journal d’audit sous sa seule durée — CA-5', async () => {
      await runWithTenant(TENANT_A, async () => {
        await prisma.db.journalAudit.create({
          data: {
            tenantId: TENANT_A,
            actorRoles: [],
            resourceType: 'employe',
            resourceId: partiId,
            action: 'consulter',
            sensitiveFields: [],
            occurredAt: new Date('2019-01-01T00:00:00.000Z'),
          },
        });
      });

      // Les congés sont réglés court, le journal ne l'est pas : purger les
      // uns ne touche pas à l'autre.
      await regler('conges', 1).expect(200);
      await worker.passer();
      expect(
        await runWithoutTenant('contrôle (test)', () =>
          prisma.db.journalAudit.count({ where: { occurredAt: { lt: new Date('2020-01-01') } } }),
        ),
      ).toBe(1);

      await regler('journal_audit', 12).expect(200);
      await worker.passer();
      expect(
        await runWithoutTenant('contrôle (test)', () =>
          prisma.db.journalAudit.count({ where: { occurredAt: { lt: new Date('2020-01-01') } } }),
        ),
      ).toBe(0);
    });

    it('ne touche à rien tant qu’aucune durée n’est réglée', async () => {
      const rapports = await worker.passer();
      expect(rapports).toHaveLength(0);
      expect(
        await runWithoutTenant('contrôle (test)', () => prisma.db.employee.count({})),
      ).toBeGreaterThan(0);
    });

    it('laisse le rapport du passage au journal, sans acteur — CA-1', async () => {
      await regler('dossier_employe', 1).expect(200);
      await worker.passer();

      const entrees = await journalDe(AUDIT_ACTIONS.RETENTION_APPLIQUEE);
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.actorUserId).toBeNull();
      expect((entrees[0]?.after as { total: number }).total).toBe(1);

      const passages = (
        await request(app.getHttpServer())
          .get(url('/confidentialite/retention/passages'))
          .set('Cookie', cookieAdmin)
          .expect(200)
      ).body as RapportRetention[];
      expect(passages).toHaveLength(1);
      expect(passages[0]?.total).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-3, CA-4, CA-7 — anonymisation
  // -------------------------------------------------------------------------

  describe('anonymisation — CA-3, CA-4, CA-7', () => {
    const anonymiser = (id: string, confirmation: string, cookie = cookieRh) =>
      request(app.getHttpServer())
        .post(url(`/employes/${id}/donnees/anonymisation`))
        .set('Cookie', cookie)
        .send({ confirmation });

    it('refuse un dossier encore en poste — CA-7', async () => {
      const apercu = (
        await request(app.getHttpServer())
          .get(url(`/employes/${activeId}/donnees/anonymisation`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as ApercuAnonymisation;

      expect(apercu.refus).toBe(REFUS_DOSSIER_NON_PARTI);
      expect(apercu.irreversible).toBe(true);

      const refus = await anonymiser(activeId, 'E-002').expect(409);
      expect(refus.body.details?.[0]?.rule).toBe(REFUS_DOSSIER_NON_PARTI);
    });

    it('exige la confirmation du matricule, au serveur — CA-4', async () => {
      await anonymiser(partiId, 'E-999').expect(422);
      // Rien n'a bougé : une confirmation fausse n'anonymise pas à moitié.
      expect(
        await runWithoutTenant('contrôle (test)', () =>
          prisma.db.employee.findUnique({ where: { id: partiId }, select: { firstName: true } }),
        ),
      ).toEqual({ firstName: 'Amina' });
    });

    it('remplace les données identifiantes, garde les agrégats — CA-3', async () => {
      const typeConge = await runWithTenant(TENANT_A, () =>
        prisma.db.leaveType.create({
          data: {
            tenantId: TENANT_A,
            code: 'CP',
            name: 'Congés payés',
            color: '#2563eb',
            status: 'ACTIVE',
          },
          select: { id: true },
        }),
      );
      await runWithTenant(TENANT_A, () =>
        prisma.db.leaveRequest.create({
          data: {
            tenantId: TENANT_A,
            employeeId: partiId,
            leaveTypeId: typeConge.id,
            startDate: new Date('2020-06-01T00:00:00.000Z'),
            endDate: new Date('2020-06-05T00:00:00.000Z'),
            startHalf: 'MORNING',
            endHalf: 'AFTERNOON',
            halfDays: 10,
            status: 'APPROVED',
            decidedAt: new Date('2020-05-20T00:00:00.000Z'),
            decidedByUserId: rhUserId,
          },
        }),
      );

      await anonymiser(partiId, 'E-001').expect(201);

      const apres = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.employee.findUnique({
          where: { id: partiId },
          select: {
            employeeNumber: true,
            firstName: true,
            lastName: true,
            workEmail: true,
            personalPhone: true,
            customFields: true,
            anonymizedAt: true,
            departmentId: true,
            siteId: true,
            jobTitle: true,
            hireDate: true,
            departureDate: true,
            status: true,
          },
        }),
      );

      const attendu = anonymiserDossier(partiId);
      expect(apres?.employeeNumber).toBe(attendu.employeeNumber);
      expect(apres?.employeeNumber.startsWith(PREFIXE_ANONYME)).toBe(true);
      expect(apres?.workEmail).toBe(attendu.workEmail);
      expect(apres?.personalPhone).toBeNull();
      expect(apres?.customFields).toEqual({});
      expect(apres?.anonymizedAt).not.toBeNull();

      // Les agrégats : intacts (`CA-3`).
      expect(apres?.departmentId).toBe(socle.departementId);
      expect(apres?.jobTitle).toBe('Développeuse');
      expect(apres?.status).toBe('LEFT');

      // Les enregistrements rattachés existent toujours, avec leurs clés.
      expect(
        await runWithoutTenant('contrôle (test)', () =>
          prisma.db.leaveRequest.count({ where: { employeeId: partiId } }),
        ),
      ).toBe(1);

      // Le compte applicatif suit : l'adresse de connexion ne reste pas en
      // clair dans `app_user`.
      const compte = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.employee
          .findUnique({ where: { id: partiId }, select: { user: { select: { email: true } } } })
          .then((ligne) => ligne?.user),
      );
      expect(compte?.email).toBe(attendu.workEmail);
    });

    it('réécrit le nom recopié sur le parcours de ses anciens collaborateurs', async () => {
      await runWithTenant(TENANT_A, () =>
        prisma.db.employeeHistory.create({
          data: {
            tenantId: TENANT_A,
            employeeId: activeId,
            changeType: 'MANAGER',
            valueBefore: null,
            valueAfter: 'Amina Ben Salah',
            valueAfterRef: partiId,
            effectiveDate: new Date('2020-05-01T00:00:00.000Z'),
            appliedAt: new Date('2020-05-01T00:00:00.000Z'),
          },
        }),
      );

      await anonymiser(partiId, 'E-001').expect(201);

      const ligne = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.employeeHistory.findFirst({
          where: { employeeId: activeId },
          select: { valueAfter: true },
        }),
      );
      // Sans cela, l'anonymisation aurait été annoncée et non faite.
      expect(ligne?.valueAfter).not.toContain('Amina');
      expect(ligne?.valueAfter).toBe(anonymiserDossier(partiId).lastName);
    });

    it('ne se rejoue pas : l’opération est irréversible — CA-4', async () => {
      await anonymiser(partiId, 'E-001').expect(201);

      const encore = await anonymiser(partiId, anonymiserDossier(partiId).employeeNumber);
      expect(encore.status).toBe(409);
      expect(encore.body.details?.[0]?.rule).toBe(REFUS_DEJA_ANONYMISE);
    });

    it('consigne l’anonymisation sans recopier le nom effacé', async () => {
      await anonymiser(partiId, 'E-001').expect(201);

      const entrees = await journalDe(AUDIT_ACTIONS.ANONYMISER);
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.resourceType).toBe(AUDIT_RESOURCES.EMPLOYE);
      expect(entrees[0]?.before).toBeNull();
      expect(JSON.stringify(entrees[0]?.after)).not.toContain('Amina');
    });

    it('anonymise les dossiers échus à la tâche de rétention — CA-1', async () => {
      await regler('dossier_employe', 1).expect(200);
      await worker.passer();

      const apres = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.employee.findUnique({
          where: { id: partiId },
          select: { anonymizedAt: true },
        }),
      );
      expect(apres?.anonymizedAt).not.toBeNull();

      // Le dossier encore en poste n'est pas touché, quelle que soit la durée.
      const active = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.employee.findUnique({ where: { id: activeId }, select: { firstName: true } }),
      );
      expect(active?.firstName).toBe('Nour');
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — le registre
  // -------------------------------------------------------------------------

  describe('registre des demandes — CA-6', () => {
    it('enregistre une demande avec sa date, son demandeur et son délai', async () => {
      const creee = (await creerDemande({}).expect(201)).body as DemandeAcces;

      expect(creee.statut).toBe('RECUE');
      expect(creee.demandeur).toBe('Amina');
      expect(creee.recueLe).toBe('2026-11-02');
      expect(creee.repondueLe).toBeNull();
      expect(creee.delaiJours).toBeGreaterThanOrEqual(0);
    });

    it('refuse de fermer une demande sans dire ce qu’on a répondu', async () => {
      const creee = (await creerDemande({}).expect(201)).body as DemandeAcces;

      const refus = await request(app.getHttpServer())
        .patch(url(`/confidentialite/demandes/${creee.id}`))
        .set('Cookie', cookieAdmin)
        .send({ statut: 'TRAITEE' })
        .expect(422);
      expect(refus.body.details?.[0]?.rule).toBe(REFUS_TRAITEMENT_MANQUANT);
    });

    it('pose la date de réponse à la fermeture, et jamais le client', async () => {
      const creee = (await creerDemande({}).expect(201)).body as DemandeAcces;

      const close = (
        await request(app.getHttpServer())
          .patch(url(`/confidentialite/demandes/${creee.id}`))
          .set('Cookie', cookieAdmin)
          .send({ statut: 'REFUSEE', traitement: 'conservation légale en cours' })
          .expect(200)
      ).body as DemandeAcces;

      expect(close.repondueLe).not.toBeNull();
      expect(close.traitement).toBe('conservation légale en cours');
      // Close : jamais « en retard », même traitée tardivement.
      expect(close.enRetard).toBe(false);

      // Antidater n'est pas une option : le schéma refuse le champ.
      await request(app.getHttpServer())
        .patch(url(`/confidentialite/demandes/${creee.id}`))
        .set('Cookie', cookieAdmin)
        .send({ statut: 'TRAITEE', traitement: 'réponse remise', repondueLe: '2020-01-01' })
        .expect(422);
    });

    it('retire le nom du dossier anonymisé, et garde la ligne du registre', async () => {
      const creee = (await creerDemande({}).expect(201)).body as DemandeAcces;
      expect(creee.employeNom).toBe('Amina Ben Salah');

      await request(app.getHttpServer())
        .post(url(`/employes/${partiId}/donnees/anonymisation`))
        .set('Cookie', cookieRh)
        .send({ confirmation: 'E-001' })
        .expect(201);

      const registre = (
        await request(app.getHttpServer())
          .get(url('/confidentialite/demandes'))
          .set('Cookie', cookieAdmin)
          .expect(200)
      ).body as DemandeAcces[];

      expect(registre).toHaveLength(1);
      expect(registre[0]?.id).toBe(creee.id);
      expect(registre[0]?.employeNom).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // CA-2, CA-8 — export personnel
  // -------------------------------------------------------------------------

  describe('export personnel — CA-2, CA-8', () => {
    const exporter = async (cookie = cookieRh): Promise<ResumeExportPersonnel> => {
      const demande = (await creerDemande({}).expect(201)).body as DemandeAcces;
      const reponse = await request(app.getHttpServer())
        .post(url(`/confidentialite/demandes/${demande.id}/export`))
        .set('Cookie', cookie)
        .expect(201);
      return reponse.body as ResumeExportPersonnel;
    };

    const relire = async (fichierId: string): Promise<ExportPersonnel> =>
      JSON.parse(
        (await runWithTenant(TENANT_A, () => fichiers.contenu(fichierId))).octets.toString('utf8'),
      ) as ExportPersonnel;

    it('produit un fichier lisible, rangé dans le stockage, et le trace — CA-2', async () => {
      const resume = await exporter();

      expect(resume.nomFichier).toMatch(/^donnees-personnelles-E-001-\d{4}-\d{2}-\d{2}\.json$/);
      expect(resume.tailleOctets).toBeGreaterThan(0);

      const contenu = await relire(resume.fichierId);
      expect(contenu.informations.matricule).toBe('E-001');
      expect(contenu.informations.telephonePersonnel).toBe('+216 20 000 000');

      const entrees = await journalDe(AUDIT_ACTIONS.EXPORT_PERSONNEL);
      expect(entrees).toHaveLength(1);
      expect((entrees[0]?.after as { demandeId: string }).demandeId).toBe(resume.demandeId);
    });

    it('ne contient aucune donnée d’un tiers — CA-8', async () => {
      // Une collègue au nom distinctif, avec son propre congé et son propre
      // document : si le moindre chemin de l'export la laissait entrer, le
      // crible ci-dessous la trouverait.
      const typeConge = await runWithTenant(TENANT_A, () =>
        prisma.db.leaveType.create({
          data: {
            tenantId: TENANT_A,
            code: 'CP',
            name: 'Congés payés',
            color: '#2563eb',
            status: 'ACTIVE',
          },
          select: { id: true },
        }),
      );
      await runWithTenant(TENANT_A, () =>
        prisma.db.leaveRequest.create({
          data: {
            tenantId: TENANT_A,
            employeeId: collegueId,
            leaveTypeId: typeConge.id,
            startDate: new Date('2026-06-01T00:00:00.000Z'),
            endDate: new Date('2026-06-05T00:00:00.000Z'),
            startHalf: 'MORNING',
            endHalf: 'AFTERNOON',
            halfDays: 10,
            status: 'APPROVED',
            decidedAt: new Date('2026-05-20T00:00:00.000Z'),
            decidedByUserId: rhUserId,
          },
        }),
      );

      const resume = await exporter();
      const brut = JSON.stringify(await relire(resume.fichierId));

      expect(brut).not.toContain(NOM_COLLEGUE);
      expect(brut).not.toContain(collegueId);
      expect(brut).not.toContain('collegue@a.tn');
      // Ni le dossier de la troisième personne.
      expect(brut).not.toContain('Nour');
    });

    it('refuse l’export à qui ne détient pas le droit, et sans écrire de fichier', async () => {
      const demande = (await creerDemande({}).expect(201)).body as DemandeAcces;

      await request(app.getHttpServer())
        .post(url(`/confidentialite/demandes/${demande.id}/export`))
        .set('Cookie', cookieAdmin)
        .expect(403);

      expect(
        await runWithoutTenant('contrôle (test)', () =>
          prisma.db.file.count({ where: { domain: 'export_personnel' } }),
        ),
      ).toBe(0);
    });
  });
});
