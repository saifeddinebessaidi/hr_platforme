import { Test } from '@nestjs/testing';
import { NOTIFICATION_TYPES, REFUS_OBJECTIF, ROLES, type Objectif } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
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
import { NotificationService } from '../notifications/notification.service';
import { CampagneService } from '../performance/campagne.service';
import { ModeleEvaluationService } from '../performance/modele.service';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';
import { JalonsEchusWorker } from './jalons.worker';
import { ObjectifsService } from './objectifs.service';

/**
 * Objectifs et plans de développement (`HRP-126`, `EXI-PER-10`).
 *
 * Tout passe par le **contrôleur**, cookie compris (`HRP-080`) : « trois
 * permissions, trois gestes » et la portée sont des affaires de session, et
 * les éprouver sur le service aurait éprouvé le mauvais chemin.
 *
 *  • `CA-1` — critère de réussite et échéance obligatoires ;
 *  • `CA-2` — des jalons datés, avec leur statut ;
 *  • `CA-3` — la mise à jour partagée, datée, signée, et notifiée ;
 *  • `CA-4` — la tâche des jalons échus réserve avant d'envoyer ;
 *  • `CA-5` — la compétence est **proposée**, seule la confirmation écrit ;
 *  • `CA-6` — les objectifs de la période sur l'écran d'évaluation ;
 *  • `CA-7` — Mon espace ;
 *  • `CA-8` — l'employé reçoit 403 sur le critère, un objectif clos est figé
 *    deux fois (409 au service, déclencheur en base) ;
 *  • `CA-9` — le nouveau manager y a accès, l'ancien plus.
 */
describe('Objectifs et plans de développement — HRP-126', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let service: ObjectifsService;
  let notifications: NotificationService;
  let worker: JalonsEchusWorker;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const an = new Date().getUTCFullYear();
  const ECHEANCE = `${an + 1}-06-30`;

  let site = '';
  let departement = '';

  let compteManager = '';
  let compteManager2 = '';
  let compteEmploye = '';
  let compteRh = '';
  let compteRh2 = '';

  let cookieManager = '';
  let cookieManager2 = '';
  let cookieEmploye = '';
  let cookieAutre = '';
  let cookieRh = '';
  let cookieRh2 = '';
  let cookieAuditeur = '';

  let dossierManager = '';
  let dossierManager2 = '';
  let dossierEmploye = '';
  let dossierAutre = '';
  let dossierRh = '';
  let dossierSansCompte = '';

  let competence = '';
  let competenceArchivee = '';
  let evaluationEmploye = '';
  let entretienEmploye = '';
  let entretienAutre = '';

  /** L'objectif suivi d'un bout à l'autre du parcours. */
  let objectifPrincipal = '';
  let jalonPrincipal = '';

  const CORPS = {
    intitule: 'Réduire les retours clients',
    critereReussite: 'Taux de retour sous 2 % au quatrième trimestre',
    echeance: ECHEANCE,
  };

  const journal = async (action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { tenantId: TENANT_A, action, resourceType: AUDIT_RESOURCES.OBJECTIF },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  const notificationsDe = (type: string, destinataire: string) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.notification.findMany({ where: { type, recipientUserId: destinataire } }),
    );

  const creer = (cookie: string, dossier: string, corps: object = CORPS) =>
    request(app.getHttpServer())
      .post(url(`/employes/${dossier}/objectifs`))
      .set('Cookie', cookie)
      .send(corps);

  const creerOk = async (cookie: string, dossier: string, corps: object = CORPS) =>
    (await creer(cookie, dossier, corps).expect(201)).body as Objectif;

  const patch = (cookie: string, objectif: string, corps: object) =>
    request(app.getHttpServer())
      .patch(url(`/objectifs/${objectif}`))
      .set('Cookie', cookie)
      .send(corps);

  const poster = (cookie: string, chemin: string, corps: object = {}) =>
    request(app.getHttpServer()).post(url(chemin)).set('Cookie', cookie).send(corps);

  const dossier = async (
    matricule: string,
    options: { managerId?: string; userId?: string } = {},
  ): Promise<string> =>
    runWithTenant(TENANT_A, async () => {
      const cree = await prisma.db.employee.create({
        data: {
          tenantId: TENANT_A,
          employeeNumber: matricule,
          firstName: 'Témoin',
          lastName: matricule,
          workEmail: `${matricule.toLowerCase()}@a.tn`,
          jobTitle: 'Ingénieure',
          siteId: site,
          departmentId: departement,
          status: 'ACTIVE',
          hireDate: new Date('2020-01-01T00:00:00.000Z'),
          ...(options.managerId ? { managerId: options.managerId } : {}),
          ...(options.userId ? { userId: options.userId } : {}),
        },
        select: { id: true },
      });
      return cree.id;
    });

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    service = module.get(ObjectifsService);
    notifications = module.get(NotificationService);
    worker = module.get(JalonsEchusWorker);
    const auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);
    const roles = module.get(RolesService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => roles.provisionSystemRoles());

    const compte = async (email: string, ...rolesDuCompte: string[]) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      for (const role of rolesDuCompte) {
        await runWithTenant(TENANT_A, () => attributions.assignSystemRole(id, role));
      }
      return id;
    };
    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;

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
      departement = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
          select: { id: true },
        })
      ).id;
      competence = (
        await prisma.db.skill.create({
          data: {
            tenantId: TENANT_A,
            label: 'TypeScript',
            labelNormalized: 'typescript',
            category: 'TECHNIQUE',
          },
          select: { id: true },
        })
      ).id;
      competenceArchivee = (
        await prisma.db.skill.create({
          data: {
            tenantId: TENANT_A,
            label: 'Cobol',
            labelNormalized: 'cobol',
            category: 'TECHNIQUE',
            status: 'ARCHIVED',
          },
          select: { id: true },
        })
      ).id;
    });

    compteManager = await compte('manager@a.tn', ROLES.MANAGER);
    compteManager2 = await compte('manager2@a.tn', ROLES.MANAGER);
    compteEmploye = await compte('employe@a.tn', ROLES.EMPLOYEE);
    const compteAutre = await compte('autre@a.tn', ROLES.EMPLOYEE);
    compteRh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    // Un responsable RH **sans dossier** : il nomme l'auteur par son adresse.
    compteRh2 = await compte('rh2@a.tn', ROLES.HR_MANAGER);
    const compteAuditeur = await compte('auditeur@a.tn', ROLES.AUDITOR);

    cookieManager = await cookie(compteManager);
    cookieManager2 = await cookie(compteManager2);
    cookieEmploye = await cookie(compteEmploye);
    cookieAutre = await cookie(compteAutre);
    cookieRh = await cookie(compteRh);
    cookieRh2 = await cookie(compteRh2);
    cookieAuditeur = await cookie(compteAuditeur);

    dossierManager = await dossier('M-001', { userId: compteManager });
    dossierManager2 = await dossier('M-002', { userId: compteManager2 });
    dossierRh = await dossier('RH-001', { userId: compteRh });
    dossierEmploye = await dossier('E-001', { managerId: dossierManager, userId: compteEmploye });
    dossierAutre = await dossier('E-002', { managerId: dossierManager2, userId: compteAutre });
    dossierSansCompte = await dossier('E-003', { managerId: dossierManager });

    // Une campagne qui couvre aujourd'hui (`CA-6`), et des évaluations
    // finalisées pour que l'entretien puisse exister (`HRP-091`, `CA-7`).
    const modeles = module.get(ModeleEvaluationService);
    const campagnes = module.get(CampagneService);
    const grille = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille objectifs',
        echelle: { minimum: 1, maximum: 5, pas: 'DEMI_POINT' },
        criteres: [{ libelle: 'Qualité', ponderation: 10_000, ordre: 0, obligatoire: true }],
      }),
    );
    const modeleId = (await runWithTenant(TENANT_A, () => modeles.publier(grille.id))).id;
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom: 'Revue objectifs',
        modeleId,
        periodeDebut: `${an}-01-01`,
        periodeFin: `${an + 1}-12-31`,
        ouvertureLe: `${an + 2}-01-05`,
        clotureLe: `${an + 2}-01-31`,
        criteres: {} as never,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    await runWithTenant(TENANT_A, async () => {
      const entretien = async (employeeId: string, conducteur: string) => {
        const evaluation = await prisma.db.evaluation.findFirstOrThrow({
          where: { campaignId: campagne.id, employeeId },
          select: { id: true },
        });
        await prisma.db.evaluation.update({
          where: { id: evaluation.id },
          data: { status: 'SUBMITTED', scoreHundredths: 400, submittedAt: new Date() },
        });
        await prisma.db.evaluation.update({
          where: { id: evaluation.id },
          data: { status: 'FINALIZED', finalizedAt: new Date() },
        });
        const cree = await prisma.db.evaluationMeeting.create({
          data: {
            tenantId: TENANT_A,
            evaluationId: evaluation.id,
            heldOn: new Date(),
            notes: 'Entretien annuel.',
            conductedById: conducteur,
          },
          select: { id: true },
        });
        return { evaluation: evaluation.id, entretien: cree.id };
      };
      const employe = await entretien(dossierEmploye, dossierManager);
      evaluationEmploye = employe.evaluation;
      entretienEmploye = employe.entretien;
      entretienAutre = (await entretien(dossierAutre, dossierManager2)).entretien;
    });
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — fixer un objectif
  // -------------------------------------------------------------------------

  describe('CA-1 — fixer un objectif', () => {
    it("l'employé ne détient pas `creer` — 403 avant toute lecture", async () => {
      await creer(cookieEmploye, dossierEmploye).expect(403);
    });

    it('un critère de réussite absent ou trop court est refusé en 422', async () => {
      const { critereReussite: _sansCritere, ...sansCritere } = CORPS;
      await creer(cookieManager, dossierEmploye, sansCritere).expect(422);
      await creer(cookieManager, dossierEmploye, { ...CORPS, critereReussite: 'Mieux' }).expect(
        422,
      );
      const { echeance: _sansEcheance, ...sansEcheance } = CORPS;
      await creer(cookieManager, dossierEmploye, sansEcheance).expect(422);
    });

    it('le manager fixe un objectif à son collaborateur, jalons, entretien et compétence compris', async () => {
      const cree = await creerOk(cookieManager, dossierEmploye, {
        ...CORPS,
        description: 'Plan qualité',
        ponderation: 2_500,
        entretienId: entretienEmploye,
        competenceVisee: { competenceId: competence, niveau: 3 },
        jalons: [
          { libelle: 'Audit des retours', echeance: `${an + 1}-02-28` },
          { libelle: 'Plan d’action', echeance: `${an + 1}-04-30` },
        ],
      });
      objectifPrincipal = cree.id;
      jalonPrincipal = cree.jalons[0]!.id;

      expect(cree).toMatchObject({
        employeId: dossierEmploye,
        statut: 'EN_COURS',
        avancement: null,
        ponderation: 2_500,
        entretienId: entretienEmploye,
        fixeParNom: 'Témoin M-001',
        competenceVisee: {
          competenceId: competence,
          libelle: 'TypeScript',
          niveau: 3,
          proposition: null,
        },
        actions: { modifier: true, mettreAJour: true, cloturer: true, confirmerCompetence: false },
      });
      // `CA-2` — chaque jalon porte un libellé, une échéance et un statut.
      expect(cree.jalons).toEqual([
        expect.objectContaining({
          libelle: 'Audit des retours',
          echeance: `${an + 1}-02-28`,
          statut: 'A_FAIRE',
          realiseLe: null,
          echu: false,
        }),
        expect.objectContaining({ libelle: 'Plan d’action', statut: 'A_FAIRE' }),
      ]);

      const creations = await journal(AUDIT_ACTIONS.CREER);
      expect(creations).toHaveLength(1);
      expect(creations[0]).toMatchObject({
        resourceId: objectifPrincipal,
        actorUserId: compteManager,
      });
    });

    it('un objectif sans jalon ni compétence est un objectif', async () => {
      const cree = await creerOk(cookieRh2, dossierEmploye);
      expect(cree.jalons).toEqual([]);
      expect(cree.competenceVisee).toBeNull();
      // Auteur sans dossier : nommé par son adresse.
      expect(cree.fixeParNom).toBe('rh2@a.tn');
    });

    it("l'entretien d'origine doit être celui de cet employé — 422", async () => {
      const etranger = await creer(cookieManager, dossierEmploye, {
        ...CORPS,
        entretienId: entretienAutre,
      }).expect(422);
      expect(JSON.stringify(etranger.body)).toContain(REFUS_OBJECTIF.ENTRETIEN_ETRANGER);

      await creer(cookieManager, dossierEmploye, {
        ...CORPS,
        entretienId: '01930000-0000-7000-8000-00000000dead',
      }).expect(422);
    });

    it('une compétence inconnue répond 404, une compétence archivée 409', async () => {
      await creer(cookieManager, dossierEmploye, {
        ...CORPS,
        competenceVisee: { competenceId: '01930000-0000-7000-8000-00000000beef', niveau: 2 },
      }).expect(404);
      const archivee = await creer(cookieManager, dossierEmploye, {
        ...CORPS,
        competenceVisee: { competenceId: competenceArchivee, niveau: 2 },
      }).expect(409);
      expect(JSON.stringify(archivee.body)).toContain(REFUS_OBJECTIF.COMPETENCE_ARCHIVEE);
    });

    it('hors de son équipe, le dossier est introuvable — 404 et non 403', async () => {
      await creer(cookieManager, dossierAutre).expect(404);
    });

    it('on ne fixe pas sa propre cible, pas même un responsable RH en portée entreprise — 403', async () => {
      const refus = await creer(cookieRh, dossierRh).expect(403);
      expect(JSON.stringify(refus.body)).toContain(REFUS_OBJECTIF.PROPRE);
    });
  });

  // -------------------------------------------------------------------------
  // Lecture — portée, CA-7, CA-9
  // -------------------------------------------------------------------------

  describe('Lecture — Objective est dans SCOPED_MODELS', () => {
    it('CA-7 — l’employé voit tous les siens depuis Mon espace, avec leurs jalons', async () => {
      const miens = (
        await request(app.getHttpServer())
          .get(url('/moi/objectifs'))
          .set('Cookie', cookieEmploye)
          .expect(200)
      ).body as Objectif[];
      expect(miens.map((o) => o.id)).toContain(objectifPrincipal);
      const principal = miens.find((o) => o.id === objectifPrincipal)!;
      expect(principal.jalons).toHaveLength(2);
      // Sa propre cible : il renseigne, il ne réécrit ni ne clôt.
      expect(principal.actions).toEqual({
        modifier: false,
        mettreAJour: true,
        cloturer: false,
        confirmerCompetence: false,
      });
    });

    it("l'employé ne lit pas les objectifs d'un collègue — 404", async () => {
      await request(app.getHttpServer())
        .get(url(`/employes/${dossierEmploye}/objectifs`))
        .set('Cookie', cookieAutre)
        .expect(404);
    });

    it('le manager lit son équipe, un autre manager non, l’auditeur toute l’entreprise', async () => {
      const equipe = (
        await request(app.getHttpServer())
          .get(url(`/employes/${dossierEmploye}/objectifs`))
          .set('Cookie', cookieManager)
          .expect(200)
      ).body as Objectif[];
      expect(equipe.length).toBeGreaterThanOrEqual(2);

      await request(app.getHttpServer())
        .get(url(`/employes/${dossierEmploye}/objectifs`))
        .set('Cookie', cookieManager2)
        .expect(404);

      const audit = (
        await request(app.getHttpServer())
          .get(url(`/employes/${dossierEmploye}/objectifs`))
          .set('Cookie', cookieAuditeur)
          .expect(200)
      ).body as Objectif[];
      // Lecture seule : l'auditeur n'a aucun geste.
      expect(audit.every((o) => !o.actions.modifier && !o.actions.mettreAJour)).toBe(true);
    });

    it('un objectif hors périmètre répond 404 sur chaque geste', async () => {
      await patch(cookieManager2, objectifPrincipal, { intitule: 'Autre' }).expect(404);
      await patch(cookieManager, '01930000-0000-7000-8000-00000000f00d', {
        intitule: 'Rien',
      }).expect(404);
    });

    it("CA-9 — au changement de manager, l'objectif reste au dossier et passe au nouveau", async () => {
      const changer = (managerId: string) =>
        runWithTenant(TENANT_A, () =>
          prisma.db.employee.update({ where: { id: dossierEmploye }, data: { managerId } }),
        );
      await changer(dossierManager2);
      try {
        const nouveau = (
          await request(app.getHttpServer())
            .get(url(`/employes/${dossierEmploye}/objectifs`))
            .set('Cookie', cookieManager2)
            .expect(200)
        ).body as Objectif[];
        expect(nouveau.map((o) => o.id)).toContain(objectifPrincipal);
        await request(app.getHttpServer())
          .get(url(`/employes/${dossierEmploye}/objectifs`))
          .set('Cookie', cookieManager)
          .expect(404);
      } finally {
        await changer(dossierManager);
      }
    });
  });

  // -------------------------------------------------------------------------
  // CA-8 — réécrire avant clôture
  // -------------------------------------------------------------------------

  describe('CA-8 — réécrire un objectif en cours', () => {
    it("l'employé ne réécrit pas son critère — 403", async () => {
      await patch(cookieEmploye, objectifPrincipal, {
        critereReussite: 'Taux de retour sous 10 %, ce sera plus facile',
      }).expect(403);
    });

    it('rien de changé : aucune entrée au journal', async () => {
      const avant = (await journal(AUDIT_ACTIONS.MODIFIER)).length;
      const reponse = (
        await patch(cookieManager, objectifPrincipal, {
          intitule: CORPS.intitule,
          echeance: ECHEANCE,
          competenceVisee: { competenceId: competence, niveau: 3 },
        }).expect(200)
      ).body as Objectif;
      expect(reponse.intitule).toBe(CORPS.intitule);
      expect(await journal(AUDIT_ACTIONS.MODIFIER)).toHaveLength(avant);
      expect(await journal(AUDIT_ACTIONS.CRITERE_MODIFIE)).toHaveLength(0);
    });

    it('la réécriture du critère a son verbe propre, `critere_modifie`', async () => {
      const nouveau = 'Taux de retour sous 1,5 % au quatrième trimestre';
      const reponse = (
        await patch(cookieManager, objectifPrincipal, { critereReussite: nouveau }).expect(200)
      ).body as Objectif;
      expect(reponse.critereReussite).toBe(nouveau);

      const entrees = await journal(AUDIT_ACTIONS.CRITERE_MODIFIE);
      expect(entrees).toHaveLength(1);
      expect(entrees[0]).toMatchObject({
        resourceId: objectifPrincipal,
        before: { critereReussite: CORPS.critereReussite },
        after: { critereReussite: nouveau },
      });
    });

    it('le reste passe en `modifier`, ne consignant que ce qui a changé', async () => {
      const avant = (await journal(AUDIT_ACTIONS.MODIFIER)).length;
      const reponse = (
        await patch(cookieManager, objectifPrincipal, {
          intitule: 'Réduire durablement les retours',
          description: null,
          echeance: `${an + 1}-09-30`,
          ponderation: 3_000,
          competenceVisee: { competenceId: competence, niveau: 4 },
        }).expect(200)
      ).body as Objectif;
      expect(reponse).toMatchObject({
        intitule: 'Réduire durablement les retours',
        description: null,
        echeance: `${an + 1}-09-30`,
        ponderation: 3_000,
        competenceVisee: { niveau: 4 },
      });

      const entrees = await journal(AUDIT_ACTIONS.MODIFIER);
      expect(entrees).toHaveLength(avant + 1);
      expect(entrees.at(-1)).toMatchObject({
        before: {
          intitule: CORPS.intitule,
          description: 'Plan qualité',
          echeance: ECHEANCE,
          ponderation: 2_500,
          competenceVisee: { competenceId: competence, niveau: 3 },
        },
        after: { ponderation: 3_000, competenceVisee: { competenceId: competence, niveau: 4 } },
      });
      // Aucun critère dans la modification : aucune entrée `critere_modifie` de plus.
      expect(await journal(AUDIT_ACTIONS.CRITERE_MODIFIE)).toHaveLength(1);
    });

    it('une compétence visée peut être retirée, puis reposée', async () => {
      const secondaire = await creerOk(cookieManager, dossierEmploye);
      const posee = (
        await patch(cookieManager, secondaire.id, {
          competenceVisee: { competenceId: competence, niveau: 2 },
        }).expect(200)
      ).body as Objectif;
      expect(posee.competenceVisee?.niveau).toBe(2);
      const retiree = (
        await patch(cookieManager, secondaire.id, { competenceVisee: null }).expect(200)
      ).body as Objectif;
      expect(retiree.competenceVisee).toBeNull();

      const entrees = await journal(AUDIT_ACTIONS.MODIFIER);
      expect(entrees.at(-2)).toMatchObject({ before: { competenceVisee: null } });
      expect(entrees.at(-1)).toMatchObject({ after: { competenceVisee: null } });
    });

    it('une compétence archivée ne se vise pas en modification non plus — 409', async () => {
      await patch(cookieManager, objectifPrincipal, {
        competenceVisee: { competenceId: competenceArchivee, niveau: 1 },
      }).expect(409);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 / CA-3 — jalons
  // -------------------------------------------------------------------------

  describe('CA-2 / CA-3 — jalons', () => {
    it('le manager ajoute un jalon ; l’employé ne le peut pas — 403', async () => {
      await poster(cookieEmploye, `/objectifs/${objectifPrincipal}/jalons`, {
        libelle: 'Bilan',
        echeance: `${an + 1}-08-31`,
      }).expect(403);
      const reponse = (
        await poster(cookieManager, `/objectifs/${objectifPrincipal}/jalons`, {
          libelle: 'Bilan',
          echeance: `${an + 1}-08-31`,
        }).expect(201)
      ).body as Objectif;
      expect(reponse.jalons.map((j) => j.libelle)).toContain('Bilan');
    });

    it('modifier un jalon : libellé, échéance ; un jalon inconnu répond 404', async () => {
      const reponse = (
        await request(app.getHttpServer())
          .patch(url(`/objectifs/${objectifPrincipal}/jalons/${jalonPrincipal}`))
          .set('Cookie', cookieManager)
          .send({ libelle: 'Audit complet des retours', echeance: `${an + 1}-03-15` })
          .expect(200)
      ).body as Objectif;
      expect(reponse.jalons.find((j) => j.id === jalonPrincipal)).toMatchObject({
        libelle: 'Audit complet des retours',
        echeance: `${an + 1}-03-15`,
      });

      // Même échéance : seul le libellé bouge.
      await request(app.getHttpServer())
        .patch(url(`/objectifs/${objectifPrincipal}/jalons/${jalonPrincipal}`))
        .set('Cookie', cookieManager)
        .send({ echeance: `${an + 1}-03-15` })
        .expect(200);

      await request(app.getHttpServer())
        .patch(url(`/objectifs/${objectifPrincipal}/jalons/01930000-0000-7000-8000-00000000abcd`))
        .set('Cookie', cookieManager)
        .send({ libelle: 'Fantôme' })
        .expect(404);
    });

    it('CA-3 — l’employé coche son jalon ; la date de réalisation est posée au serveur', async () => {
      const coche = (
        await poster(
          cookieEmploye,
          `/objectifs/${objectifPrincipal}/jalons/${jalonPrincipal}/statut`,
          { statut: 'ATTEINT' },
        ).expect(200)
      ).body as Objectif;
      const jalon = coche.jalons.find((j) => j.id === jalonPrincipal)!;
      expect(jalon.statut).toBe('ATTEINT');
      expect(jalon.realiseLe).toBe(new Date().toISOString().slice(0, 10));

      // Même statut : rien n'est réécrit.
      const inchange = (
        await poster(
          cookieEmploye,
          `/objectifs/${objectifPrincipal}/jalons/${jalonPrincipal}/statut`,
          { statut: 'ATTEINT' },
        ).expect(200)
      ).body as Objectif;
      expect(inchange.jalons.find((j) => j.id === jalonPrincipal)?.realiseLe).toBe(jalon.realiseLe);

      // Le manager le décoche : la date de réalisation tombe.
      const decoche = (
        await poster(
          cookieManager,
          `/objectifs/${objectifPrincipal}/jalons/${jalonPrincipal}/statut`,
          { statut: 'NON_ATTEINT' },
        ).expect(200)
      ).body as Objectif;
      expect(decoche.jalons.find((j) => j.id === jalonPrincipal)?.realiseLe).toBeNull();

      await poster(
        cookieEmploye,
        `/objectifs/${objectifPrincipal}/jalons/01930000-0000-7000-8000-00000000abcd/statut`,
        { statut: 'ATTEINT' },
      ).expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — mise à jour partagée
  // -------------------------------------------------------------------------

  describe('CA-3 — mise à jour partagée', () => {
    it('une mise à jour qui ne dit rien est refusée en 422', async () => {
      const vide = await poster(cookieEmploye, `/objectifs/${objectifPrincipal}/mises-a-jour`, {
        commentaire: '   ',
      }).expect(422);
      expect(JSON.stringify(vide.body)).toContain(REFUS_OBJECTIF.MISE_A_JOUR_VIDE);
    });

    it("l'employé renseigne : datée, signée, et son manager du jour est notifié", async () => {
      const reponse = (
        await poster(cookieEmploye, `/objectifs/${objectifPrincipal}/mises-a-jour`, {
          avancement: 40,
          commentaire: '  Audit terminé  ',
        }).expect(201)
      ).body as Objectif;
      expect(reponse.avancement).toBe(40);
      expect(reponse.misesAJour[0]).toMatchObject({
        auteurNom: 'Témoin E-001',
        avancement: 40,
        commentaire: 'Audit terminé',
      });
      expect(Date.parse(reponse.misesAJour[0]!.le)).not.toBeNaN();

      const recues = await notificationsDe(
        NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_AVANCEMENT,
        compteManager,
      );
      expect(recues).toHaveLength(1);
    });

    it("le manager commente : c'est le titulaire qui est notifié", async () => {
      const reponse = (
        await poster(cookieManager, `/objectifs/${objectifPrincipal}/mises-a-jour`, {
          commentaire: 'Bon début',
        }).expect(201)
      ).body as Objectif;
      // L'avancement est dérivé : le dernier déclaré, un commentaire seul ne l'efface pas.
      expect(reponse.avancement).toBe(40);
      expect(reponse.misesAJour).toHaveLength(2);

      const recues = await notificationsDe(
        NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_COMMENTAIRE,
        compteEmploye,
      );
      expect(recues).toHaveLength(1);
    });

    it("les RH ne détiennent `mettre_a_jour` qu'en portée `propre` : 404 sur le dossier d'autrui, et le geste n'est pas annoncé", async () => {
      await poster(cookieRh2, `/objectifs/${objectifPrincipal}/mises-a-jour`, {
        avancement: 50,
      }).expect(404);
      const lus = (
        await request(app.getHttpServer())
          .get(url(`/employes/${dossierEmploye}/objectifs`))
          .set('Cookie', cookieRh2)
          .expect(200)
      ).body as Objectif[];
      const principal = lus.find((o) => o.id === objectifPrincipal)!;
      expect(principal.actions).toMatchObject({ modifier: true, mettreAJour: false });
    });

    it('la table est en ajout seul : avancement 100 % ne clôt rien', async () => {
      const reponse = (
        await poster(cookieEmploye, `/objectifs/${objectifPrincipal}/mises-a-jour`, {
          avancement: 100,
        }).expect(201)
      ).body as Objectif;
      // L'issue est déclarée, jamais déduite d'un 100 %.
      expect(reponse.statut).toBe('EN_COURS');
      expect(reponse.avancement).toBe(100);
    });

    it('un dossier sans compte : rien à notifier, la mise à jour est écrite', async () => {
      const objectif = await creerOk(cookieManager, dossierSansCompte);
      const reponse = (
        await poster(cookieManager, `/objectifs/${objectif.id}/mises-a-jour`, {
          avancement: 10,
        }).expect(201)
      ).body as Objectif;
      expect(reponse.avancement).toBe(10);
    });

    it("le titulaire sans manager renseigne : personne n'est notifié", async () => {
      const objectif = await creerOk(cookieRh2, dossierRh);
      const avant = (
        await runWithTenant(TENANT_A, () =>
          prisma.db.notification.findMany({
            where: { type: NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_AVANCEMENT },
          }),
        )
      ).length;
      await poster(cookieRh, `/objectifs/${objectif.id}/mises-a-jour`, { avancement: 20 }).expect(
        201,
      );
      const apres = await runWithTenant(TENANT_A, () =>
        prisma.db.notification.findMany({
          where: { type: NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_AVANCEMENT },
        }),
      );
      expect(apres).toHaveLength(avant);
    });

    it('une panne de notification ne défait pas la mise à jour', async () => {
      const espion = jest
        .spyOn(notifications, 'envoyer')
        .mockRejectedValueOnce(new Error('courrier en panne'));
      try {
        const reponse = (
          await poster(cookieEmploye, `/objectifs/${objectifPrincipal}/mises-a-jour`, {
            avancement: 90,
          }).expect(201)
        ).body as Objectif;
        expect(reponse.avancement).toBe(90);
        expect(espion).toHaveBeenCalled();
      } finally {
        espion.mockRestore();
      }
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — les objectifs de la période, sur l'écran d'évaluation
  // -------------------------------------------------------------------------

  describe("CA-6 — l'écran d'évaluation", () => {
    let objectifAncien = '';

    beforeAll(async () => {
      // Échu avant la période : hors du champ de l'évaluation.
      objectifAncien = (
        await creerOk(cookieManager, dossierEmploye, { ...CORPS, echeance: `${an - 2}-06-30` })
      ).id;
    });

    it("l'évaluateur lit les objectifs de la période, en lecture seule", async () => {
      const lus = (
        await request(app.getHttpServer())
          .get(url(`/performance/evaluations/${evaluationEmploye}/objectifs`))
          .set('Cookie', cookieManager)
          .expect(200)
      ).body as Objectif[];
      const ids = lus.map((o) => o.id);
      expect(ids).toContain(objectifPrincipal);
      expect(ids).not.toContain(objectifAncien);
      expect(
        lus.every(
          (o) =>
            !o.actions.modifier &&
            !o.actions.mettreAJour &&
            !o.actions.cloturer &&
            !o.actions.confirmerCompetence,
        ),
      ).toBe(true);
      // Hors score : l'avancement voyage, aucune note.
      expect(lus.find((o) => o.id === objectifPrincipal)?.avancement).toBe(90);
    });

    it("un manager sans relation à l'évaluation reçoit 404", async () => {
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationEmploye}/objectifs`))
        .set('Cookie', cookieManager2)
        .expect(404);
    });

    it('la route désigne les évaluateurs : sans `evaluation.saisir`, 403', async () => {
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationEmploye}/objectifs`))
        .set('Cookie', cookieEmploye)
        .expect(403);
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationEmploye}/objectifs`))
        .set('Cookie', cookieRh)
        .expect(403);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — jalons échus
  // -------------------------------------------------------------------------

  describe('CA-4 — la tâche des jalons échus', () => {
    let objectifEchu = '';
    let jalonEchu = '';

    beforeAll(async () => {
      const passe = `${an - 1}-01-15`;
      const cree = await creerOk(cookieManager, dossierEmploye, {
        ...CORPS,
        jalons: [{ libelle: 'Jalon oublié', echeance: passe }],
      });
      objectifEchu = cree.id;
      jalonEchu = cree.jalons[0]!.id;
      expect(cree.jalons[0]!.echu).toBe(true);
      // Sans compte, avec manager ; et titulaire sans manager.
      await creerOk(cookieManager, dossierSansCompte, {
        ...CORPS,
        jalons: [{ libelle: 'Jalon sans compte', echeance: passe }],
      });
      await creerOk(cookieRh2, dossierRh, {
        ...CORPS,
        jalons: [{ libelle: 'Jalon sans manager', echeance: passe }],
      });
    });

    it("notifie l'employé et son manager, une fois — on réserve avant d'envoyer", async () => {
      const premier = await worker.executer();
      expect(premier.notifies).toBe(3);

      expect(
        await notificationsDe(NOTIFICATION_TYPES.PERFORMANCE_JALON_ECHU, compteEmploye),
      ).toHaveLength(1);
      expect(
        (await notificationsDe(NOTIFICATION_TYPES.PERFORMANCE_JALON_ECHU_EQUIPE, compteManager))
          .length,
      ).toBeGreaterThanOrEqual(1);
      expect(
        await notificationsDe(NOTIFICATION_TYPES.PERFORMANCE_JALON_ECHU, compteRh),
      ).toHaveLength(1);

      // Idempotent : un jalon signalé sort de la sélection.
      const second = await worker.executer();
      expect(second).toEqual({ notifies: 0, dejaPris: 0 });
    });

    it('un jalon déjà réservé par une autre passe compte comme déjà pris', async () => {
      const rapport = { notifies: 0, dejaPris: 0 };
      await runWithTenant(TENANT_A, () =>
        (
          worker as unknown as {
            signaler: (id: string, r: typeof rapport) => Promise<void>;
          }
        ).signaler(jalonEchu, rapport),
      );
      expect(rapport).toEqual({ notifies: 0, dejaPris: 1 });
    });

    it('une échéance déplacée remet la réservation à zéro', async () => {
      await request(app.getHttpServer())
        .patch(url(`/objectifs/${objectifEchu}/jalons/${jalonEchu}`))
        .set('Cookie', cookieManager)
        .send({ echeance: `${an - 1}-02-15` })
        .expect(200);
      expect(await worker.executer()).toEqual({ notifies: 1, dejaPris: 0 });
    });

    it("le jour même de l'échéance, le jalon n'est pas encore échu", async () => {
      await creerOk(cookieManager, dossierEmploye, {
        ...CORPS,
        jalons: [{ libelle: 'Jalon du jour', echeance: `${an + 1}-01-10` }],
      });
      expect(await worker.executer(`${an + 1}-01-10`)).toEqual({ notifies: 0, dejaPris: 0 });
      expect((await worker.executer(`${an + 1}-01-11`)).notifies).toBeGreaterThanOrEqual(1);
    });

    it('la minuterie : une passe à la fois, et un échec est journalisé sans tomber', async () => {
      const tic = () => (worker as unknown as { tick: () => Promise<void> }).tick();
      const espion = jest
        .spyOn(worker, 'executer')
        .mockRejectedValueOnce(new Error('base injoignable'));
      try {
        await expect(tic()).resolves.toBeUndefined();
        // Deux passes simultanées : la seconde ne fait rien.
        espion.mockResolvedValue({ notifies: 0, dejaPris: 0 });
        await Promise.all([tic(), tic()]);
        expect(espion).toHaveBeenCalledTimes(2);
      } finally {
        espion.mockRestore();
      }
    });

    it('hors test, la minuterie se pose puis se retire', () => {
      const precedent = process.env['NODE_ENV'];
      process.env['NODE_ENV'] = 'development';
      try {
        worker.onModuleInit();
      } finally {
        process.env['NODE_ENV'] = precedent;
        worker.onModuleDestroy();
      }
      worker.onModuleInit();
      worker.onModuleDestroy();
    });
  });

  // -------------------------------------------------------------------------
  // Clôture — CA-5, CA-8
  // -------------------------------------------------------------------------

  describe('Clôture — CA-5, CA-8', () => {
    it("l'employé ne clôt pas — 403", async () => {
      await poster(cookieEmploye, `/objectifs/${objectifPrincipal}/cloturer`, {
        issue: 'ATTEINT',
      }).expect(403);
    });

    it('le manager clôt atteint : une compétence est proposée, rien n’est écrit au référentiel', async () => {
      const close = (
        await poster(cookieManager, `/objectifs/${objectifPrincipal}/cloturer`, {
          issue: 'ATTEINT',
          commentaire: 'Objectif tenu',
        }).expect(200)
      ).body as Objectif;
      expect(close.statut).toBe('ATTEINT');
      expect(close.closLe).not.toBeNull();
      expect(close.competenceVisee?.proposition).toBe('PROPOSEE');
      expect(close.actions).toMatchObject({
        modifier: false,
        mettreAJour: false,
        cloturer: false,
        confirmerCompetence: true,
      });
      expect(close.misesAJour[0]?.commentaire).toBe('Objectif tenu');

      const detenues = await runWithTenant(TENANT_A, () =>
        prisma.db.employeeSkill.findMany({ where: { employeeId: dossierEmploye } }),
      );
      expect(detenues).toHaveLength(0);

      const clotures = await journal(AUDIT_ACTIONS.CLOTURER);
      expect(clotures.at(-1)).toMatchObject({
        resourceId: objectifPrincipal,
        after: { statut: 'ATTEINT', proposition: 'PROPOSEE' },
      });
      // Le manager vient de clore lui-même : on ne le prévient pas.
      expect(
        await notificationsDe(
          NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_COMPETENCE_PROPOSEE,
          compteManager,
        ),
      ).toHaveLength(0);
    });

    it('CA-8 — clos, il est figé : 409 sur chaque geste', async () => {
      const clos = await patch(cookieManager, objectifPrincipal, {
        critereReussite: 'Une autre cible après coup, plus commode',
      }).expect(409);
      expect(JSON.stringify(clos.body)).toContain(REFUS_OBJECTIF.CLOS);

      const jalon = await poster(cookieManager, `/objectifs/${objectifPrincipal}/jalons`, {
        libelle: 'Trop tard',
        echeance: `${an + 1}-12-01`,
      }).expect(409);
      expect(JSON.stringify(jalon.body)).toContain(REFUS_OBJECTIF.JALON_SUR_CLOS);

      await request(app.getHttpServer())
        .patch(url(`/objectifs/${objectifPrincipal}/jalons/${jalonPrincipal}`))
        .set('Cookie', cookieManager)
        .send({ libelle: 'Trop tard' })
        .expect(409);
      await poster(
        cookieEmploye,
        `/objectifs/${objectifPrincipal}/jalons/${jalonPrincipal}/statut`,
        { statut: 'ATTEINT' },
      ).expect(409);
      await poster(cookieEmploye, `/objectifs/${objectifPrincipal}/mises-a-jour`, {
        avancement: 100,
      }).expect(409);
      await poster(cookieManager, `/objectifs/${objectifPrincipal}/cloturer`, {
        issue: 'NON_ATTEINT',
      }).expect(409);
    });

    it("CA-8 — l'employé reçoit toujours 403 sur le critère, clos ou non", async () => {
      await patch(cookieEmploye, objectifPrincipal, {
        critereReussite: 'Une autre cible après coup, plus commode',
      }).expect(403);
    });

    it('CA-8 en base — le déclencheur fige un objectif clos, enfants compris', async () => {
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.objective.update({
            where: { id: objectifPrincipal },
            data: { successCriterion: 'Réécrit par une porte dérobée' },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.objectiveUpdate.create({
            data: {
              tenantId: TENANT_A,
              objectiveId: objectifPrincipal,
              authorUserId: compteManager,
              progressPercent: 50,
            },
          }),
        ),
      ).rejects.toThrow();
      // Seule la proposition bouge, et dans son ordre : PROPOSEE → NULL est refusé.
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.objective.update({
            where: { id: objectifPrincipal },
            data: { skillProposal: null },
          }),
        ),
      ).rejects.toThrow();
    });

    it('CA-5 — le manager confirme : la compétence entre par la porte du référentiel', async () => {
      const confirme = (
        await poster(cookieManager, `/objectifs/${objectifPrincipal}/competence/confirmer`).expect(
          200,
        )
      ).body as Objectif;
      expect(confirme.competenceVisee?.proposition).toBe('CONFIRMEE');
      expect(confirme.actions.confirmerCompetence).toBe(false);

      const detenues = await runWithTenant(TENANT_A, () =>
        prisma.db.employeeSkill.findMany({
          where: { employeeId: dossierEmploye },
          select: { skillId: true, level: true, source: true },
        }),
      );
      // La source se déduit de la relation : le manager de l'équipe.
      expect(detenues).toEqual([{ skillId: competence, level: 4, source: 'MANAGER' }]);

      const decisions = await journal(AUDIT_ACTIONS.MODIFIER);
      expect(decisions.at(-1)).toMatchObject({
        resourceId: objectifPrincipal,
        before: { proposition: 'PROPOSEE' },
        after: { proposition: 'CONFIRMEE', competenceId: competence, niveau: 4 },
      });

      // Rien à confirmer une seconde fois.
      const encore = await poster(
        cookieManager,
        `/objectifs/${objectifPrincipal}/competence/ecarter`,
      ).expect(409);
      expect(JSON.stringify(encore.body)).toContain(REFUS_OBJECTIF.AUCUNE_PROPOSITION);
    });

    it("l'employé ne confirme pas sa propre compétence — 403", async () => {
      await poster(cookieEmploye, `/objectifs/${objectifPrincipal}/competence/confirmer`).expect(
        403,
      );
    });

    it('les RH clôturent : le manager du jour est prévenu, puis la proposition est écartée', async () => {
      const objectif = await creerOk(cookieRh2, dossierEmploye, {
        ...CORPS,
        competenceVisee: { competenceId: competence, niveau: 2 },
      });
      await poster(cookieRh2, `/objectifs/${objectif.id}/cloturer`, { issue: 'ATTEINT' }).expect(
        200,
      );
      const recues = await notificationsDe(
        NOTIFICATION_TYPES.PERFORMANCE_OBJECTIF_COMPETENCE_PROPOSEE,
        compteManager,
      );
      expect(recues).toHaveLength(1);

      const ecarte = (
        await poster(cookieRh2, `/objectifs/${objectif.id}/competence/ecarter`).expect(200)
      ).body as Objectif;
      expect(ecarte.competenceVisee?.proposition).toBe('ECARTEE');
      // Écarter n'écrit rien au référentiel : la ligne confirmée plus haut reste au niveau 4.
      const detenues = await runWithTenant(TENANT_A, () =>
        prisma.db.employeeSkill.findMany({
          where: { employeeId: dossierEmploye },
          select: { level: true },
        }),
      );
      expect(detenues).toEqual([{ level: 4 }]);
    });

    it('les RH confirment en portée entreprise : la source est RH', async () => {
      const objectif = await creerOk(cookieRh2, dossierAutre, {
        ...CORPS,
        competenceVisee: { competenceId: competence, niveau: 2 },
      });
      await poster(cookieRh2, `/objectifs/${objectif.id}/cloturer`, { issue: 'ATTEINT' }).expect(
        200,
      );
      await poster(cookieRh2, `/objectifs/${objectif.id}/competence/confirmer`).expect(200);
      const detenues = await runWithTenant(TENANT_A, () =>
        prisma.db.employeeSkill.findMany({
          where: { employeeId: dossierAutre },
          select: { source: true, level: true },
        }),
      );
      expect(detenues).toEqual([{ source: 'RH', level: 2 }]);
    });

    it('un objectif abandonné, ou sans compétence visée, ne propose rien', async () => {
      const abandonne = await creerOk(cookieManager, dossierEmploye, {
        ...CORPS,
        competenceVisee: { competenceId: competence, niveau: 2 },
      });
      const clos = (
        await poster(cookieManager, `/objectifs/${abandonne.id}/cloturer`, {
          issue: 'ABANDONNE',
          commentaire: '   ',
        }).expect(200)
      ).body as Objectif;
      expect(clos.competenceVisee?.proposition).toBeNull();
      // Un commentaire blanc n'est pas une mise à jour.
      expect(clos.misesAJour).toHaveLength(0);
      await poster(cookieManager, `/objectifs/${abandonne.id}/competence/confirmer`).expect(409);

      const sansCompetence = await creerOk(cookieManager, dossierEmploye);
      const atteint = (
        await poster(cookieManager, `/objectifs/${sansCompetence.id}/cloturer`, {
          issue: 'ATTEINT',
        }).expect(200)
      ).body as Objectif;
      expect(atteint.competenceVisee).toBeNull();
      await poster(cookieManager, `/objectifs/${sansCompetence.id}/competence/confirmer`).expect(
        409,
      );
    });

    it('une panne de notification à la clôture ne défait pas la clôture', async () => {
      const objectif = await creerOk(cookieRh2, dossierEmploye, {
        ...CORPS,
        competenceVisee: { competenceId: competence, niveau: 2 },
      });
      const espion = jest
        .spyOn(notifications, 'envoyer')
        .mockRejectedValueOnce(new Error('courrier en panne'));
      try {
        const clos = (
          await poster(cookieRh2, `/objectifs/${objectif.id}/cloturer`, {
            issue: 'ATTEINT',
          }).expect(200)
        ).body as Objectif;
        expect(clos.statut).toBe('ATTEINT');
        expect(espion).toHaveBeenCalled();
      } finally {
        espion.mockRestore();
      }
    });
  });

  // -------------------------------------------------------------------------
  // Concurrence — la base tranche par le statut de départ (`HRP-062`)
  // -------------------------------------------------------------------------

  describe('Concurrence — le statut de départ tranche en base', () => {
    /** La lecture d'avant l'écriture, telle qu'une seconde passe l'aurait faite. */
    const lectureObsolete = (surcharge: Record<string, unknown>) => {
      const original = service.lireLigne.bind(service);
      return jest
        .spyOn(service, 'lireLigne')
        .mockImplementation(async (id: string) => ({ ...(await original(id)), ...surcharge }));
    };

    it('modifier un objectif clos entre la lecture et l’écriture — 409', async () => {
      const espion = lectureObsolete({ status: 'EN_COURS' });
      try {
        const refus = await patch(cookieManager, objectifPrincipal, {
          intitule: 'Réécrit pendant la clôture',
        }).expect(409);
        expect(JSON.stringify(refus.body)).toContain(REFUS_OBJECTIF.CLOS);
      } finally {
        espion.mockRestore();
      }
    });

    it('clore deux fois en même temps — la seconde reçoit 409', async () => {
      const espion = lectureObsolete({ status: 'EN_COURS' });
      try {
        await poster(cookieManager, `/objectifs/${objectifPrincipal}/cloturer`, {
          issue: 'NON_ATTEINT',
        }).expect(409);
      } finally {
        espion.mockRestore();
      }
    });

    it('décider deux fois de la même proposition — la seconde reçoit 409', async () => {
      const espion = lectureObsolete({ skillProposal: 'PROPOSEE' });
      try {
        const refus = await poster(
          cookieManager,
          `/objectifs/${objectifPrincipal}/competence/ecarter`,
        ).expect(409);
        expect(JSON.stringify(refus.body)).toContain(REFUS_OBJECTIF.AUCUNE_PROPOSITION);
      } finally {
        espion.mockRestore();
      }
    });
  });
});
