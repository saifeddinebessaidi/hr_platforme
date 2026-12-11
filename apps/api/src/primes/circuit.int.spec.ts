import { Test } from '@nestjs/testing';
import {
  REFUS_BUDGET_PRIME,
  REFUS_CIRCUIT_PRIME,
  REFUS_POLITIQUE_PRIME,
  REFUS_RECOMMANDATION_PRIME,
  REFUS_VERSEMENT_PRIME,
  ROLES,
  type DecisionLotPrime,
  type EtapeHistoriquePrime,
  type FilePrimes,
  type MesPrimes,
  type PolitiquePrime,
  type RecommandationPrime,
  type SimulationPrime,
} from '@hrp/shared';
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
import { CampagneService } from '../performance/campagne.service';
import { ModeleEvaluationService } from '../performance/modele.service';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Le parcours complet d'une prime, par l'API (`HRP-117` à `HRP-125`).
 *
 * Politique, simulation, recommandation, porte des RH, porte de la Finance,
 * budget et exception, versement déclaré, export et visibilité de
 * l'employé. Tout passe par le **contrôleur**, cookie compris : la
 * séparation des tâches et la portée sont des affaires de session, et les
 * éprouver sur le service aurait éprouvé le mauvais chemin (`HRP-080`).
 *
 *  • `TST-023` / `CA-PRI-01` — base 3 000, 10 %, ×1,2 → 360, une
 *    **recommandation** ;
 *  • `TST-024` / `CA-PRI-02` — le manager qui est aussi approbateur Finance
 *    ne franchit pas la porte de la Finance sur sa propre recommandation ;
 *  • `TST-025` — un lot qui dépasse l'enveloppe du département est refusé,
 *    jusqu'à ce qu'une exception justifiée soit accordée par la direction.
 */
describe('Circuit des primes — de la politique au versement', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let site = '';
  let depProduit = '';
  let campagneId = '';
  let budgetId = '';
  let politiqueId = '';

  let cookieAdmin = '';
  let cookieOwner = '';
  let cookieRh = '';
  let cookieFinance = '';
  let cookieManagerFinance = '';
  let cookieEmploye = '';

  let compteManagerFinance = '';
  let dossierManagerFinance = '';
  let dossierPetit = '';
  let dossierGrand = '';

  let primePetite = '';
  let primeGrande = '';

  const POPULATION = {
    departementIds: [],
    gradeIds: [],
    siteIds: [],
    ancienneteMinMois: 0,
    statuts: ['ACTIVE'],
  };

  const CONTENU = {
    population: POPULATION,
    base: 'SALAIRE_ELIGIBLE',
    montantFixe: null,
    tauxCible: 1_000,
    typePlafond: 'POURCENTAGE_BASE',
    plafond: 2_000,
    seuilJustification: 2_000,
    tranches: [
      { scoreMin: 0, scoreMax: 5_000, multiplicateur: 0 },
      { scoreMin: 5_000, scoreMax: 7_000, multiplicateur: 1_000 },
      { scoreMin: 7_000, scoreMax: 9_000, multiplicateur: 1_200 },
      { scoreMin: 9_000, scoreMax: 10_000, multiplicateur: 1_300 },
    ],
  };

  const aujourdhui = () => new Date().toISOString().slice(0, 10);

  const journal = async (action: string, ressource: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { tenantId: TENANT_A, action, resourceType: ressource },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  const statutDe = (id: string) =>
    runWithTenant(TENANT_A, async () => {
      const ligne = await prisma.db.bonusRecommendation.findUniqueOrThrow({
        where: { id },
        select: { status: true },
      });
      return ligne.status;
    });

  const dossier = async (
    matricule: string,
    options: { managerId?: string; userId?: string; salaire?: number } = {},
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
          departmentId: depProduit,
          status: 'ACTIVE',
          hireDate: new Date('2020-01-01T00:00:00.000Z'),
          ...(options.managerId ? { managerId: options.managerId } : {}),
          ...(options.userId ? { userId: options.userId } : {}),
        },
        select: { id: true },
      });
      if (options.salaire !== undefined) {
        await prisma.db.employeeSalary.create({
          data: {
            tenantId: TENANT_A,
            employeeId: cree.id,
            amount: options.salaire,
            currency: 'EUR',
            effectiveFrom: new Date('2020-01-01T00:00:00.000Z'),
          },
        });
      }
      return cree.id;
    });

  const decider = (
    porte: 'valider' | 'approuver',
    cookie: string,
    corps: object = { etape: porte === 'valider' ? 1 : 2, decision: 'ACCORDEE' },
  ) =>
    request(app.getHttpServer())
      .post(url(`/primes/circuit/lots/${campagneId}/${depProduit}/${porte}`))
      .set('Cookie', cookie)
      .send(corps);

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
      depProduit = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
          select: { id: true },
        })
      ).id;
    });

    const admin = await compte('admin@a.tn', ROLES.TENANT_ADMIN);
    const owner = await compte('owner@a.tn', ROLES.OWNER);
    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const finance = await compte('finance@a.tn', ROLES.FINANCE_APPROVER);
    // `CA-PRI-02` — un seul compte, deux casquettes : c'est la PME du ticket.
    compteManagerFinance = await compte('mf@a.tn', ROLES.MANAGER, ROLES.FINANCE_APPROVER);
    const employe = await compte('employe@a.tn', ROLES.EMPLOYEE);

    cookieAdmin = await cookie(admin);
    cookieOwner = await cookie(owner);
    cookieRh = await cookie(rh);
    cookieFinance = await cookie(finance);
    cookieManagerFinance = await cookie(compteManagerFinance);
    cookieEmploye = await cookie(employe);

    dossierManagerFinance = await dossier('M-001', {
      userId: compteManagerFinance,
      salaire: 60_000,
    });
    await dossier('RH-001', { userId: rh });
    await dossier('F-001', { userId: finance });
    // `TST-023` — base 3 000.
    dossierPetit = await dossier('E-001', {
      managerId: dossierManagerFinance,
      userId: employe,
      salaire: 3_000,
    });
    dossierGrand = await dossier('E-002', { managerId: dossierManagerFinance, salaire: 48_000 });

    const modeles = module.get(ModeleEvaluationService);
    const campagnes = module.get(CampagneService);
    const grille = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille 2027',
        echelle: { minimum: 1, maximum: 5, pas: 'DEMI_POINT' },
        criteres: [{ libelle: 'Qualité', ponderation: 10_000, ordre: 0, obligatoire: true }],
      }),
    );
    const modeleId = (await runWithTenant(TENANT_A, () => modeles.publier(grille.id))).id;
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom: 'Revue 2027',
        modeleId,
        periodeDebut: '2027-01-01',
        periodeFin: '2027-12-31',
        ouvertureLe: '2028-01-05',
        clotureLe: '2028-01-31',
        criteres: {} as never,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));
    campagneId = campagne.id;

    // 4/5, soit 80 % : la tranche 70–90 % multiplie par 1,2.
    await runWithTenant(TENANT_A, async () => {
      for (const employeeId of [dossierPetit, dossierGrand]) {
        const evaluation = await prisma.db.evaluation.findFirstOrThrow({
          where: { campaignId: campagneId, employeeId },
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
      }
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  describe('HRP-117 / HRP-118 — politique et simulation', () => {
    it('CA-2 — un barème troué est refusé en 422, et le refus nomme la règle', async () => {
      const reponse = await request(app.getHttpServer())
        .post(url('/primes/politiques'))
        .set('Cookie', cookieAdmin)
        .send({
          nom: 'Barème troué',
          ...CONTENU,
          tranches: [{ scoreMin: 2_500, scoreMax: 10_000, multiplicateur: 1_000 }],
        })
        .expect(422);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_POLITIQUE_PRIME.BAREME_TROU);
    });

    it('CA-2 — deux tranches qui se disputent une borne sont refusées', async () => {
      const reponse = await request(app.getHttpServer())
        .post(url('/primes/politiques'))
        .set('Cookie', cookieAdmin)
        .send({
          nom: 'Barème recouvert',
          ...CONTENU,
          tranches: [
            { scoreMin: 0, scoreMax: 6_000, multiplicateur: 1_000 },
            { scoreMin: 5_000, scoreMax: 10_000, multiplicateur: 1_200 },
          ],
        })
        .expect(422);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_POLITIQUE_PRIME.BAREME_RECOUVREMENT);
    });

    it('le responsable RH ne configure pas une politique — 403', async () => {
      await request(app.getHttpServer())
        .post(url('/primes/politiques'))
        .set('Cookie', cookieRh)
        .send({ nom: 'Primes RH', ...CONTENU })
        .expect(403);
    });

    it('crée, active et duplique une politique — la copie naît en brouillon', async () => {
      const creee = (
        await request(app.getHttpServer())
          .post(url('/primes/politiques'))
          .set('Cookie', cookieAdmin)
          .send({ nom: 'Primes 2027', ...CONTENU })
          .expect(201)
      ).body as PolitiquePrime;
      politiqueId = creee.id;

      const active = (
        await request(app.getHttpServer())
          .post(url(`/primes/politiques/${politiqueId}/statut`))
          .set('Cookie', cookieAdmin)
          .send({ statut: 'ACTIVE' })
          .expect(201)
      ).body as PolitiquePrime;
      expect(active.statut).toBe('ACTIVE');

      const copie = (
        await request(app.getHttpServer())
          .post(url(`/primes/politiques/${politiqueId}/dupliquer`))
          .set('Cookie', cookieAdmin)
          .send({ nom: 'Copie de travail' })
          .expect(201)
      ).body as PolitiquePrime;
      expect(copie.id).not.toBe(politiqueId);
      expect(copie.statut).toBe('BROUILLON');
    });

    it('HRP-118 — le seuil de ré-identification porte aussi sur le total', async () => {
      const simulation = (
        await request(app.getHttpServer())
          .post(url('/primes/politiques/simuler'))
          .set('Cookie', cookieAdmin)
          .send(CONTENU)
          .expect(200)
      ).body as SimulationPrime;

      expect(simulation.campagne.id).toBe(campagneId);
      // Deux dossiers calculés : bien moins que le seuil.
      expect(simulation.totalCentimes).toBeNull();
      expect(simulation.motifMasquage).not.toBeNull();
      // Compter des gens ne dit rien de leur rémunération.
      expect(simulation.eligibles).toBeGreaterThanOrEqual(2);
    });
  });

  describe('HRP-119 — budget du département', () => {
    it('alloue une enveloppe étroite, et la Finance seule la gère', async () => {
      await request(app.getHttpServer())
        .post(url('/primes/budgets'))
        .set('Cookie', cookieRh)
        .send({
          departementId: depProduit,
          exercice: 2027,
          montantCentimes: 500_000,
          consolidation: 'PROPRE',
          motif: 'Enveloppe votée en comité.',
        })
        .expect(403);

      const budget = (
        await request(app.getHttpServer())
          .post(url('/primes/budgets'))
          .set('Cookie', cookieFinance)
          .send({
            departementId: depProduit,
            exercice: 2027,
            montantCentimes: 500_000,
            consolidation: 'PROPRE',
            motif: 'Enveloppe votée en comité.',
          })
          .expect(201)
      ).body as { id: string };
      budgetId = budget.id;

      const doublon = await request(app.getHttpServer())
        .post(url('/primes/budgets'))
        .set('Cookie', cookieFinance)
        .send({
          departementId: depProduit,
          exercice: 2027,
          montantCentimes: 1,
          consolidation: 'PROPRE',
          motif: 'Une seconde enveloppe.',
        })
        .expect(409);
      expect(JSON.stringify(doublon.body)).toContain(REFUS_BUDGET_PRIME.BUDGET_EXISTANT);
    });
  });

  describe('HRP-120 — la recommandation', () => {
    it('TST-023, CA-PRI-01 — base 3 000, taux 10 %, ×1,2 : 360, et c’est une recommandation', async () => {
      const creee = (
        await request(app.getHttpServer())
          .post(url('/primes/recommandations'))
          .set('Cookie', cookieManagerFinance)
          .send({ campagneId, employeId: dossierPetit })
          .expect(201)
      ).body as RecommandationPrime;
      primePetite = creee.id;

      expect(creee.montantSuggereCentimes).toBe(36_000);
      expect(creee.politiqueId).toBe(politiqueId);
      expect(creee.statut).toBe('BROUILLON');
      expect(creee.detail).not.toBeNull();
      // Une recommandation, jamais un paiement (`CA-1`, `RG-PRI-01`).
      expect(JSON.stringify(creee)).not.toMatch(/paiement|payroll|payment/i);

      const journalCreation = await journal(
        AUDIT_ACTIONS.CREER,
        AUDIT_RESOURCES.RECOMMANDATION_PRIME,
      );
      expect(journalCreation.some((entree) => entree.resourceId === primePetite)).toBe(true);
    });

    it('une seconde recommandation pour le même dossier est refusée — 409', async () => {
      const reponse = await request(app.getHttpServer())
        .post(url('/primes/recommandations'))
        .set('Cookie', cookieManagerFinance)
        .send({ campagneId, employeId: dossierPetit })
        .expect(409);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_RECOMMANDATION_PRIME.DEJA_RECOMMANDEE);
    });

    it('un dossier hors équipe ne se lit pas — 404', async () => {
      await request(app.getHttpServer())
        .post(url('/primes/recommandations'))
        .set('Cookie', cookieManagerFinance)
        .send({ campagneId, employeId: dossierManagerFinance })
        .expect(404);
    });

    it('CA-5 — un écart à la suggestion exige une justification', async () => {
      primeGrande = (
        (
          await request(app.getHttpServer())
            .post(url('/primes/recommandations'))
            .set('Cookie', cookieManagerFinance)
            .send({ campagneId, employeId: dossierGrand })
            .expect(201)
        ).body as RecommandationPrime
      ).id;

      const refus = await request(app.getHttpServer())
        .patch(url(`/primes/recommandations/${primeGrande}`))
        .set('Cookie', cookieManagerFinance)
        .send({ montantCentimes: 900_000 })
        .expect(422);
      expect(JSON.stringify(refus.body)).toContain(
        REFUS_RECOMMANDATION_PRIME.JUSTIFICATION_REQUISE,
      );

      // 48 000 × 10 % × 1,2 = 5 760 : la suggestion, sans un mot.
      const retenue = (
        await request(app.getHttpServer())
          .patch(url(`/primes/recommandations/${primeGrande}`))
          .set('Cookie', cookieManagerFinance)
          .send({ montantCentimes: 576_000 })
          .expect(200)
      ).body as RecommandationPrime;
      expect(retenue.montantCentimes).toBe(576_000);
    });

    it('recommander fait entrer chaque prime dans le circuit', async () => {
      await request(app.getHttpServer())
        .patch(url(`/primes/recommandations/${primePetite}`))
        .set('Cookie', cookieManagerFinance)
        .send({ montantCentimes: 36_000 })
        .expect(200);

      for (const id of [primePetite, primeGrande]) {
        const recommandee = (
          await request(app.getHttpServer())
            .post(url(`/primes/recommandations/${id}/recommander`))
            .set('Cookie', cookieManagerFinance)
            .expect(201)
        ).body as RecommandationPrime;
        expect(recommandee.statut).toBe('RECOMMANDEE');
        expect(recommandee.modifiable).toBe(false);
      }
    });

    it('la politique utilisée ne se réécrit plus — 409, on en tire une version', async () => {
      const reponse = await request(app.getHttpServer())
        .put(url(`/primes/politiques/${politiqueId}`))
        .set('Cookie', cookieAdmin)
        .send({ nom: 'Primes 2027 corrigées', ...CONTENU })
        .expect(409);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_POLITIQUE_PRIME.POLITIQUE_UTILISEE);

      const version = (
        await request(app.getHttpServer())
          .post(url(`/primes/politiques/${politiqueId}/versions`))
          .set('Cookie', cookieAdmin)
          .send({ nom: 'Primes 2027', ...CONTENU })
          .expect(201)
      ).body as PolitiquePrime;
      expect(version.version).toBe(2);
    });
  });

  describe('HRP-122 à HRP-124 — les deux portes', () => {
    it('HRP-124 — la file de validation montre le lot ; celle d’approbation est fermée aux RH', async () => {
      const file = (
        await request(app.getHttpServer())
          .get(url('/primes/circuit/file/validation'))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as FilePrimes;
      const lot = file.lots.find((candidat) => candidat.departementId === depProduit);
      expect(lot?.etape).toBe(1);
      expect(lot?.lignes.map((ligne) => ligne.recommandationId).sort()).toEqual(
        [primePetite, primeGrande].sort(),
      );
      expect(lot?.totalCentimes).toBe(612_000);

      await request(app.getHttpServer())
        .get(url('/primes/circuit/file/approbation'))
        .set('Cookie', cookieRh)
        .expect(403);
    });

    it('la Finance appelée sur un lot qui attend les RH reçoit un 409 qui nomme la porte', async () => {
      const reponse = await decider('approuver', cookieFinance, {
        etape: 1,
        decision: 'ACCORDEE',
      }).expect(409);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_CIRCUIT_PRIME.MAUVAISE_PORTE);
    });

    it('un renvoi sans motif est refusé', async () => {
      await decider('valider', cookieRh, { etape: 1, decision: 'RENVOYEE' }).expect(422);
    });

    it('les RH valident le lot : il passe à la Finance', async () => {
      const decision = (await decider('valider', cookieRh).expect(200)).body as DecisionLotPrime;
      expect(decision).toMatchObject({ accordees: 2, autorisees: 0, renvoyees: 0 });
      expect(await statutDe(primePetite)).toBe('VALIDEE_RH');
    });

    it('TST-024, CA-PRI-02 — le manager-approbateur ne franchit pas la Finance sur sa propre recommandation', async () => {
      const reponse = await decider('approuver', cookieManagerFinance).expect(403);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_CIRCUIT_PRIME.CUMUL_ETAPES);

      // Rien n'a bougé, et la tentative est consignée prime par prime.
      expect(await statutDe(primePetite)).toBe('VALIDEE_RH');
      const refus = await journal(
        AUDIT_ACTIONS.SEPARATION_REFUSEE,
        AUDIT_RESOURCES.RECOMMANDATION_PRIME,
      );
      expect(refus.map((entree) => entree.resourceId).sort()).toEqual(
        [primePetite, primeGrande].sort(),
      );
      expect(refus.every((entree) => entree.actorUserId === compteManagerFinance)).toBe(true);
    });

    it('TST-025 — le lot dépasse l’enveloppe : l’approbation est refusée et rien ne bouge', async () => {
      const reponse = await decider('approuver', cookieFinance).expect(409);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_BUDGET_PRIME.BUDGET_DEPASSE);
      expect(await statutDe(primePetite)).toBe('VALIDEE_RH');
      expect(await statutDe(primeGrande)).toBe('VALIDEE_RH');
    });

    it('TST-025 — une exception justifiée, accordée par la direction, lève le plafond', async () => {
      const courte = await request(app.getHttpServer())
        .post(url(`/primes/budgets/${budgetId}/exceptions`))
        .set('Cookie', cookieFinance)
        .send({ montantCentimes: 200_000, justification: 'Trop court' })
        .expect(422);
      expect(courte.body).toBeDefined();

      const exception = (
        await request(app.getHttpServer())
          .post(url(`/primes/budgets/${budgetId}/exceptions`))
          .set('Cookie', cookieFinance)
          .send({
            montantCentimes: 200_000,
            justification: 'Deux livraisons majeures en avance sur le plan annuel.',
          })
          .expect(201)
      ).body as { id: string; statut: string };
      expect(exception.statut).toBe('DEMANDEE');

      // La Finance ne lève pas elle-même l'enveloppe qui la borne.
      await request(app.getHttpServer())
        .post(url(`/primes/budgets/exceptions/${exception.id}`))
        .set('Cookie', cookieFinance)
        .send({ statut: 'ACCORDEE' })
        .expect(403);

      // Une exception seulement demandée n'ouvre rien.
      await decider('approuver', cookieFinance).expect(409);

      await request(app.getHttpServer())
        .post(url(`/primes/budgets/exceptions/${exception.id}`))
        .set('Cookie', cookieOwner)
        .send({ statut: 'ACCORDEE' })
        .expect(201);

      const decision = (await decider('approuver', cookieFinance).expect(200))
        .body as DecisionLotPrime;
      expect(decision).toMatchObject({ accordees: 2, autorisees: 2 });
      expect(await statutDe(primePetite)).toBe('AUTORISEE');

      const derogations = await journal(AUDIT_ACTIONS.DEROGER, AUDIT_RESOURCES.EXCEPTION_BUDGET);
      expect(derogations).toHaveLength(1);
    });

    it('CA-7 — l’historique dit le circuit complet', async () => {
      const historique = (
        await request(app.getHttpServer())
          .get(url(`/primes/recommandations/${primePetite}/historique`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as EtapeHistoriquePrime[];
      expect(historique.map((etape) => etape.vers)).toEqual(
        expect.arrayContaining(['RECOMMANDEE', 'VALIDEE_RH', 'AUTORISEE']),
      );
    });

    it('un lot déjà traité n’existe plus — 404', async () => {
      await decider('approuver', cookieFinance).expect(404);
    });
  });

  describe('HRP-125 — versement déclaré, export et visibilité', () => {
    it('CA-3 — un versement à une date future est refusé', async () => {
      const reponse = await request(app.getHttpServer())
        .post(url(`/primes/recommandations/${primePetite}/versement`))
        .set('Cookie', cookieRh)
        .send({ dateVersement: '2099-01-01' })
        .expect(422);
      expect(JSON.stringify(reponse.body)).toContain(REFUS_VERSEMENT_PRIME.DATE_FUTURE);
    });

    it('CA-3, CA-8 — déclarer puis annuler un versement, sous deux verbes propres', async () => {
      const versee = (
        await request(app.getHttpServer())
          .post(url(`/primes/recommandations/${primePetite}/versement`))
          .set('Cookie', cookieRh)
          .send({ dateVersement: aujourdhui() })
          .expect(200)
      ).body as { statut: string; verseeLe: string | null };
      expect(versee.statut).toBe('VERSEE');
      expect(versee.verseeLe).toBe(aujourdhui());

      await request(app.getHttpServer())
        .post(url(`/primes/recommandations/${primePetite}/versement/annuler`))
        .set('Cookie', cookieRh)
        .send({ motif: 'court' })
        .expect(422);

      const annulee = (
        await request(app.getHttpServer())
          .post(url(`/primes/recommandations/${primePetite}/versement/annuler`))
          .set('Cookie', cookieRh)
          .send({ motif: 'Virement rejeté par la banque, à refaire.' })
          .expect(200)
      ).body as { statut: string; verseeLe: string | null };
      expect(annulee).toMatchObject({ statut: 'AUTORISEE', verseeLe: null });

      const annulerEncore = await request(app.getHttpServer())
        .post(url(`/primes/recommandations/${primePetite}/versement/annuler`))
        .set('Cookie', cookieRh)
        .send({ motif: 'Une seconde annulation, sans objet.' })
        .expect(409);
      expect(JSON.stringify(annulerEncore.body)).toContain(REFUS_VERSEMENT_PRIME.NON_VERSEE);

      expect(
        (await journal(AUDIT_ACTIONS.CONFIRMER_VERSEMENT, AUDIT_RESOURCES.RECOMMANDATION_PRIME))
          .length,
      ).toBeGreaterThanOrEqual(1);
      expect(
        (await journal(AUDIT_ACTIONS.ANNULER_VERSEMENT, AUDIT_RESOURCES.RECOMMANDATION_PRIME))
          .length,
      ).toBeGreaterThanOrEqual(1);
    });

    it('l’export ne sort que des primes décidées, et laisse une trace', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/primes/export?exercice=2027'))
        .set('Cookie', cookieRh)
        .expect(200);
      expect(reponse.headers['content-type']).toContain('text/csv');
      expect(reponse.text).toContain('E-001');
      expect(reponse.text).not.toMatch(/Payée/);

      const exports = await journal(AUDIT_ACTIONS.EXPORTER, AUDIT_RESOURCES.RECOMMANDATION_PRIME);
      expect(exports.some((entree) => entree.resourceId === 'export-2027')).toBe(true);

      await request(app.getHttpServer())
        .get(url('/primes/export'))
        .set('Cookie', cookieEmploye)
        .expect(403);
    });

    it('CA-4 — fermé par défaut, l’employé ne lit aucun montant ; ouvert, il lit le sien', async () => {
      const ferme = (
        await request(app.getHttpServer())
          .get(url('/moi/primes'))
          .set('Cookie', cookieEmploye)
          .expect(200)
      ).body as MesPrimes;
      expect(ferme).toEqual({ visible: false });

      await request(app.getHttpServer())
        .put(url('/primes/visibilite'))
        .set('Cookie', cookieRh)
        .send({ visibleParEmploye: true })
        .expect(403);
      await request(app.getHttpServer())
        .put(url('/primes/visibilite'))
        .set('Cookie', cookieAdmin)
        .send({ visibleParEmploye: true })
        .expect(200);

      const ouvert = (
        await request(app.getHttpServer())
          .get(url('/moi/primes'))
          .set('Cookie', cookieEmploye)
          .expect(200)
      ).body as MesPrimes;
      expect(ouvert.visible).toBe(true);
      if (!ouvert.visible) throw new Error('fermé');
      expect(ouvert.primes).toHaveLength(1);
      expect(ouvert.primes[0]).toMatchObject({
        recommandationId: primePetite,
        statut: 'AUTORISEE',
        montantCentimes: 36_000,
      });
    });

    it('l’onglet « Primes » d’un dossier : son propre historique ne se lit pas', async () => {
      const propre = await request(app.getHttpServer())
        .get(url(`/employes/${dossierManagerFinance}/primes`))
        .set('Cookie', cookieManagerFinance)
        .expect((reponse) => expect([403, 404]).toContain(reponse.status));
      if (propre.status === 403) {
        expect(JSON.stringify(propre.body)).toContain(REFUS_VERSEMENT_PRIME.PROPRE_HISTORIQUE);
      }

      const historique = (
        await request(app.getHttpServer())
          .get(url(`/employes/${dossierPetit}/primes`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as { primes: { recommandationId: string }[] };
      expect(historique.primes.map((prime) => prime.recommandationId)).toEqual([primePetite]);
    });
  });
});
