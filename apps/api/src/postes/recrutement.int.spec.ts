import {
  PERMISSIONS,
  REFUS_POURVOI,
  REFUS_PUBLICATION,
  ROLES,
  SCOPES,
  type DemandePosteFiche,
  type Paginated,
  type PostePilotageLigne,
  type PreRemplissageEmploye,
  type PublicationExterne,
} from '@hrp/shared';
import { Test } from '@nestjs/testing';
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
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Pilotage, publication et clôture d'un poste — `HRP-108`, `HRP-114`,
 * `HRP-115`.
 *
 * La fin du parcours d'un poste, éprouvée par l'API :
 *
 *  • `HRP-108` — la liste ne porte que le périmètre de la portée, ses
 *    compteurs et son tableau partagent un seul `where`, les filtres
 *    resserrent, la colonne budgétaire est **absente** sans le droit, et
 *    les candidatures internes s'y comptent ;
 *  • `HRP-114` — une seconde plateforme n'est pas une seconde ouverture,
 *    la clôture d'une offre ne clôt pas le poste, la concurrence se tranche
 *    par le statut, la prolongation lève le signalement, et rien ne se ferme
 *    tout seul ;
 *  • `HRP-115` — le mode se déclare et ses incohérences sont refusées, le
 *    poste ne se pourvoit qu'une fois, le pré-remplissage n'existe qu'une
 *    fois pourvu, la création d'un dossier rattache le poste dans sa
 *    transaction, et clore range les candidatures.
 */
const MOT_DE_PASSE = 'MotDePasseAssezLong!1';
const MOTIVATION = 'Je connais bien l’équipe et je souhaite évoluer vers ce poste.';
const LIEN = 'https://www.keejob.com/offre/12345';

describe('Pilotage, publication et clôture des postes — HRP-108, HRP-114, HRP-115', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  let cookieRh: string;
  let cookieDirecteur: string;
  let cookieChef: string;
  let cookieSalarie: string;
  let cookieCollegue: string;
  let chefId: string;
  let salarieId: string;
  let collegueId: string;
  let partiId: string;
  let departementId: string;
  let autreDepartementId: string;
  let siteId: string;

  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const http = () => request(app.getHttpServer());

  const jourIso = (date: Date) => date.toISOString().slice(0, 10);
  const dansJours = (jours: number) => jourIso(new Date(Date.now() + jours * 86_400_000));

  const geste = (id: string, action: string, cookie: string, corps: object = {}) =>
    http()
      .post(url(`/postes/demandes/${id}/${action}`))
      .set('Cookie', cookie)
      .send(corps);

  const lire = async (id: string, cookie = cookieRh) =>
    (
      await http()
        .get(url(`/postes/demandes/${id}`))
        .set('Cookie', cookie)
    ).body as DemandePosteFiche;

  const brouillon = async (surcharge: object = {}) => {
    const creation = await http()
      .post(url('/postes/demandes'))
      .set('Cookie', cookieChef)
      .send({
        intitule: 'Analyste',
        departementId,
        managerRecruteurId: chefId,
        typeContrat: 'CDI',
        motif: 'CREATION',
        budgetMin: '30000',
        budgetMax: '45000',
        competences: [],
        ...surcharge,
      });
    expect(creation.status).toBe(201);
    return (creation.body as { id: string }).id;
  };

  const validee = async (surcharge: object = {}) => {
    const id = await brouillon(surcharge);
    expect((await geste(id, 'soumettre', cookieChef)).status).toBe(204);
    expect((await geste(id, 'approuver', cookieDirecteur)).status).toBe(204);
    return id;
  };

  const ouverte = async (surcharge: object = {}) => {
    const id = await validee(surcharge);
    expect((await geste(id, 'ouvrir-interne', cookieRh)).status).toBe(204);
    return id;
  };

  const publier = (id: string, corps: object = {}) =>
    http()
      .post(url(`/postes/demandes/${id}/publications`))
      .set('Cookie', cookieRh)
      .send({ plateforme: 'Keejob', lienOffre: LIEN, ...corps });

  const publications = async (id: string) =>
    (
      (
        await http()
          .get(url(`/postes/demandes/${id}/publications`))
          .set('Cookie', cookieRh)
      ).body as { publications: PublicationExterne[] }
    ).publications;

  const postuler = (posteId: string, cookie: string) =>
    http()
      .post(url(`/moi/postes/${posteId}/candidature`))
      .set('Cookie', cookie)
      .send({ motivation: MOTIVATION });

  const statutsDesCandidatures = (posteId: string) =>
    runWithTenant(TENANT_A, async () =>
      (
        await prisma.db.internalApplication.findMany({
          where: { jobRequestId: posteId },
          select: { employeeId: true, status: true },
        })
      ).reduce<Record<string, string>>((acc, l) => ({ ...acc, [l.employeeId]: l.status }), {}),
    );

  const journalDe = async (action: string, resourceType: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { action, resourceType },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  const lister = (query = '', cookie = cookieRh) =>
    http()
      .get(url(`/postes/demandes${query}`))
      .set('Cookie', cookie);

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
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.notification.deleteMany({});
      await prisma.db.internalApplication.deleteMany({});
      await prisma.db.externalPosting.deleteMany({});
      await prisma.db.jobRequest.deleteMany({});
      await prisma.db.workflow.deleteMany({});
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
    const directeur = await compte('directeur@a.tn');
    const compteChef = await compte('chef@a.tn');
    const compteSalarie = await compte('salarie@a.tn');
    const compteCollegue = await compte('collegue@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(directeur, ROLES.MANAGER);
      await attributions.assignSystemRole(compteChef, ROLES.MANAGER);
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteCollegue, ROLES.EMPLOYEE);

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
      departementId = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
          select: { id: true },
        })
      ).id;
      autreDepartementId = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'FIN', name: 'Finance' },
          select: { id: true },
        })
      ).id;
    });

    let numero = 0;
    const dossier = (surcharge: Record<string, unknown>) =>
      runWithTenant(TENANT_A, async () => {
        numero += 1;
        return (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: `E-${String(numero).padStart(3, '0')}`,
              firstName: 'Prénom',
              lastName: `Nom${numero}`,
              workEmail: `e${numero}@a.tn`,
              jobTitle: 'Développeur',
              departmentId: departementId,
              siteId,
              status: 'ACTIVE',
              hireDate: new Date('2023-01-01T00:00:00.000Z'),
              ...surcharge,
            },
            select: { id: true },
          })
        ).id;
      });

    const directeurId = await dossier({ firstName: 'Leila', userId: directeur });
    chefId = await dossier({ firstName: 'Sami', userId: compteChef, managerId: directeurId });
    salarieId = await dossier({ firstName: 'Amina', userId: compteSalarie, managerId: chefId });
    collegueId = await dossier({ firstName: 'Karim', userId: compteCollegue, managerId: chefId });
    partiId = await dossier({
      firstName: 'Omar',
      status: 'LEFT',
      departureDate: new Date('2026-06-30T00:00:00.000Z'),
    });

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieDirecteur = await cookie(directeur);
    cookieChef = await cookie(compteChef);
    cookieSalarie = await cookie(compteSalarie);
    cookieCollegue = await cookie(compteCollegue);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // HRP-108 — la liste de pilotage
  // -------------------------------------------------------------------------

  describe('HRP-108 — liste de pilotage', () => {
    it('le compteur et le tableau disent la même chose, filtres compris — CA-2', async () => {
      await brouillon();
      await validee();
      await brouillon({ departementId: autreDepartementId, intitule: 'Contrôleur' });

      const tout = (await lister()).body as Paginated<PostePilotageLigne>;
      expect(tout.total).toBe(3);
      expect(tout.items).toHaveLength(3);

      const validees = (await lister('?statut=VALIDEE')).body as Paginated<PostePilotageLigne>;
      expect(validees.total).toBe(1);
      expect(validees.items).toHaveLength(1);

      const finance = (await lister(`?departementId=${autreDepartementId}`))
        .body as Paginated<PostePilotageLigne>;
      expect(finance.items.map((ligne) => ligne.intitule)).toEqual(['Contrôleur']);
    });

    it('l’ancienneté dans l’état vient du serveur et le délai n’existe qu’une fois pourvu', async () => {
      await validee();

      const [ligne] = ((await lister()).body as Paginated<PostePilotageLigne>).items;
      expect(Number.isNaN(Date.parse(ligne?.entreDansLEtatLe ?? ''))).toBe(false);
      expect(ligne?.ancienneteDansLEtatJours).toBe(0);
      expect(ligne?.sansOuvertureSignalee).toBe(false);
      // Rien de pourvu n'est pas zéro (`HRP-083`, `HRP-092`).
      expect(ligne?.delaiRecrutementCentiemesDeJour).toBeNull();
    });

    it('compte les candidatures internes du poste', async () => {
      const id = await ouverte();
      await postuler(id, cookieSalarie);
      await postuler(id, cookieCollegue);

      const [ligne] = ((await lister()).body as Paginated<PostePilotageLigne>).items;
      expect(ligne?.candidaturesInternesCount).toBe(2);
    });

    it('la colonne budgétaire est absente sans le droit, pas vide — CA-6', async () => {
      await brouillon();

      const [rh] = ((await lister()).body as Paginated<PostePilotageLigne>).items;
      expect(rh?.budgetLisible).toBe(true);
      expect(rh?.budget).toBeDefined();

      // Un rôle personnalisé détenant la liste sans le budget.
      const lecteur = (
        await auth.createUser({
          tenantId: TENANT_A,
          email: 'lecteur@a.tn',
          password: MOT_DE_PASSE,
        })
      ).id;
      await runWithTenant(TENANT_A, async () => {
        const role = await prisma.db.role.create({
          data: {
            tenantId: TENANT_A,
            code: 'lecteur_postes',
            label: 'Lecteur des postes',
            isSystem: false,
            allowedScopes: ['ENTREPRISE'],
            defaultScope: 'ENTREPRISE',
          },
          select: { id: true },
        });
        await prisma.db.rolePermission.create({
          data: {
            tenantId: TENANT_A,
            roleId: role.id,
            permissionCode: PERMISSIONS.POSTES_DEMANDE_CONSULTER,
          },
        });
        await attributions.assign({ userId: lecteur, roleId: role.id, scope: SCOPES.ENTREPRISE });
      });
      const cookieLecteur = `hrp_session=${(await auth.ouvrirSession(lecteur)).token}`;

      const [ligne] = ((await lister('', cookieLecteur)).body as Paginated<PostePilotageLigne>)
        .items;
      expect(ligne?.budgetLisible).toBe(false);
      expect(ligne).not.toHaveProperty('budget');
    });

    it('un salarié ne lit plus la liste de pilotage — gap tranché par HRP-112', async () => {
      await brouillon();

      expect((await lister('', cookieSalarie)).status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------
  // HRP-114 — suivi de publication externe
  // -------------------------------------------------------------------------

  describe('HRP-114 — suivi de publication externe', () => {
    it('une seconde plateforme n’est pas une seconde ouverture — CA-3', async () => {
      const id = await ouverte();

      expect((await publier(id)).status).toBe(201);
      expect((await lire(id)).statut).toBe('OUVERTE_EXTERNE');

      const seconde = await publier(id, {
        plateforme: 'LinkedIn',
        lienOffre: 'https://www.linkedin.com/jobs/1',
      });
      expect(seconde.status).toBe(201);
      expect(await publications(id)).toHaveLength(2);
      // Une seule ouverture externe au journal : la seconde est un ajout.
      const ouvertures = (await journalDe('ouvrir', 'demande_poste')).filter(
        (entree) => (entree.after as { statut: string }).statut === 'OUVERTE_EXTERNE',
      );
      expect(ouvertures).toHaveLength(1);
      expect(await journalDe('publier', 'publication_externe')).toHaveLength(2);
    });

    it('refuse un lien en clair, et un brouillon ne se publie pas — CA-1, CA-7', async () => {
      const id = await ouverte();
      const enClair = await publier(id, { lienOffre: 'http://www.keejob.com/offre/1' });
      expect(enClair.status).toBe(422);

      const brouillonId = await brouillon();
      const refus = await publier(brouillonId);
      expect(refus.status).toBe(409);
      expect((refus.body as { message: string }).message).toBe(
        REFUS_PUBLICATION.POSTE_NON_PUBLIABLE,
      );
    });

    it('clôturer une offre ne clôt pas le poste, et ne se fait qu’une fois — CA-4', async () => {
      const id = await ouverte();
      const offre = (await publier(id)).body as PublicationExterne;
      const cloturer = () =>
        http()
          .post(url(`/postes/demandes/${id}/publications/${offre.id}/cloturer`))
          .set('Cookie', cookieRh)
          .send({ issue: 'CLOSE', commentaire: 'Offre retirée de la plateforme.' });

      const premiere = await cloturer();
      expect(premiere.status).toBe(201);
      expect((premiere.body as PublicationExterne).statut).toBe('CLOSE');
      expect((await lire(id)).statut).toBe('OUVERTE_EXTERNE');

      const seconde = await cloturer();
      expect(seconde.status).toBe(409);
      expect((seconde.body as { message: string }).message).toBe(REFUS_PUBLICATION.DEJA_CLOTUREE);
    });

    it('une échéance atteinte se signale, la prolongation la lève — CA-5', async () => {
      const id = await ouverte();
      const offre = (await publier(id, { clotureLePrevue: dansJours(0) }))
        .body as PublicationExterne;
      expect(offre.aCloturer).toBe('ECHEANCE_ATTEINTE');

      const prolongee = await http()
        .post(url(`/postes/demandes/${id}/publications/${offre.id}/prolonger`))
        .set('Cookie', cookieRh)
        .send({ clotureLePrevue: dansJours(30) });

      expect(prolongee.status).toBe(201);
      expect((prolongee.body as PublicationExterne).aCloturer).toBeNull();
      expect(await journalDe('prolonger_publication', 'publication_externe')).toHaveLength(1);
    });

    it('un poste terminé signale ses offres encore en ligne, sans les fermer', async () => {
      const id = await ouverte();
      await publier(id);
      expect((await geste(id, 'pourvoir', cookieRh, { mode: 'EXTERNE' })).status).toBe(201);

      const [offre] = await publications(id);
      expect(offre?.statut).toBe('EN_LIGNE');
      expect(offre?.aCloturer).toBe('POSTE_TERMINE');
    });

    it('une publication inconnue répond 404', async () => {
      const id = await ouverte();

      const reponse = await http()
        .post(
          url(`/postes/demandes/${id}/publications/01930000-0000-7000-8000-00000000dead/prolonger`),
        )
        .set('Cookie', cookieRh)
        .send({ clotureLePrevue: dansJours(30) });

      expect(reponse.status).toBe(404);
    });
  });

  // -------------------------------------------------------------------------
  // HRP-115 — clôture « pourvu »
  // -------------------------------------------------------------------------

  describe('HRP-115 — clôture « pourvu » et pré-remplissage', () => {
    it('le mode est déclaré : ses incohérences sont refusées, pas ignorées', async () => {
      const id = await ouverte();

      const sansDossier = await geste(id, 'pourvoir', cookieRh, { mode: 'INTERNE' });
      expect(sansDossier.status).toBe(422);
      expect(JSON.stringify(sansDossier.body)).toContain(REFUS_POURVOI.EMPLOYE_REQUIS);

      const externeNomme = await geste(id, 'pourvoir', cookieRh, {
        mode: 'EXTERNE',
        employeId: salarieId,
      });
      expect(externeNomme.status).toBe(422);
      expect(JSON.stringify(externeNomme.body)).toContain(REFUS_POURVOI.EMPLOYE_INATTENDU);

      const parti = await geste(id, 'pourvoir', cookieRh, { mode: 'INTERNE', employeId: partiId });
      expect(JSON.stringify(parti.body)).toContain(REFUS_POURVOI.EMPLOYE_INDISPONIBLE);

      expect((await lire(id)).statut).toBe('OUVERTE_INTERNE');
    });

    it('en interne : rattache, range les candidatures et conduit à la fiche — CA-2, CA-6', async () => {
      const id = await ouverte();
      await postuler(id, cookieSalarie);
      await postuler(id, cookieCollegue);

      const reponse = await geste(id, 'pourvoir', cookieRh, {
        mode: 'INTERNE',
        employeId: salarieId,
      });

      expect(reponse.status).toBe(201);
      const suite = reponse.body as PreRemplissageEmploye;
      expect(suite.suite).toBe('CHANGEMENT_DE_POSTE');
      expect(suite.employeRecrute?.id).toBe(salarieId);
      expect(await statutsDesCandidatures(id)).toEqual({
        [salarieId]: 'RETENUE',
        [collegueId]: 'NON_RETENUE',
      });
      expect(await journalDe('recruter', 'demande_poste')).toHaveLength(1);
    });

    it('en externe : la création du dossier rattache le poste dans sa transaction — CA-1, CA-3', async () => {
      const id = await ouverte();
      const pourvu = await geste(id, 'pourvoir', cookieRh, { mode: 'EXTERNE' });
      expect(pourvu.status).toBe(201);
      const suite = pourvu.body as PreRemplissageEmploye;
      expect(suite.suite).toBe('CREATION_EMPLOYE');
      expect(suite.employeRecrute).toBeNull();
      expect(suite.departementId).toBe(departementId);
      expect(suite.siteId).toBe(siteId);

      const pre = await http()
        .get(url(`/postes/demandes/${id}/pre-remplissage-employe`))
        .set('Cookie', cookieRh);
      expect(pre.status).toBe(200);

      const creation = await http()
        .post(url('/employes'))
        .set('Cookie', cookieRh)
        .send({
          matricule: 'N-001',
          prenom: 'Nadia',
          nom: 'Recrutée',
          emailPro: 'nadia@a.tn',
          poste: suite.poste,
          departementId: suite.departementId,
          siteId: suite.siteId,
          managerId: suite.managerId,
          dateEmbauche: dansJours(15),
          demandePosteId: id,
        });
      expect(creation.status).toBe(201);
      const nouveau = (creation.body as { id: string }).id;

      const rattache = await runWithTenant(TENANT_A, () =>
        prisma.db.jobRequest.findUniqueOrThrow({
          where: { id },
          select: { employeeHiredId: true },
        }),
      );
      expect(rattache.employeeHiredId).toBe(nouveau);

      // Un poste ne se pourvoit qu'une fois : un second dossier est refusé,
      // et rien n'est créé (`CA-3`).
      const doublon = await http()
        .post(url('/employes'))
        .set('Cookie', cookieRh)
        .send({
          matricule: 'N-002',
          prenom: 'Second',
          nom: 'Dossier',
          emailPro: 'second@a.tn',
          poste: suite.poste,
          departementId: suite.departementId,
          siteId: suite.siteId,
          dateEmbauche: dansJours(15),
          demandePosteId: id,
        });
      expect(doublon.status).toBe(409);
      expect(JSON.stringify(doublon.body)).toContain(REFUS_POURVOI.DEJA_RATTACHE);
    });

    it('le pré-remplissage n’existe pas avant que le poste soit pourvu', async () => {
      const id = await ouverte();

      const reponse = await http()
        .get(url(`/postes/demandes/${id}/pre-remplissage-employe`))
        .set('Cookie', cookieRh);

      expect(reponse.status).toBe(409);
      expect((reponse.body as { message: string }).message).toBe(REFUS_POURVOI.POSTE_NON_POURVU);
    });

    it('la base refuse de changer le dossier rattaché une fois posé', async () => {
      const id = await ouverte();
      await geste(id, 'pourvoir', cookieRh, { mode: 'INTERNE', employeId: salarieId });

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.jobRequest.update({
            where: { id },
            data: { employeeHiredId: collegueId },
          }),
        ),
      ).rejects.toThrow();
    });

    it('clore exige un motif et range toutes les candidatures — CA-6', async () => {
      const id = await ouverte();
      await postuler(id, cookieSalarie);

      expect((await geste(id, 'clore', cookieRh, { motif: 'Court' })).status).toBe(422);

      const clos = await geste(id, 'clore', cookieRh, {
        motif: 'Budget gelé pour le semestre.',
      });
      expect(clos.status).toBe(204);
      expect((await lire(id)).statut).toBe('CLOSE');
      expect(await statutsDesCandidatures(id)).toEqual({ [salarieId]: 'NON_RETENUE' });
    });
  });
});
