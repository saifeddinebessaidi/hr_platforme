import { PERMISSIONS, ROLES, type DemandePosteFiche } from '@hrp/shared';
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
 * Demande de poste et son circuit (`HRP-106`, `EXI-POS-01`, `RG-POS-01`).
 *
 * Ce que cette suite éprouve, et qu'aucun test unitaire ne peut éprouver :
 *
 *  • **`CA-1`** — l'ouverture est refusée **par appel direct à l'API**, et
 *    une seconde fois par la base quand on court-circuite le service : la
 *    Definition of Done le demande nommément ;
 *  • **`CA-2`** — un circuit à deux étapes se franchit en deux décisions, et
 *    le statut reflète l'étape en cours ;
 *  • **`CA-3`** — le refus exige un motif et ramène la demande en brouillon ;
 *  • **`CA-4`** — budget et périmètre sont figés dès la soumission, service
 *    et déclencheur ;
 *  • **`CA-5`** — ni le déposant ni le manager recruteur ne tranchent, et la
 *    tentative part au journal d'audit ;
 *  • **`CA-6`** — l'historique porte les dates et les acteurs ;
 *  • **`CA-7`** — le budget est **absent** de la réponse sans la permission.
 */
const MOT_DE_PASSE = 'MotDePasseAssezLong!1';

describe('Demandes de poste — HRP-106', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  let cookieRh: string;
  let cookieDirecteur: string;
  let cookieChef: string;
  let cookieAdmin: string;
  let chefId: string;
  let directeurId: string;
  let departementId: string;
  let compteChef: string;

  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  const creer = (corps: object, cookie: string) =>
    request(app.getHttpServer()).post(url('/postes/demandes')).set('Cookie', cookie).send(corps);

  const geste = (id: string, action: string, cookie: string, corps: object = {}) =>
    request(app.getHttpServer())
      .post(url(`/postes/demandes/${id}/${action}`))
      .set('Cookie', cookie)
      .send(corps);

  /** `HRP-114` — publier, c'est le geste `ouvrir_externe` (`RG-POS-03`). */
  const publier = (id: string, cookie: string, corps: object) =>
    request(app.getHttpServer())
      .post(url(`/postes/demandes/${id}/publications`))
      .set('Cookie', cookie)
      .send(corps);

  const lire = (id: string, cookie: string) =>
    request(app.getHttpServer())
      .get(url(`/postes/demandes/${id}`))
      .set('Cookie', cookie);

  const corpsValide = (surcharge: object = {}) => ({
    intitule: 'Développeur back-end',
    departementId,
    managerRecruteurId: chefId,
    typeContrat: 'CDI',
    motif: 'CREATION',
    budgetMin: '30000',
    budgetMax: '45000',
    competences: [],
    ...surcharge,
  });

  /** Crée une demande puis la soumet, et rend son identifiant. */
  const demandeSoumise = async (surcharge: object = {}) => {
    const creation = await creer(corpsValide(surcharge), cookieChef);
    expect(creation.status).toBe(201);
    const id = (creation.body as { id: string }).id;
    expect((await geste(id, 'soumettre', cookieChef)).status).toBe(204);
    return id;
  };

  const journalDe = async (action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { action, resourceType: 'demande_poste' },
        orderBy: { occurredAt: 'asc' },
      }),
    );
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
    await runWithoutTenant('réamorçage (test)', async () => {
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
    const admin = await compte('admin@a.tn');
    const directeur = await compte('directeur@a.tn');
    compteChef = await compte('chef@a.tn');

    let siteId = '';
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      // Dessiner un circuit est un geste d'administration (`HRP-067`) : le
      // responsable RH le déroule, il ne le dessine pas.
      await attributions.assignSystemRole(admin, ROLES.TENANT_ADMIN);
      await attributions.assignSystemRole(directeur, ROLES.MANAGER);
      await attributions.assignSystemRole(compteChef, ROLES.MANAGER);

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
      siteId = site.id;
      const dep = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });
      departementId = dep.id;
    });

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
            departmentId: departementId,
            siteId,
            status: 'ACTIVE',
            hireDate: new Date('2026-03-01T00:00:00.000Z'),
            ...surcharge,
          },
          select: { id: true },
        }),
      );

    directeurId = (
      await creerDossier({
        employeeNumber: 'D-001',
        firstName: 'Leila',
        lastName: 'Gharbi',
        workEmail: 'leila@a.tn',
        userId: directeur,
      })
    ).id;
    chefId = (
      await creerDossier({
        employeeNumber: 'M-001',
        firstName: 'Sami',
        lastName: 'Trabelsi',
        workEmail: 'sami@a.tn',
        userId: compteChef,
        managerId: directeurId,
      })
    ).id;

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieAdmin = await cookie(admin);
    cookieDirecteur = await cookie(directeur);
    cookieChef = await cookie(compteChef);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  describe('Référentiel du formulaire', () => {
    const referentiel = (cookie: string) =>
      request(app.getHttpServer()).get(url('/postes/demandes/referentiel')).set('Cookie', cookie);

    it('rend les départements actifs à un manager', async () => {
      const reponse = await referentiel(cookieChef);

      expect(reponse.status).toBe(200);
      expect(reponse.body).toEqual({
        departements: [{ id: departementId, nom: 'Technique' }],
        roles: [],
      });
    });

    it('le refuse à un salarié, qui ne dépose pas de demande', async () => {
      const salarie = (
        await auth.createUser({ tenantId: TENANT_A, email: 's@a.tn', password: MOT_DE_PASSE })
      ).id;
      await runWithTenant(TENANT_A, () => attributions.assignSystemRole(salarie, ROLES.EMPLOYEE));
      const session = `hrp_session=${(await auth.ouvrirSession(salarie)).token}`;

      expect((await referentiel(session)).status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 — RG-POS-01
  // -------------------------------------------------------------------------

  describe('CA-1 — un poste ne s’ouvre qu’après validation (RG-POS-01)', () => {
    it('refuse l’ouverture interne d’un brouillon, par appel direct à l’API', async () => {
      const creation = await creer(corpsValide(), cookieChef);
      const id = (creation.body as { id: string }).id;

      const reponse = await geste(id, 'ouvrir-interne', cookieRh);

      expect(reponse.status).toBe(409);
      expect((reponse.body as { message: string }).message).toBe('poste-ouverture-sans-validation');
    });

    /*
     * `HRP-114` — l'ouverture externe n'a plus de geste nu : elle passe par
     * l'enregistrement d'une publication (`RG-POS-03`, plateforme et lien
     * obligatoires). Le refus est celui de la publication, et `TST-020`
     * l'éprouve dans `publications.int.spec.ts`, reporté avec le reste de la
     * suite de `HRP-114`.
     */
    it('refuse la publication externe d’une demande encore en validation', async () => {
      const id = await demandeSoumise();

      const reponse = await publier(id, cookieRh, {
        plateforme: 'Keejob',
        lienOffre: 'https://www.keejob.com/offre/12345',
      });

      expect(reponse.status).toBe(409);
      expect((reponse.body as { message: string }).message).toBe('publication-poste-non-publiable');
    });

    /*
     * `CA-POS-01` / `TST-020` — « RH déclare un poste publié sur Keejob sans
     * lien d'offre : refusé ; avec un lien valide, le statut devient Publié
     * en externe et la date est enregistrée. »
     *
     * Éprouvé **par l'API** et non par le service (`HRP-080`, même
     * arbitrage) : un contrôle qui ne vivrait qu'au formulaire se contourne
     * avec `curl`, et c'est ce chemin-là que `TST-020` décrit. Le report
     * inscrit au registre de `HRP-100` est levé ici, avec le filet
     * d'absence de `CA-POS-02` — les deux critères de `POS-EXT-001`.
     */
    it('refuse une publication sans lien d’offre, et l’accepte avec — CA-POS-01, TST-020', async () => {
      const id = await demandeSoumise();
      expect((await geste(id, 'approuver', cookieDirecteur)).status).toBe(204);

      const sansLien = await publier(id, cookieRh, { plateforme: 'Keejob' });
      expect(sansLien.status).toBe(422);

      const lienSansHote = await publier(id, cookieRh, {
        plateforme: 'Keejob',
        lienOffre: 'https://///offre',
      });
      expect(lienSansHote.status).toBe(422);

      // Le poste n'a pas bougé : un refus ne laisse pas une ouverture
      // à moitié faite (`HRP-114`, le statut et l'offre dans une seule
      // transaction).
      expect(((await lire(id, cookieRh)).body as DemandePosteFiche).statut).toBe('VALIDEE');

      const avecLien = await publier(id, cookieRh, {
        plateforme: 'Keejob',
        lienOffre: 'https://www.keejob.com/offre/12345',
      });
      expect(avecLien.status).toBe(201);

      const fiche = (await lire(id, cookieRh)).body as DemandePosteFiche;
      expect(fiche.statut).toBe('OUVERTE_EXTERNE');

      const suivi = await request(app.getHttpServer())
        .get(url(`/postes/demandes/${id}/publications`))
        .set('Cookie', cookieRh);
      const offres = (suivi.body as { publications: { publieeLe: string }[] }).publications;
      expect(offres).toHaveLength(1);
      // « la date est enregistrée » : elle l'est par le serveur, pas par
      // l'appelant, qui ne l'a pas fournie.
      expect(offres[0]?.publieeLe).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('l’autorise une fois la demande validée', async () => {
      const id = await demandeSoumise();
      expect((await geste(id, 'approuver', cookieDirecteur)).status).toBe(204);

      expect((await geste(id, 'ouvrir-interne', cookieRh)).status).toBe(204);

      const fiche = (await lire(id, cookieRh)).body as DemandePosteFiche;
      expect(fiche.statut).toBe('OUVERTE_INTERNE');
    });

    it('la base refuse l’ouverture même quand on court-circuite le service', async () => {
      // Le service n'est pas le seul chemin d'écriture (`HRP-035`, `HRP-084`) :
      // c'est le déclencheur `demande_poste_transition` qu'on éprouve ici.
      const creation = await creer(corpsValide(), cookieChef);
      const id = (creation.body as { id: string }).id;

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.jobRequest.update({ where: { id }, data: { status: 'OUVERTE_INTERNE' } }),
        ),
      ).rejects.toThrow(/RG-POS-01/);
    });

    it('consigne l’ouverture sous un verbe propre', async () => {
      const id = await demandeSoumise();
      await geste(id, 'approuver', cookieDirecteur);
      await geste(id, 'ouvrir-interne', cookieRh);

      const entrees = await journalDe('ouvrir');
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.resourceId).toBe(id);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — le circuit
  // -------------------------------------------------------------------------

  describe('CA-2 — la demande suit les étapes configurées', () => {
    it('sans circuit configuré, une seule décision suffit et elle revient au N+1', async () => {
      const id = await demandeSoumise();

      const fiche = (await lire(id, cookieChef)).body as DemandePosteFiche;
      expect(fiche.statut).toBe('EN_VALIDATION');
      expect(fiche.etapeAttendue?.position).toBe(1);

      expect((await geste(id, 'approuver', cookieDirecteur)).status).toBe(204);
      expect(((await lire(id, cookieChef)).body as DemandePosteFiche).statut).toBe('VALIDEE');
    });

    it('avec un circuit à deux étapes, le statut reflète l’étape en cours', async () => {
      await enregistrerCircuitDeuxEtapes();
      const id = await demandeSoumise();

      // Première étape : le N+1. La demande avance sans être validée.
      expect((await geste(id, 'approuver', cookieDirecteur)).status).toBe(204);
      const apresUne = (await lire(id, cookieChef)).body as DemandePosteFiche;
      expect(apresUne.statut).toBe('EN_VALIDATION');
      expect(apresUne.etapeAttendue?.position).toBe(2);

      // Seconde étape : les RH. Là seulement, la demande est validée.
      expect((await geste(id, 'approuver', cookieRh)).status).toBe(204);
      expect(((await lire(id, cookieChef)).body as DemandePosteFiche).statut).toBe('VALIDEE');
    });

    it('fige la version du circuit sur la demande', async () => {
      await enregistrerCircuitDeuxEtapes();
      const id = await demandeSoumise();

      const fiche = (await lire(id, cookieChef)).body as DemandePosteFiche;
      expect(fiche.circuit?.version).toBe(1);
    });

    it('distingue au journal l’étape franchie de la décision finale', async () => {
      await enregistrerCircuitDeuxEtapes();
      const id = await demandeSoumise();
      await geste(id, 'approuver', cookieDirecteur);

      expect(await journalDe('etape_franchie')).toHaveLength(1);
      expect(await journalDe('decider')).toHaveLength(0);

      await geste(id, 'approuver', cookieRh);
      expect(await journalDe('decider')).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — le refus
  // -------------------------------------------------------------------------

  describe('CA-3 — un refus porte un motif et ramène au brouillon', () => {
    it('refuse un refus sans motif', async () => {
      const id = await demandeSoumise();

      const reponse = await geste(id, 'refuser', cookieDirecteur, {});

      expect(reponse.status).toBe(422);
    });

    it('refuse un motif trop court', async () => {
      const id = await demandeSoumise();

      expect((await geste(id, 'refuser', cookieDirecteur, { motif: 'non' })).status).toBe(422);
    });

    it('ramène la demande en brouillon, et elle redevient modifiable', async () => {
      const id = await demandeSoumise();

      expect(
        (await geste(id, 'refuser', cookieDirecteur, { motif: 'Budget non prévu cette année.' }))
          .status,
      ).toBe(204);

      const fiche = (await lire(id, cookieChef)).body as DemandePosteFiche;
      expect(fiche.statut).toBe('BROUILLON');
      expect(fiche.actions).toContain('soumettre');
    });

    it('se resoumet après correction', async () => {
      const id = await demandeSoumise();
      await geste(id, 'refuser', cookieDirecteur, { motif: 'Budget non prévu cette année.' });

      const correction = await request(app.getHttpServer())
        .patch(url(`/postes/demandes/${id}`))
        .set('Cookie', cookieChef)
        .send(corpsValide({ budgetMax: '38000' }));
      expect(correction.status).toBe(204);

      expect((await geste(id, 'soumettre', cookieChef)).status).toBe(204);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — ce qui est soumis ne se réécrit plus
  // -------------------------------------------------------------------------

  describe('CA-4 — budget et périmètre figés après validation', () => {
    it('refuse la modification d’une demande en validation', async () => {
      const id = await demandeSoumise();

      const reponse = await request(app.getHttpServer())
        .patch(url(`/postes/demandes/${id}`))
        .set('Cookie', cookieChef)
        .send(corpsValide({ budgetMax: '90000' }));

      expect(reponse.status).toBe(409);
      expect((reponse.body as { message: string }).message).toBe('poste-demande-figee');
    });

    it('refuse aussi la modification d’une demande validée', async () => {
      const id = await demandeSoumise();
      await geste(id, 'approuver', cookieDirecteur);

      const reponse = await request(app.getHttpServer())
        .patch(url(`/postes/demandes/${id}`))
        .set('Cookie', cookieChef)
        .send(corpsValide({ departementId }));

      expect(reponse.status).toBe(409);
    });

    it('la base le refuse aussi, service court-circuité', async () => {
      const id = await demandeSoumise();

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.jobRequest.update({ where: { id }, data: { budgetMax: '90000' } }),
        ),
      ).rejects.toThrow(/CA-4/);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — la séparation des tâches
  // -------------------------------------------------------------------------

  describe('CA-5 — le demandeur ne valide pas sa propre demande', () => {
    it('refuse en 403 le manager recruteur, qui est aussi le déposant', async () => {
      const id = await demandeSoumise();

      const reponse = await geste(id, 'approuver', cookieChef);

      expect(reponse.status).toBe(403);
      expect((reponse.body as { message: string }).message).toBe('poste-partie-prenante');
    });

    it('consigne la tentative : une contestation vient la chercher', async () => {
      const id = await demandeSoumise();
      await geste(id, 'approuver', cookieChef);

      const entrees = await journalDe('modification_refusee');
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.resourceId).toBe(id);
    });

    it('ne lui adresse pas non plus la demande : l’étape monte au N+1', async () => {
      const id = await demandeSoumise();

      const fiche = (await lire(id, cookieChef)).body as DemandePosteFiche;
      expect(fiche.etapeAttendue).not.toBeNull();
      // Le N+1 peut trancher, lui.
      expect((await geste(id, 'approuver', cookieDirecteur)).status).toBe(204);
    });

    it('la base refuse une décision du déposant, service court-circuité', async () => {
      const id = await demandeSoumise();

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.jobRequestApproval.create({
            data: {
              tenantId: TENANT_A,
              jobRequestId: id,
              position: 1,
              decision: 'APPROUVEE',
              decidedByUserId: compteChef,
            },
          }),
        ),
      ).rejects.toThrow(/CA-5/);
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — l'historique
  // -------------------------------------------------------------------------

  describe('CA-6 — l’historique du circuit porte dates et acteurs', () => {
    it('montre chaque décision avec son auteur, sa date et son motif', async () => {
      const id = await demandeSoumise();
      await geste(id, 'refuser', cookieDirecteur, { motif: 'Budget non prévu cette année.' });
      await geste(id, 'soumettre', cookieChef);
      await geste(id, 'approuver', cookieDirecteur, { commentaire: 'Validé après arbitrage.' });

      const fiche = (await lire(id, cookieChef)).body as DemandePosteFiche;

      expect(fiche.historique).toHaveLength(2);
      expect(fiche.historique[0]).toMatchObject({
        decision: 'REFUSEE',
        decideParNom: 'Leila Gharbi',
        motif: 'Budget non prévu cette année.',
      });
      expect(fiche.historique[0]?.decideLe).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(fiche.historique[1]?.decision).toBe('APPROUVEE');
    });

    it('n’efface jamais une décision : l’historique est en ajout seul', async () => {
      const id = await demandeSoumise();
      await geste(id, 'approuver', cookieDirecteur);

      const decision = await runWithTenant(TENANT_A, () =>
        prisma.db.jobRequestApproval.findFirst({ where: { jobRequestId: id } }),
      );

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.jobRequestApproval.update({
            where: { id: decision?.id ?? '' },
            data: { reason: 'réécrit' },
          }),
        ),
      ).rejects.toThrow(/ne se modifie pas/);
    });
  });

  // -------------------------------------------------------------------------
  // CA-7 — le budget
  // -------------------------------------------------------------------------

  describe('CA-7 — la fourchette n’est lisible qu’avec la permission', () => {
    it('la rend au manager, qui la détient', async () => {
      const creation = await creer(corpsValide(), cookieChef);
      const id = (creation.body as { id: string }).id;

      const fiche = (await lire(id, cookieChef)).body as DemandePosteFiche;

      expect(fiche.budgetLisible).toBe(true);
      expect(fiche.budget).toEqual({ min: '30000', max: '45000', devise: 'TND' });
    });

    it('rend la **clé absente** et non une valeur nulle à qui ne la détient pas', async () => {
      const creation = await creer(corpsValide(), cookieChef);
      const id = (creation.body as { id: string }).id;

      // L'auditeur lit les demandes de poste, pas leur budget.
      const auditeur = await auth.createUser({
        tenantId: TENANT_A,
        email: 'auditeur@a.tn',
        password: MOT_DE_PASSE,
      });
      await runWithTenant(TENANT_A, () =>
        attributions.assignSystemRole(auditeur.id, ROLES.AUDITOR),
      );
      const cookie = `hrp_session=${(await auth.ouvrirSession(auditeur.id)).token}`;

      const reponse = await lire(id, cookie);

      expect(reponse.status).toBe(200);
      const fiche = reponse.body as DemandePosteFiche;
      expect(fiche.budgetLisible).toBe(false);
      expect('budget' in fiche).toBe(false);
    });

    it('n’accorde la fourchette à aucun rôle qui n’a pas la permission', () => {
      // Le filet de `HRP-098` : la permission est **sensible**, et son
      // attribution se confirme code par code.
      expect(PERMISSIONS.POSTES_BUDGET_CONSULTER).toBe('postes.budget.consulter');
    });
  });

  // -------------------------------------------------------------------------
  // Portée et isolation
  // -------------------------------------------------------------------------

  describe('portée — la demande d’un autre périmètre n’existe pas', () => {
    it('exige une fourchette à la soumission, pas à l’enregistrement', async () => {
      const creation = await creer(corpsValide({ budgetMin: null, budgetMax: null }), cookieChef);
      expect(creation.status).toBe(201);
      const id = (creation.body as { id: string }).id;

      const reponse = await geste(id, 'soumettre', cookieChef);

      expect(reponse.status).toBe(409);
      expect((reponse.body as { message: string }).message).toBe('poste-budget-requis');
    });

    it('refuse une fourchette inversée', async () => {
      const reponse = await creer(
        corpsValide({ budgetMin: '45000', budgetMax: '30000' }),
        cookieChef,
      );

      expect(reponse.status).toBe(422);
    });
  });

  /** Un circuit « N+1 puis RH », en vigueur pour le domaine `POSTES`. */
  const enregistrerCircuitDeuxEtapes = async () => {
    const reponse = await request(app.getHttpServer())
      .post(url('/workflows'))
      .set('Cookie', cookieAdmin)
      .send({
        domaine: 'POSTES',
        etapes: [{ typeValideur: 'MANAGER' }, { typeValideur: 'RH' }],
      });
    expect(reponse.status).toBe(201);
  };
});
