import { Test } from '@nestjs/testing';
import {
  COLONNES_EXPORT_PAIE,
  CSV_BOM,
  ERROR_CODES,
  NOTIFICATION_TYPES,
  QUOTA_APPELS_SERVICE,
  REFUS_PAIE,
  ROLES,
  SCOPES,
  decalerDeJours,
  type ApercuExportPaie,
  type ExportPaie,
  type FluxPaie,
  type JetonServiceCree,
  type JetonServiceVue,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { flushAuditEvents } from '../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { genererJeton } from './jeton-service';

/**
 * Intégration paie, par l'API (`HRP-134`).
 *
 *  • `CA-1` — la période est celle de l'**enregistrement** : un congé validé
 *    en novembre pour janvier part dans l'export de novembre ;
 *  • `CA-7` — une annulation postérieure à un export clos tombe dans
 *    l'export suivant comme une **correction**, et l'export clos se rejoue à
 *    l'identique ;
 *  • `CA-2`, `CA-4` — jeton : empreinte seule, valeur rendue une fois,
 *    périmètre fermé, expiration obligatoire, révocation sans retour ;
 *  • `CA-3`, `CA-5` — un jeton n'ouvre que l'API de service, et rien d'une
 *    autre entreprise ; une session n'ouvre pas l'API de service ;
 *  • `CA-6`, `CA-8`, `CA-9` — trace par appel avec son volume, lecture
 *    seule déclarée (405 avant toute authentification), quota par jeton.
 *
 * Tout passe par le **contrôleur**, middlewares compris : le jeton efface
 * l'acteur du cookie et ouvre l'isolation, et l'éprouver sur le service
 * aurait éprouvé le mauvais chemin (`HRP-080`).
 */
describe('HRP-134 — intégration paie', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const aujourdhui = () => new Date().toISOString().slice(0, 10);
  const dans = (jours: number) => decalerDeJours(aujourdhui(), jours);

  let cookieAdmin = '';
  let cookieAdminB = '';
  let cookieRh = '';
  let cookieRhAilleurs = '';
  let cookieSalarie = '';
  let compteAdmin = '';
  let compteRh = '';

  let jeton = '';
  let jetonId = '';
  let jetonB = '';

  let demandeAnnulee = '';
  let primeAutorisee = '';

  const journal = async (action: string, ressource: string, tenantId: string = TENANT_A) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { tenantId, action, resourceType: ressource },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  const service = (chemin: string, valeur: string = jeton) =>
    request(app.getHttpServer())
      .get(url(`/service/paie${chemin}`))
      .set('Authorization', `Bearer ${valeur}`);

  const emettre = (cookie: string, corps: object) =>
    request(app.getHttpServer())
      .post(url('/administration/jetons-service'))
      .set('Cookie', cookie)
      .send(corps);

  const elements = async (du: string, au: string, valeur: string = jeton) => {
    const res = await service(`/elements?du=${du}&au=${au}&format=json`, valeur);
    expect(res.status).toBe(200);
    return res.body as ExportPaie;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    const auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);
    const roles = module.get(RolesService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => roles.provisionSystemRoles());
    await runWithTenant(TENANT_B, () => roles.provisionSystemRoles());

    const compte = async (
      tenantId: string,
      email: string,
      role?: string,
      portee?: { scope: (typeof SCOPES)[keyof typeof SCOPES]; ref: string },
    ) => {
      const id = (await auth.createUser({ tenantId, email, password: MOT_DE_PASSE })).id;
      if (role !== undefined) {
        await runWithTenant(tenantId, () =>
          attributions.assignSystemRole(id, role, portee?.scope, portee?.ref ?? null),
        );
      }
      return id;
    };
    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;

    /*
     * Le registre des soldes de l'entreprise A, horodaté à la main :
     *
     *  • 3 nov.  — réservation de la demande R1 (absence de janvier 2027) ;
     *  • 5 nov.  — validation de R1 : libération puis prise, **au même instant** ;
     *  • 10 nov. — réservation de R2 ; 12 nov. — R2 retirée (libération sans prise) ;
     *  • 20 nov. — prime autorisée de Béchir ;
     *  • 2 déc.  — R1 annulée : libération **postérieure** à la prise.
     */
    let compteRecommandeur = '';
    await runWithTenant(TENANT_A, async () => {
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
      const departement = async (code: string) =>
        (
          await prisma.db.department.create({
            data: { tenantId: TENANT_A, code, name: code },
            select: { id: true },
          })
        ).id;
      const depProduit = await departement('PROD');
      const depAilleurs = await departement('AILLEURS');

      const dossier = async (matricule: string, prenom: string, nom: string) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: prenom,
              lastName: nom,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: site.id,
              departmentId: depProduit,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
            },
            select: { id: true },
          })
        ).id;
      const amel = await dossier('E-001', 'Amel', 'Arfaoui');
      const bechir = await dossier('E-002', 'Béchir', 'Ben Ali');

      const type = await prisma.db.leaveType.create({
        data: { tenantId: TENANT_A, code: 'CP', name: 'Congés payés', color: '#2266aa' },
        select: { id: true },
      });

      const demande = async (employeeId: string, debut: string, fin: string, demi: number) =>
        (
          await prisma.db.leaveRequest.create({
            data: {
              tenantId: TENANT_A,
              employeeId,
              leaveTypeId: type.id,
              startDate: new Date(`${debut}T00:00:00.000Z`),
              endDate: new Date(`${fin}T00:00:00.000Z`),
              halfDays: demi,
            },
            select: { id: true },
          })
        ).id;
      const mouvement = async (
        employeeId: string,
        nature: 'RESERVATION' | 'LIBERATION' | 'PRISE' | 'ACQUISITION',
        quantite: number,
        le: string,
        requestId: string | null,
      ) =>
        prisma.db.leaveBalanceMovement.create({
          data: {
            tenantId: TENANT_A,
            employeeId,
            leaveTypeId: type.id,
            nature,
            quantityHalfDays: quantite,
            effectiveOn: new Date(`${le.slice(0, 10)}T00:00:00.000Z`),
            requestId,
            createdAt: new Date(le),
          },
        });

      demandeAnnulee = await demande(amel, '2027-01-04', '2027-01-08', 10);
      await mouvement(amel, 'ACQUISITION', 5, '2026-11-01T01:00:00.000Z', null);
      await mouvement(amel, 'RESERVATION', -10, '2026-11-03T10:00:00.000Z', demandeAnnulee);
      await mouvement(amel, 'LIBERATION', 10, '2026-11-05T10:00:00.000Z', demandeAnnulee);
      await mouvement(amel, 'PRISE', -10, '2026-11-05T10:00:00.000Z', demandeAnnulee);
      await mouvement(amel, 'LIBERATION', 10, '2026-12-02T09:00:00.000Z', demandeAnnulee);

      const retiree = await demande(bechir, '2026-11-16', '2026-11-17', 4);
      await mouvement(bechir, 'RESERVATION', -4, '2026-11-10T08:00:00.000Z', retiree);
      await mouvement(bechir, 'LIBERATION', 4, '2026-11-12T08:00:00.000Z', retiree);

      const grille = await prisma.db.evaluationTemplate.create({
        data: {
          tenantId: TENANT_A,
          name: 'Grille 2026',
          scaleMin: 1,
          scaleMax: 5,
          scaleStep: 'UNIT',
          criteria: {
            create: [{ tenantId: TENANT_A, label: 'Qualité', weight: 10_000, position: 0 }],
          },
        },
        select: { id: true },
      });
      const campagne = await prisma.db.evaluationCampaign.create({
        data: {
          tenantId: TENANT_A,
          name: 'Entretiens 2026',
          templateId: grille.id,
          periodStart: new Date('2026-01-01T00:00:00.000Z'),
          periodEnd: new Date('2026-06-30T00:00:00.000Z'),
          opensOn: new Date('2026-07-01T00:00:00.000Z'),
          closesOn: new Date('2026-07-31T00:00:00.000Z'),
        },
        select: { id: true },
      });

      compteRecommandeur = (
        await auth.createUser({ tenantId: TENANT_A, email: 'manager@a.tn', password: MOT_DE_PASSE })
      ).id;
      primeAutorisee = (
        await prisma.db.bonusRecommendation.create({
          data: {
            tenantId: TENANT_A,
            campaignId: campagne.id,
            employeeId: bechir,
            departmentId: depProduit,
            recommenderUserId: compteRecommandeur,
            status: 'AUTORISEE',
            amountCents: 150_000,
            justification: 'Montant arrêté en comité, faute de calcul.',
            authorizedAt: new Date('2026-11-20T12:00:00.000Z'),
          },
          select: { id: true },
        })
      ).id;
      // Une prime encore en brouillon ne sort pas.
      await prisma.db.bonusRecommendation.create({
        data: {
          tenantId: TENANT_A,
          campaignId: campagne.id,
          employeeId: amel,
          departmentId: depProduit,
          recommenderUserId: compteRecommandeur,
        },
      });

      compteRh = await compte(TENANT_A, 'rh@a.tn', ROLES.HR_MANAGER);
      // Le même rôle, porté sur un département où personne ne travaille.
      cookieRhAilleurs = await cookie(
        await compte(TENANT_A, 'rh-ailleurs@a.tn', ROLES.HR_MANAGER, {
          scope: SCOPES.DEPARTEMENT,
          ref: depAilleurs,
        }),
      );
    });

    // L'entreprise B a un salarié au même registre, et le sien seulement.
    await runWithTenant(TENANT_B, async () => {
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
        data: { tenantId: TENANT_B, code: 'B', name: 'B' },
        select: { id: true },
      });
      const employe = await prisma.db.employee.create({
        data: {
          tenantId: TENANT_B,
          employeeNumber: 'B-777',
          firstName: 'Bassem',
          lastName: 'Bouaziz',
          workEmail: 'b-777@b.tn',
          jobTitle: 'Comptable',
          siteId: site.id,
          departmentId: dep.id,
          status: 'ACTIVE',
          hireDate: new Date('2020-01-01T00:00:00.000Z'),
        },
        select: { id: true },
      });
      const type = await prisma.db.leaveType.create({
        data: { tenantId: TENANT_B, code: 'CP', name: 'Congés B', color: '#2266aa' },
        select: { id: true },
      });
      const demande = await prisma.db.leaveRequest.create({
        data: {
          tenantId: TENANT_B,
          employeeId: employe.id,
          leaveTypeId: type.id,
          startDate: new Date('2026-11-23T00:00:00.000Z'),
          endDate: new Date('2026-11-23T00:00:00.000Z'),
          halfDays: 2,
        },
        select: { id: true },
      });
      await prisma.db.leaveBalanceMovement.create({
        data: {
          tenantId: TENANT_B,
          employeeId: employe.id,
          leaveTypeId: type.id,
          nature: 'PRISE',
          quantityHalfDays: -2,
          effectiveOn: new Date('2026-11-23T00:00:00.000Z'),
          requestId: demande.id,
          createdAt: new Date('2026-11-15T09:00:00.000Z'),
        },
      });
    });

    compteAdmin = await compte(TENANT_A, 'admin@a.tn', ROLES.TENANT_ADMIN);
    cookieAdmin = await cookie(compteAdmin);
    cookieAdminB = await cookie(await compte(TENANT_B, 'admin@b.tn', ROLES.TENANT_ADMIN));
    cookieRh = await cookie(compteRh);
    cookieSalarie = await cookie(await compte(TENANT_A, 'salarie@a.tn'));

    const cree = await emettre(cookieAdmin, {
      nom: 'Logiciel de paie',
      perimetres: ['paie.lecture'],
      expireLe: dans(90),
    });
    expect(cree.status).toBe(201);
    jeton = (cree.body as JetonServiceCree).valeur;
    jetonId = (cree.body as JetonServiceCree).jeton.id;

    const creeB = await emettre(cookieAdminB, {
      nom: 'Paie de B',
      perimetres: ['paie.lecture'],
      expireLe: dans(30),
    });
    jetonB = (creeB.body as JetonServiceCree).valeur;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Jetons de service
  // -------------------------------------------------------------------------

  describe('jetons de service — CA-2, CA-4', () => {
    it('ne stocke que l’empreinte, et ne montre la valeur qu’une fois', async () => {
      const cree = await emettre(cookieAdmin, {
        nom: 'Export SIRH',
        perimetres: ['paie.lecture'],
        expireLe: dans(10),
      });
      expect(cree.status).toBe(201);
      expect(cree.headers['cache-control']).toBe('no-store');
      const { jeton: vue, valeur } = cree.body as JetonServiceCree;
      expect(valeur).toMatch(/^hrp_svc_[A-Za-z0-9_-]{43}$/u);
      expect(vue).toMatchObject({
        nom: 'Export SIRH',
        perimetres: ['paie.lecture'],
        etat: 'ACTIF',
        expireLe: dans(10),
        creePar: 'admin@a.tn',
        revoqueLe: null,
        derniereUtilisation: null,
      });
      expect(valeur.startsWith(vue.indice)).toBe(true);

      const ligne = await runWithTenant(TENANT_A, () =>
        prisma.db.serviceToken.findUniqueOrThrow({ where: { id: vue.id } }),
      );
      expect(ligne.tokenHash).toBe(createHash('sha256').update(valeur).digest('hex'));
      expect(JSON.stringify(ligne)).not.toContain(valeur.slice('hrp_svc_'.length));
      // Expiration au lendemain du dernier jour, à minuit UTC.
      expect(ligne.expiresAt.toISOString()).toBe(`${dans(11)}T00:00:00.000Z`);

      const liste = await request(app.getHttpServer())
        .get(url('/administration/jetons-service'))
        .set('Cookie', cookieAdmin);
      expect(liste.status).toBe(200);
      expect(JSON.stringify(liste.body)).not.toContain(valeur);
      expect((liste.body as JetonServiceVue[]).map((j) => j.nom)).toContain('Export SIRH');

      const trace = (await journal(AUDIT_ACTIONS.CREER, AUDIT_RESOURCES.JETON_SERVICE)).find(
        (entree) => entree.resourceId === vue.id,
      )!;
      expect(trace.actorUserId).toBe(compteAdmin);
      expect(JSON.stringify(trace)).not.toContain(valeur);
      expect(trace.after).toMatchObject({ indice: `${vue.indice}…`, expireLe: dans(10) });
    });

    it('exige une expiration entre demain et un an', async () => {
      for (const expireLe of [aujourdhui(), dans(367)]) {
        const res = await emettre(cookieAdmin, {
          nom: 'Trop court ou trop long',
          perimetres: ['paie.lecture'],
          expireLe,
        });
        expect(res.status).toBe(422);
        expect(JSON.stringify(res.body)).toContain(REFUS_PAIE.EXPIRATION_HORS_BORNES);
      }
      // Sans expiration, rien.
      const sans = await emettre(cookieAdmin, { nom: 'Éternel', perimetres: ['paie.lecture'] });
      expect(sans.status).toBe(422);
    });

    it('n’accorde que des périmètres de la liste fermée — au schéma et en base', async () => {
      const res = await emettre(cookieAdmin, {
        nom: 'Trop large',
        perimetres: ['evaluations.lecture'],
        expireLe: dans(10),
      });
      expect(res.status).toBe(422);
      expect(
        (await emettre(cookieAdmin, { nom: 'Vide', perimetres: [], expireLe: dans(10) })).status,
      ).toBe(422);

      // La base refuse un périmètre écrit par une autre porte que le service.
      const { empreinte, indice } = genererJeton();
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.serviceToken.create({
            data: {
              tenantId: TENANT_A,
              name: 'Porte dérobée',
              tokenHash: empreinte,
              hint: indice,
              scopes: ['administration'],
              expiresAt: new Date(`${dans(5)}T00:00:00.000Z`),
            },
          }),
        ),
      ).rejects.toThrow();
    });

    it('plafonne les jetons actifs d’une entreprise', async () => {
      // B en a déjà un ; neuf de plus atteignent le plafond de dix.
      for (let i = 0; i < 9; i += 1) {
        const res = await emettre(cookieAdminB, {
          nom: `Jeton ${i}`,
          perimetres: ['paie.lecture'],
          expireLe: dans(5),
        });
        expect(res.status).toBe(201);
      }
      const refus = await emettre(cookieAdminB, {
        nom: 'Le onzième',
        perimetres: ['paie.lecture'],
        expireLe: dans(5),
      });
      expect(refus.status).toBe(409);
      expect(JSON.stringify(refus.body)).toContain(REFUS_PAIE.TROP_DE_JETONS);
    });

    it('révoque une fois, sans retour — et le jeton révoqué ne sert plus (CA-4)', async () => {
      const cree = await emettre(cookieAdmin, {
        nom: 'Ancien prestataire',
        perimetres: ['paie.lecture'],
        expireLe: dans(20),
      });
      const { jeton: vue, valeur } = cree.body as JetonServiceCree;
      expect((await service('/elements?du=2026-11-01&au=2026-11-30', valeur)).status).toBe(200);

      const revoque = await request(app.getHttpServer())
        .post(url(`/administration/jetons-service/${vue.id}/revoquer`))
        .set('Cookie', cookieAdmin);
      expect(revoque.status).toBe(200);
      expect(revoque.body).toMatchObject({ etat: 'REVOQUE', revoquePar: 'admin@a.tn' });

      // Prend effet à la requête suivante : 401, et l'incident est consigné.
      expect((await service('/elements?du=2026-11-01&au=2026-11-30', valeur)).status).toBe(401);
      const refus = await journal(
        AUDIT_ACTIONS.APPEL_SERVICE_REFUSE,
        AUDIT_RESOURCES.JETON_SERVICE,
      );
      expect(refus.some((e) => e.resourceId === vue.id && e.reason?.includes('révoqué'))).toBe(
        true,
      );

      const encore = await request(app.getHttpServer())
        .post(url(`/administration/jetons-service/${vue.id}/revoquer`))
        .set('Cookie', cookieAdmin);
      expect(encore.status).toBe(409);
      expect(JSON.stringify(encore.body)).toContain(REFUS_PAIE.DEJA_REVOQUE);

      const trace = (await journal(AUDIT_ACTIONS.REVOQUER, AUDIT_RESOURCES.JETON_SERVICE)).find(
        (e) => e.resourceId === vue.id,
      )!;
      expect(trace.before).toEqual({ etat: 'ACTIF' });
      expect(trace.after).toEqual({ etat: 'REVOQUE' });

      // La base refuse de défaire la révocation, comme de modifier le jeton.
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.serviceToken.update({ where: { id: vue.id }, data: { revokedAt: null } }),
        ),
      ).rejects.toThrow(/révocation ne se défait pas/u);
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.serviceToken.update({ where: { id: jetonId }, data: { name: 'Renommé' } }),
        ),
      ).rejects.toThrow(/ne se modifie pas/u);
    });

    it('un jeton d’une autre entreprise ou un identifiant illisible : 404', async () => {
      const deB = await runWithTenant(TENANT_B, () =>
        prisma.db.serviceToken.findFirstOrThrow({ select: { id: true } }),
      );
      for (const id of [deB.id, 'pas-un-identifiant']) {
        const res = await request(app.getHttpServer())
          .post(url(`/administration/jetons-service/${id}/revoquer`))
          .set('Cookie', cookieAdmin);
        expect(res.status).toBe(404);
      }
    });

    it('sans la permission de gérer les intégrations : 403', async () => {
      const res = await request(app.getHttpServer())
        .get(url('/administration/jetons-service'))
        .set('Cookie', cookieSalarie);
      expect(res.status).toBe(403);
    });

    it('un jeton expiré répond 401 et l’incident est consigné dans son entreprise', async () => {
      const { valeur, empreinte, indice } = genererJeton();
      const expire = await runWithTenant(TENANT_A, () =>
        prisma.db.serviceToken.create({
          data: {
            tenantId: TENANT_A,
            name: 'Expiré',
            tokenHash: empreinte,
            hint: indice,
            scopes: ['paie.lecture'],
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            expiresAt: new Date('2026-02-01T00:00:00.000Z'),
          },
          select: { id: true },
        }),
      );
      expect((await service('/flux', valeur)).status).toBe(401);
      const refus = await journal(
        AUDIT_ACTIONS.APPEL_SERVICE_REFUSE,
        AUDIT_RESOURCES.JETON_SERVICE,
      );
      expect(refus.some((e) => e.resourceId === expire.id && e.reason?.includes('expiré'))).toBe(
        true,
      );

      // L'état est dérivé de la date, jamais stocké.
      const liste = await request(app.getHttpServer())
        .get(url('/administration/jetons-service'))
        .set('Cookie', cookieAdmin);
      expect((liste.body as JetonServiceVue[]).find((j) => j.id === expire.id)?.etat).toBe(
        'EXPIRE',
      );
    });
  });

  // -------------------------------------------------------------------------
  // Accès à l'API de service
  // -------------------------------------------------------------------------

  describe('accès à l’API de service — CA-3, CA-4, CA-5, CA-8', () => {
    it('sans jeton, avec un jeton mal formé ou inconnu : 401', async () => {
      expect((await request(app.getHttpServer()).get(url('/service/paie/flux'))).status).toBe(401);
      expect((await service('/flux', 'hrp_svc_trop-court')).status).toBe(401);
      expect((await service('/flux', `hrp_svc_${'x'.repeat(43)}`)).status).toBe(401);
      // Une session ne l'ouvre pas non plus : l'API de service est aux jetons.
      const session = await request(app.getHttpServer())
        .get(url('/service/paie/flux'))
        .set('Cookie', cookieRh);
      expect(session.status).toBe(401);
    });

    it('CA-8 — lecture seule par déclaration : 405 avant toute authentification', async () => {
      for (const methode of ['post', 'put', 'patch', 'delete'] as const) {
        const res = await request(app.getHttpServer())[methode](url('/service/paie/elements'));
        expect(res.status).toBe(405);
        expect(res.headers['allow']).toBe('GET, HEAD');
        expect(res.body).toMatchObject({ code: ERROR_CODES.METHOD_NOT_ALLOWED });
      }
    });

    it('CA-3 — un jeton n’ouvre que l’API de service : 403, consigné', async () => {
      const res = await request(app.getHttpServer())
        .get(url('/paie/apercu?du=2026-11-01&au=2026-11-30'))
        .set('Authorization', `Bearer ${jeton}`);
      expect(res.status).toBe(403);

      // Le cookie présenté avec le jeton est effacé : la session d'un
      // responsable RH ne rouvre pas la porte.
      const ensemble = await request(app.getHttpServer())
        .get(url('/paie/apercu?du=2026-11-01&au=2026-11-30'))
        .set('Authorization', `Bearer ${jeton}`)
        .set('Cookie', cookieRh);
      expect(ensemble.status).toBe(403);

      const refus = await journal(
        AUDIT_ACTIONS.APPEL_SERVICE_REFUSE,
        AUDIT_RESOURCES.JETON_SERVICE,
      );
      const horsPerimetre = refus.filter(
        (e) => e.resourceId === jetonId && e.reason?.startsWith('hors périmètre'),
      );
      expect(horsPerimetre.length).toBeGreaterThanOrEqual(2);
      expect(horsPerimetre[0]?.actorUserId).toBeNull();
    });

    it('CA-5 — le cookie efface, le jeton décide : l’entreprise est celle du jeton', async () => {
      // Le cookie de l'administrateur de B n'emporte pas l'appel chez B.
      const res = await service('/elements?du=2026-11-01&au=2026-11-30&format=json').set(
        'Cookie',
        cookieAdminB,
      );
      expect(res.status).toBe(200);
      const matricules = (res.body as ExportPaie).elements.map((e) => e.matricule);
      expect(matricules).toContain('E-001');
      expect(matricules).not.toContain('B-777');

      // Le jeton de B ne lit que B.
      const deB = await elements('2026-11-01', '2026-11-30', jetonB);
      expect(deB.elements.map((e) => e.matricule)).toEqual(['B-777']);
      expect(deB.elements[0]).toMatchObject({ libelle: 'Congés B', demiJournees: 2 });

      // Un matricule d'une autre entreprise n'existe pas ici.
      expect((await service('/employes/B-777/elements?du=2026-11-01&au=2026-11-30')).status).toBe(
        404,
      );
    });

    it('une entreprise suspendue ne sert plus son jeton', async () => {
      await runWithoutTenant('suspension (test)', () =>
        prisma.db.tenant.update({ where: { id: TENANT_A }, data: { status: 'SUSPENDED' } }),
      );
      try {
        const res = await service('/flux');
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ code: ERROR_CODES.TENANT_SUSPENDED });
      } finally {
        await runWithoutTenant('réactivation (test)', () =>
          prisma.db.tenant.update({ where: { id: TENANT_A }, data: { status: 'ACTIVE' } }),
        );
      }
    });
  });

  // -------------------------------------------------------------------------
  // Éléments de paie
  // -------------------------------------------------------------------------

  describe('éléments de paie — CA-1, CA-7', () => {
    it('CA-1 — la période est celle de l’enregistrement, pas celle de l’absence', async () => {
      const novembre = await elements('2026-11-01', '2026-11-30');
      expect(novembre.periode).toEqual({ du: '2026-11-01', au: '2026-11-30', bornes: 'INCLUSES' });
      expect(novembre.domainesFermes).toEqual([]);
      // La prise de R1 (absence de janvier 2027) et la prime de Béchir ; ni
      // la réservation, ni la libération du même instant que la prise, ni la
      // demande retirée, ni l'acquisition, ni la prime en brouillon.
      expect(novembre.elements).toEqual([
        {
          id: expect.any(String) as string,
          nature: 'CONGE',
          sens: 'INITIAL',
          reference: demandeAnnulee,
          matricule: 'E-001',
          code: 'CP',
          libelle: 'Congés payés',
          debut: '2027-01-04',
          fin: '2027-01-08',
          demiJournees: 10,
          montantCentimes: null,
          devise: null,
          enregistreLe: '2026-11-05T10:00:00.000Z',
        },
        {
          id: primeAutorisee,
          nature: 'PRIME',
          sens: 'INITIAL',
          reference: primeAutorisee,
          matricule: 'E-002',
          code: null,
          libelle: 'Entretiens 2026',
          debut: null,
          fin: null,
          demiJournees: null,
          montantCentimes: 150_000,
          devise: 'TND',
          enregistreLe: '2026-11-20T12:00:00.000Z',
        },
      ]);

      // Janvier, le mois de l'absence, ne la porte pas.
      expect((await elements('2027-01-01', '2027-01-31')).elements).toEqual([]);
    });

    it('CA-7 — l’annulation postérieure tombe dans l’export suivant, en correction', async () => {
      const decembre = await elements('2026-12-01', '2026-12-31');
      expect(decembre.elements).toHaveLength(1);
      expect(decembre.elements[0]).toMatchObject({
        nature: 'CONGE',
        sens: 'CORRECTION',
        reference: demandeAnnulee,
        matricule: 'E-001',
        demiJournees: -10,
        enregistreLe: '2026-12-02T09:00:00.000Z',
      });

      // L'export de novembre, clos, se rejoue à l'identique.
      const avant = await elements('2026-11-01', '2026-11-30');
      const apres = await elements('2026-11-01', '2026-11-30');
      expect(apres.elements).toEqual(avant.elements);
      expect(apres.elements.some((e) => e.sens === 'CORRECTION')).toBe(false);
    });

    it('le matricule est la seule donnée personnelle du fichier', async () => {
      const res = await service('/elements?du=2026-11-01&au=2026-12-31');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['x-domaines-fermes']).toBe('-');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="elements-paie-2026-11-01-2026-12-31.csv"',
      );
      const csv = res.text;
      expect(csv.startsWith(CSV_BOM)).toBe(true);
      const lignes = csv.slice(CSV_BOM.length).trimEnd().split('\r\n');
      // Des noms de colonnes, pas de l'interface : ils ne changent pas à la traduction.
      expect(lignes[0]).toBe(COLONNES_EXPORT_PAIE.map((colonne) => `"${colonne}"`).join(';'));
      expect(lignes).toHaveLength(4);
      for (const nom of ['Amel', 'Arfaoui', 'Béchir', 'Ben Ali', '@a.tn']) {
        expect(csv).not.toContain(nom);
      }
    });

    it('un salarié par son matricule, et rien d’un autre', async () => {
      const res = await service('/employes/E-002/elements?du=2026-11-01&au=2026-12-31');
      expect(res.status).toBe(200);
      const contenu = res.body as ExportPaie;
      expect(contenu.elements.map((e) => [e.matricule, e.nature])).toEqual([['E-002', 'PRIME']]);
      // Un matricule hors de toute forme ne va pas jusqu'à la base.
      expect(
        (await service(`/employes/${'X'.repeat(40)}/elements?du=2026-11-01&au=2026-11-30`)).status,
      ).toBe(404);
    });

    it('refuse une période inversée ou trop longue', async () => {
      const inversee = await service('/elements?du=2026-11-30&au=2026-11-01');
      expect(inversee.status).toBe(422);
      expect(JSON.stringify(inversee.body)).toContain(REFUS_PAIE.PERIODE_INVERSEE);
      const longue = await service('/elements?du=2026-01-01&au=2026-12-31');
      expect(longue.status).toBe(422);
      expect(JSON.stringify(longue.body)).toContain(REFUS_PAIE.PERIODE_TROP_LONGUE);
    });

    it('un module fermé est écarté, et le fichier le dit (HRP-021)', async () => {
      const modules = (liste: string[]) =>
        runWithoutTenant('offre (test)', () =>
          prisma.db.tenant.update({ where: { id: TENANT_A }, data: { activeModules: liste } }),
        );
      try {
        await modules(['conges', 'performance', 'postes', 'rapports']);
        const sansPrimes = await service('/elements?du=2026-11-01&au=2026-11-30');
        expect(sansPrimes.headers['x-domaines-fermes']).toBe('PRIME');
        const json = await elements('2026-11-01', '2026-11-30');
        expect(json.domainesFermes).toEqual(['PRIME']);
        expect(json.elements.map((e) => e.nature)).toEqual(['CONGE']);

        await modules(['performance']);
        const rien = await elements('2026-11-01', '2026-12-31');
        expect(rien.domainesFermes).toEqual(['CONGE', 'PRIME']);
        expect(rien.elements).toEqual([]);
      } finally {
        await modules(['conges', 'performance', 'postes', 'primes', 'rapports']);
      }
    });
  });

  // -------------------------------------------------------------------------
  // Flux d'événements
  // -------------------------------------------------------------------------

  describe('flux d’événements — lu par curseur', () => {
    it('avance page par page, y compris sur une ligne qui ne produit rien', async () => {
      const lus: string[] = [];
      let apres: string | null = null;
      let pages = 0;
      let vides = 0;
      for (;;) {
        const res = await service(`/flux?limite=1${apres !== null ? `&apres=${apres}` : ''}`);
        expect(res.status).toBe(200);
        const page = res.body as FluxPaie;
        pages += 1;
        if (page.elements.length === 0 && !page.complet) vides += 1;
        lus.push(...page.elements.map((e) => `${e.nature}:${e.sens}`));
        expect(page.curseur).not.toBeNull();
        apres = page.curseur;
        if (page.complet) break;
        expect(pages).toBeLessThan(20);
      }
      // Les libérations sans effet font avancer le curseur sans rien rendre.
      expect(lus).toEqual(['CONGE:INITIAL', 'PRIME:INITIAL', 'CONGE:CORRECTION']);
      expect(vides).toBeGreaterThanOrEqual(2);

      // Rien de neuf : le curseur reste celui qu'on a donné.
      const fin = (await service(`/flux?apres=${apres}`)).body as FluxPaie;
      expect(fin).toMatchObject({ elements: [], curseur: apres, complet: true });
    });

    it('une seule page suffit quand la limite couvre tout', async () => {
      const page = (await service('/flux?limite=200')).body as FluxPaie;
      expect(page.complet).toBe(true);
      expect(page.elements).toHaveLength(3);
      expect(page.domainesFermes).toEqual([]);
    });

    it('un curseur illisible est refusé, jamais remis à zéro', async () => {
      const res = await service('/flux?apres=pas-un-curseur');
      expect(res.status).toBe(422);
      expect(JSON.stringify(res.body)).toContain(REFUS_PAIE.CURSEUR_INVALIDE);
    });
  });

  // -------------------------------------------------------------------------
  // Trace et quota
  // -------------------------------------------------------------------------

  describe('trace et quota — CA-6, CA-9', () => {
    it('CA-6 — chaque appel est tracé avec son volume, sans acteur ni contenu', async () => {
      await service('/elements?du=2026-11-01&au=2026-11-30&format=json');
      await service('/employes/INCONNU/elements?du=2026-11-01&au=2026-11-30');

      const traces = await journal(AUDIT_ACTIONS.APPEL_SERVICE, AUDIT_RESOURCES.JETON_SERVICE);
      const miennes = traces.filter((e) => e.resourceId === jetonId);
      const succes = miennes.at(-2)!;
      expect(succes.actorUserId).toBeNull();
      expect(succes.after).toMatchObject({
        jeton: 'Logiciel de paie',
        statut: 'OK',
        volume: 2,
        parametres: { du: '2026-11-01', au: '2026-11-30', format: 'json' },
      });
      expect((succes.after as { route: string }).route).toMatch(/^GET .*service\/paie\/elements/u);
      expect(JSON.stringify(succes)).not.toContain('E-001');

      // Un appel en échec est tracé aussi, avec son code.
      expect(miennes.at(-1)?.after).toMatchObject({ statut: ERROR_CODES.NOT_FOUND, volume: 0 });

      // La dernière utilisation est notée.
      const ligne = await runWithTenant(TENANT_A, () =>
        prisma.db.serviceToken.findUniqueOrThrow({ where: { id: jetonId } }),
      );
      expect(ligne.lastUsedAt).not.toBeNull();
    });

    it('CA-9 — au-delà du quota d’un jeton : 429, une alerte aux administrateurs, une seule', async () => {
      const cree = await emettre(cookieAdmin, {
        nom: 'Jeton bavard',
        perimetres: ['paie.lecture'],
        expireLe: dans(3),
      });
      const { jeton: vue, valeur } = cree.body as JetonServiceCree;

      for (let i = 0; i < QUOTA_APPELS_SERVICE; i += 1) {
        expect((await service('/flux?limite=1', valeur)).status).toBe(200);
      }
      const limite = await service('/flux?limite=1', valeur);
      expect(limite.status).toBe(429);
      expect((await service('/flux?limite=1', valeur)).status).toBe(429);

      // Les autres jetons ne paient pas pour lui.
      expect((await service('/flux?limite=1')).status).toBe(200);

      const alertes = (
        await journal(AUDIT_ACTIONS.APPEL_SERVICE_LIMITE, AUDIT_RESOURCES.JETON_SERVICE)
      ).filter((e) => e.resourceId === vue.id);
      expect(alertes).toHaveLength(1);
      expect(alertes[0]?.after).toMatchObject({
        jeton: 'Jeton bavard',
        quota: QUOTA_APPELS_SERVICE,
      });

      const notifications = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.notification.findMany({
          where: { type: NOTIFICATION_TYPES.INTEGRATIONS_JETON_LIMITE, resourceId: vue.id },
          select: { recipientUserId: true },
        }),
      );
      expect(notifications.map((n) => n.recipientUserId)).toContain(compteAdmin);
    });
  });

  // -------------------------------------------------------------------------
  // L'export à l'écran
  // -------------------------------------------------------------------------

  describe('export à l’écran — une seule définition (HRP-097)', () => {
    it('l’aperçu compte, sans rien rendre de nominatif', async () => {
      const res = await request(app.getHttpServer())
        .get(url('/paie/apercu?du=2026-11-01&au=2026-12-31'))
        .set('Cookie', cookieRh);
      expect(res.status).toBe(200);
      expect(res.body as ApercuExportPaie).toEqual({
        periode: { du: '2026-11-01', au: '2026-12-31' },
        domainesFermes: [],
        conges: 1,
        primes: 1,
        corrections: 1,
        matricules: 2,
      });
    });

    it('le fichier de l’écran est celui de l’API, et sa trace porte le volume', async () => {
      const json = await request(app.getHttpServer())
        .get(url('/paie/export?du=2026-11-01&au=2026-12-31&format=json'))
        .set('Cookie', cookieRh);
      expect(json.status).toBe(200);
      expect(json.headers['content-type']).toBe('application/json; charset=utf-8');
      const ecran = JSON.parse(json.text) as ExportPaie;
      const api = await elements('2026-11-01', '2026-12-31');
      expect(ecran.elements).toEqual(api.elements);

      const csv = await request(app.getHttpServer())
        .get(url('/paie/export?du=2026-11-01&au=2026-12-31'))
        .set('Cookie', cookieRh);
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(csv.text.startsWith(CSV_BOM)).toBe(true);

      const traces = await journal(AUDIT_ACTIONS.EXPORTER, AUDIT_RESOURCES.ELEMENTS_PAIE);
      expect(traces.at(-1)).toMatchObject({
        actorUserId: compteRh,
        resourceId: '2026-11-01_2026-12-31',
      });
      expect(traces.at(-1)?.after).toEqual({
        du: '2026-11-01',
        au: '2026-12-31',
        format: 'csv',
        lignes: 3,
        corrections: 1,
        domainesFermes: [],
      });
    });

    it('à l’écran, la portée de l’exportateur s’applique', async () => {
      const res = await request(app.getHttpServer())
        .get(url('/paie/export?du=2026-11-01&au=2026-12-31&format=json'))
        .set('Cookie', cookieRhAilleurs);
      expect(res.status).toBe(200);
      expect((JSON.parse(res.text) as ExportPaie).elements).toEqual([]);
    });

    it('sans la permission d’exporter la paie : 403, et la tentative est consignée', async () => {
      const avant = (await journal(AUDIT_ACTIONS.ACCES_REFUSE, AUDIT_RESOURCES.ENDPOINT)).length;
      const res = await request(app.getHttpServer())
        .get(url('/paie/export?du=2026-11-01&au=2026-11-30'))
        .set('Cookie', cookieSalarie);
      expect(res.status).toBe(403);
      const refus = await journal(AUDIT_ACTIONS.ACCES_REFUSE, AUDIT_RESOURCES.ENDPOINT);
      expect(refus.length).toBe(avant + 1);
      expect(refus.at(-1)?.reason).toContain('administration.paie.exporter');
    });
  });
});
