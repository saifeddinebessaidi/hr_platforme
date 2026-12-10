import { Test } from '@nestjs/testing';
import {
  PERMISSIONS,
  REFUS_PLANIFICATION_PRIME,
  REFUS_RECOMMANDATION_PRIME,
  ROLES,
  SCOPES,
  type LignePlanificationPrime,
  type PlanificationPrime,
  type SoumissionPlanificationPrime,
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
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { CampagneService } from '../performance/campagne.service';
import { ModeleEvaluationService } from '../performance/modele.service';
import { PrismaService } from '../prisma/prisma.service';
import { BudgetsPrimeService } from './budgets.service';
import { PolitiquesPrimeService } from './politiques.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Planification des primes d'une équipe — `REW-PLN-001` (HRP-121).
 *
 * « Intégration / API : accès à une autre équipe → 404 ; soumission hors
 * enveloppe acceptée et signalée. » Tout passe par le **contrôleur**, cookie
 * compris : `CA-5` est une affaire de portée, et l'éprouver sur le service
 * aurait éprouvé le mauvais chemin (`HRP-080`, `HRP-092`).
 */
describe('Planification des primes — REW-PLN-001', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let site = '';
  let depProduit = '';
  let depCommerce = '';
  let cookieManager = '';
  let cookieManagerBis = '';
  let cookieRh = '';
  let cookieDepartement = '';
  let dossierManager = '';
  let dossierNote = '';
  let dossierSansScore = '';
  let dossierAutreEquipe = '';
  let dossierResponsable = '';
  let campagneId = '';

  const JUSTIFICATION = 'Livraison du projet de migration en avance de deux mois.';

  const dossier = async (
    matricule: string,
    options: { managerId?: string; userId?: string; departementId?: string; salaire?: number } = {},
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
          departmentId: options.departementId ?? depProduit,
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

  const lire = async (cookie = cookieManager): Promise<PlanificationPrime> =>
    (
      await request(app.getHttpServer())
        .get(url(`/primes/campagnes/${campagneId}/equipe`))
        .set('Cookie', cookie)
        .expect(200)
    ).body as PlanificationPrime;

  const saisir = (employeId: string, corps: object, cookie = cookieManager) =>
    request(app.getHttpServer())
      .put(url(`/primes/campagnes/${campagneId}/equipe/${employeId}`))
      .set('Cookie', cookie)
      .send(corps);

  const ligneDe = (plan: PlanificationPrime, employeId: string): LignePlanificationPrime => {
    const ligne = plan.lignes.find((candidate) => candidate.employeId === employeId);
    if (!ligne) throw new Error(`ligne absente : ${employeId}`);
    return ligne;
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

    const compte = async (email: string, role: string) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      await runWithTenant(TENANT_A, () => attributions.assignSystemRole(id, role));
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
    });

    const manager = await compte('manager@a.tn', ROLES.MANAGER);
    const managerBis = await compte('manager-bis@a.tn', ROLES.MANAGER);
    const rh = await compte('rh@a.tn', ROLES.HR_MANAGER);

    // `CA-9` — « par erreur de données » : un rôle personnalisé porté sur
    // **le département**, où son titulaire figure lui-même (`HRP-098`).
    const responsable = (
      await auth.createUser({ tenantId: TENANT_A, email: 'resp@a.tn', password: MOT_DE_PASSE })
    ).id;
    await runWithTenant(TENANT_A, async () => {
      const role = await prisma.db.role.create({
        data: {
          tenantId: TENANT_A,
          code: 'RESPONSABLE_PRIMES',
          label: 'Responsable primes',
          allowedScopes: [SCOPES.DEPARTEMENT],
          defaultScope: SCOPES.DEPARTEMENT,
        },
        select: { id: true },
      });
      await prisma.db.$transaction((tx) =>
        roles.remplacerPermissions(
          tx,
          TENANT_A,
          role.id,
          [SCOPES.DEPARTEMENT],
          [PERMISSIONS.PRIMES_RECOMMANDATION_CREER],
        ),
      );
      await attributions.assign({
        userId: responsable,
        roleId: role.id,
        scope: SCOPES.DEPARTEMENT,
        scopeRef: depProduit,
      });
    });

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieManager = await cookie(manager);
    cookieManagerBis = await cookie(managerBis);
    cookieRh = await cookie(rh);
    cookieDepartement = await cookie(responsable);

    dossierManager = await dossier('M-001', { userId: manager, salaire: 60_000 });
    const dossierManagerBis = await dossier('M-002', {
      userId: managerBis,
      departementId: depCommerce,
    });
    await dossier('RH-001', { userId: rh });
    dossierResponsable = await dossier('R-001', { userId: responsable });
    dossierNote = await dossier('E-001', { managerId: dossierManager, salaire: 48_000 });
    dossierSansScore = await dossier('E-002', { managerId: dossierManager, salaire: 36_000 });
    dossierAutreEquipe = await dossier('E-003', {
      managerId: dossierManagerBis,
      departementId: depCommerce,
      salaire: 40_000,
    });

    // Une grille, une campagne lancée, et **une seule** évaluation
    // finalisée : `E-002` reste sans score (`CA-6`).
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

    await runWithTenant(TENANT_A, async () => {
      const evaluation = await prisma.db.evaluation.findFirstOrThrow({
        where: { campaignId: campagneId, employeeId: dossierNote },
        select: { id: true },
      });
      // 4/5, soit 80 % : la tranche 70–90 % multiplie par 1,2.
      // Le score se fige à la soumission, puis la finalisation le scelle :
      // l'ordre est celui de `HRP-086`, que deux `CHECK` tiennent en base.
      await prisma.db.evaluation.update({
        where: { id: evaluation.id },
        data: { status: 'SUBMITTED', scoreHundredths: 400, submittedAt: new Date() },
      });
      await prisma.db.evaluation.update({
        where: { id: evaluation.id },
        data: { status: 'FINALIZED', finalizedAt: new Date() },
      });
    });

    // Une politique qui couvre tout le monde : 10 % de la base, 20 % de
    // tolérance (`CA-2`, défaut de la spécification).
    const politiques = module.get(PolitiquesPrimeService);
    const politique = await runWithTenant(TENANT_A, () =>
      politiques.creer(
        {
          nom: 'Primes 2027',
          population: {
            departementIds: [],
            gradeIds: [],
            siteIds: [],
            ancienneteMinMois: 0,
            statuts: ['ACTIVE'],
          },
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
        },
        rh,
      ),
    );
    await runWithTenant(TENANT_A, () => politiques.changerStatut(politique.id, 'ACTIVE', rh));

    // Une enveloppe **étroite** : 8 000 € pour le département Produit.
    await runWithTenant(TENANT_A, () =>
      module.get(BudgetsPrimeService).allouer(
        {
          departementId: depProduit,
          exercice: 2027,
          montantCentimes: 800_000,
          consolidation: 'PROPRE',
          motif: 'Enveloppe votée en comité de direction.',
        },
        rh,
      ),
    );
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  it('CA-1 — chaque collaborateur avec son score, sa base et la suggestion', async () => {
    const plan = await lire();

    expect(plan.exercice).toBe(2027);
    expect(plan.lignes.map((ligne) => ligne.employeId).sort()).toEqual(
      [dossierNote, dossierSansScore].sort(),
    );
    expect(ligneDe(plan, dossierNote)).toMatchObject({
      scorePourCent: 8_000,
      baseCentimes: 4_800_000,
      // 48 000 × 10 % × 1,2.
      montantSuggereCentimes: 576_000,
      suggestionFigee: false,
      recommandationId: null,
      seuilJustification: 2_000,
      modifiable: true,
    });
    expect(plan.enveloppe).toMatchObject({
      departementId: depProduit,
      plafondCentimes: 800_000,
      disponibleCentimes: 800_000,
    });

    // Ouvrir l'écran n'écrit rien.
    const pieces = await runWithTenant(TENANT_A, () =>
      prisma.db.bonusRecommendation.count({ where: { campaignId: campagneId } }),
    );
    expect(pieces).toBe(0);
  });

  it('CA-6 — un collaborateur sans évaluation finalisée est signalé, et sa saisie se justifie', async () => {
    const plan = await lire();
    expect(ligneDe(plan, dossierSansScore)).toMatchObject({
      motifSansSuggestion: 'SANS_SCORE',
      montantSuggereCentimes: null,
    });

    const refus = await saisir(dossierSansScore, { montantCentimes: 100_000 }).expect(422);
    expect(refus.body.details[0].rule).toBe(REFUS_RECOMMANDATION_PRIME.JUSTIFICATION_REQUISE);

    // Le refus ne laisse aucune pièce vide derrière lui.
    const pieces = await runWithTenant(TENANT_A, () =>
      prisma.db.bonusRecommendation.count({ where: { employeeId: dossierSansScore } }),
    );
    expect(pieces).toBe(0);

    const ligne = (
      await saisir(dossierSansScore, {
        montantCentimes: 300_000,
        justification: JUSTIFICATION,
      }).expect(200)
    ).body as LignePlanificationPrime;
    expect(ligne).toMatchObject({ statut: 'BROUILLON', montantCentimes: 300_000 });
  });

  it('CA-2 — en deçà du seuil aucun mot n’est exigé, au-delà il l’est', async () => {
    // 5 760 € suggérés : 6 000 € est un écart de 4,2 %.
    const dansLeSeuil = (await saisir(dossierNote, { montantCentimes: 600_000 }).expect(200))
      .body as LignePlanificationPrime;
    expect(dansLeSeuil).toMatchObject({ suggestionFigee: true, montantSuggereCentimes: 576_000 });

    // 7 000 € : 21,5 % d'écart.
    const refus = await saisir(dossierNote, { montantCentimes: 700_000 }).expect(422);
    expect(refus.body.details[0].rule).toBe(REFUS_RECOMMANDATION_PRIME.JUSTIFICATION_REQUISE);

    await saisir(dossierNote, { montantCentimes: 700_000, justification: JUSTIFICATION }).expect(
      200,
    );
  });

  it('CA-7 — le brouillon est au serveur : la relecture rend la saisie', async () => {
    const plan = await lire();
    expect(ligneDe(plan, dossierNote)).toMatchObject({
      montantCentimes: 700_000,
      justification: JUSTIFICATION,
    });
    // `CA-3` — 7 000 + 3 000 face à 8 000 disponibles.
    expect(plan.totaux).toMatchObject({
      totalRecommandeCentimes: 1_000_000,
      resteCentimes: -200_000,
      horsEnveloppe: true,
    });
  });

  it('un enregistrement sans changement ne laisse aucune trace', async () => {
    const avant = await runWithoutTenant('journal (test)', () =>
      prisma.db.journalAudit.count({
        where: { resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME },
      }),
    );
    await saisir(dossierNote, { montantCentimes: 700_000, justification: JUSTIFICATION }).expect(
      200,
    );
    const apres = await runWithoutTenant('journal (test)', () =>
      prisma.db.journalAudit.count({
        where: { resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME },
      }),
    );
    expect(apres).toBe(avant);
  });

  it('CA-5 — l’équipe d’un autre manager répond 404', async () => {
    await saisir(dossierAutreEquipe, { montantCentimes: 100_000 }).expect(404);

    const plan = await lire(cookieManagerBis);
    expect(plan.lignes.map((ligne) => ligne.employeId)).toEqual([dossierAutreEquipe]);

    const piece = ligneDe(await lire(), dossierNote).recommandationId as string;
    await request(app.getHttpServer())
      .get(url(`/primes/recommandations/${piece}`))
      .set('Cookie', cookieManagerBis)
      .expect(404);
  });

  it('l’écran désigne les managers : les RH ne le lisent pas', async () => {
    await request(app.getHttpServer())
      .get(url(`/primes/campagnes/${campagneId}/equipe`))
      .set('Cookie', cookieRh)
      .expect(403);
  });

  it('CA-9 — le titulaire n’est jamais dans sa propre liste, et le viser est un 403', async () => {
    const plan = await lire(cookieDepartement);
    const ids = plan.lignes.map((ligne) => ligne.employeId);
    expect(ids).not.toContain(dossierResponsable);
    expect(ids).toContain(dossierManager);

    const refus = await saisir(dossierResponsable, { montantCentimes: 100 }, cookieDepartement);
    expect(refus.status).toBe(403);
    expect(refus.body.details[0].rule).toBe(REFUS_RECOMMANDATION_PRIME.PROPRE_DOSSIER);
  });

  it('CA-4 — hors enveloppe, la soumission est acceptée et signalée', async () => {
    const reponse = (
      await request(app.getHttpServer())
        .post(url(`/primes/campagnes/${campagneId}/soumettre`))
        .set('Cookie', cookieManager)
        .expect(201)
    ).body as SoumissionPlanificationPrime;

    expect(reponse).toMatchObject({ recommandationsSoumises: 2, horsEnveloppe: true });
    expect(reponse.planification.lignes.every((ligne) => ligne.statut === 'RECOMMANDEE')).toBe(
      true,
    );

    const traces = await runWithoutTenant('journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: {
          resourceType: AUDIT_RESOURCES.PLANIFICATION_PRIME,
          resourceId: campagneId,
          action: AUDIT_ACTIONS.SOUMETTRE,
        },
        select: { after: true },
      }),
    );
    expect(traces).toHaveLength(1);
    expect(traces[0]?.after).toMatchObject({ horsEnveloppe: true, recommandations: 2 });

    const parPiece = await runWithoutTenant('journal (test)', () =>
      prisma.db.journalAudit.count({
        where: {
          resourceType: AUDIT_RESOURCES.RECOMMANDATION_PRIME,
          action: AUDIT_ACTIONS.RECOMMANDER,
        },
      }),
    );
    expect(parPiece).toBe(2);
  });

  it('CA-8 — rouverte, la planification est en lecture seule', async () => {
    const plan = await lire();
    expect(plan).toMatchObject({ soumise: true, modifiable: false });
    expect(plan.lignes.every((ligne) => !ligne.modifiable)).toBe(true);

    const refus = await saisir(dossierNote, { montantCentimes: 1_000 }).expect(409);
    expect(refus.body.details[0].rule).toBe(REFUS_PLANIFICATION_PRIME.SOUMISE);

    await request(app.getHttpServer())
      .post(url(`/primes/campagnes/${campagneId}/soumettre`))
      .set('Cookie', cookieManager)
      .expect(409);
  });
});
