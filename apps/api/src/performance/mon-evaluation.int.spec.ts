import { Test } from '@nestjs/testing';
import {
  ROLES,
  type FicheEvaluation,
  type MesEvaluations,
  type MonEvaluation,
  type MonEvaluationOuverte,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS } from '../common/audit/audit-entry';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { CampagneService } from './campagne.service';
import { ModeleEvaluationService } from './modele.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Mon évaluation — `PERF-ME-001` (HRP-090, `RG-EVA-08`, `TST-019`).
 *
 * Tout passe par le **contrôleur**, cookie compris : `CA-1` dit « y compris
 * par appel direct à l'API », et l'éprouver sur le service aurait éprouvé le
 * mauvais chemin (`HRP-080`, `HRP-086`, même arbitrage).
 */
describe('Mon évaluation — PERF-ME-001', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieManager = '';
  let cookieRh = '';
  let cookieEvalue = '';
  let cookieAutre = '';
  let compteManager = '';
  let compteRh = '';
  let modeleId = '';
  let site = '';
  let departement = '';
  let dossierManager = '';
  let dossierEvalue = '';
  let dossierAutre = '';

  const dossier = async (
    matricule: string,
    options: { managerId?: string; userId?: string } = {},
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
              departmentId: departement,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(options.managerId ? { managerId: options.managerId } : {}),
              ...(options.userId ? { userId: options.userId } : {}),
            },
            select: { id: true },
          })
        ).id,
    );

  /** Lance une campagne et rend les évaluations créées, par dossier évalué. */
  const lancer = async (
    nom: string,
    periode: { debut: string; fin: string },
    visibleParEmploye = true,
  ): Promise<Map<string, string>> => {
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom,
        modeleId,
        periodeDebut: periode.debut,
        periodeFin: periode.fin,
        ouvertureLe: '2028-01-05',
        clotureLe: '2028-01-31',
        criteres: {} as never,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));
    if (!visibleParEmploye) {
      await runWithTenant(TENANT_A, () =>
        prisma.db.evaluationCampaign.update({
          where: { id: campagne.id },
          data: { resultsVisibleToEmployee: false },
        }),
      );
    }

    const lignes = await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.findMany({
        where: { campaignId: campagne.id },
        select: { id: true, employeeId: true },
      }),
    );
    return new Map(lignes.map((ligne) => [ligne.employeeId, ligne.id]));
  };

  const fiche = async (evaluationId: string): Promise<FicheEvaluation> =>
    (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${evaluationId}`))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as FicheEvaluation;

  /** Note la grille, commente, puis soumet. */
  const soumettre = async (evaluationId: string, note: number): Promise<void> => {
    const courante = await fiche(evaluationId);
    await request(app.getHttpServer())
      .patch(url(`/performance/evaluations/${evaluationId}`))
      .set('Cookie', cookieManager)
      .send({
        version: courante.version,
        pointsForts: 'Rigueur remarquable sur les livrables du second semestre.',
        reponses: courante.criteres.map((critere) => ({
          critereId: critere.id,
          note,
          commentaire: 'Le travail rendu est constant et documenté.',
        })),
      })
      .expect(200);

    const notee = await fiche(evaluationId);
    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/soumettre`))
      .set('Cookie', cookieManager)
      .send({ version: notee.version })
      .expect(201);
  };

  const finaliser = (evaluationId: string) =>
    request(app.getHttpServer())
      .post(url(`/performance/evaluations/${evaluationId}/finaliser`))
      .set('Cookie', cookieRh)
      .expect(201);

  const mesEvaluations = async (cookie = cookieEvalue): Promise<MesEvaluations> =>
    (
      await request(app.getHttpServer())
        .get(url('/moi/evaluations'))
        .set('Cookie', cookie)
        .expect(200)
    ).body as MesEvaluations;

  const prendreConnaissance = (evaluationId: string, cookie = cookieEvalue) =>
    request(app.getHttpServer())
      .post(url(`/moi/evaluations/${evaluationId}/prise-de-connaissance`))
      .set('Cookie', cookie)
      .send({});

  const commenter = (evaluationId: string, contenu: string, cookie = cookieEvalue) =>
    request(app.getHttpServer())
      .post(url(`/moi/evaluations/${evaluationId}/commentaire`))
      .set('Cookie', cookie)
      .send({ contenu });

  const entrees = (evaluationId: string, action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceId: evaluationId, action },
        orderBy: { occurredAt: 'asc' },
        select: { action: true, before: true, after: true },
      }),
    );

  const notifications = (type: string) =>
    runWithoutTenant('lecture des notifications (test)', () =>
      prisma.db.notification.findMany({
        where: { type },
        select: { recipientUserId: true },
      }),
    );

  /** Prépare une évaluation finalisée et visible, et rend son identifiant. */
  const finalisee = async (
    nom = 'Entretiens 2027',
    periode = { debut: '2027-01-01', fin: '2027-12-31' },
    visible = true,
  ): Promise<string> => {
    const lignes = await lancer(nom, periode, visible);
    const id = lignes.get(dossierEvalue) as string;
    await soumettre(id, 8);
    await finaliser(id);
    return id;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    campagnes = module.get(CampagneService);
    modeles = module.get(ModeleEvaluationService);
    const attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const compte = async (email: string, role: string) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      await runWithTenant(TENANT_A, () => attributions.assignSystemRole(id, role));
      return id;
    };

    compteManager = await compte('manager@a.tn', ROLES.MANAGER);
    compteRh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const evalue = await compte('evalue@a.tn', ROLES.EMPLOYEE);
    const autre = await compte('autre@a.tn', ROLES.EMPLOYEE);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieManager = await cookie(compteManager);
    cookieRh = await cookie(compteRh);
    cookieEvalue = await cookie(evalue);
    cookieAutre = await cookie(autre);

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
    });

    dossierManager = await dossier('M-001', { userId: compteManager });
    await dossier('RH-001', { userId: compteRh });
    dossierEvalue = await dossier('E-001', { managerId: dossierManager, userId: evalue });
    dossierAutre = await dossier('E-002', { managerId: dossierManager, userId: autre });

    const grille = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille 2027',
        echelle: { minimum: 1, maximum: 5, pas: 'DEMI_POINT' },
        criteres: [{ libelle: 'Qualité', ponderation: 10_000, ordre: 0, obligatoire: true }],
      }),
    );
    modeleId = (await runWithTenant(TENANT_A, () => modeles.publier(grille.id))).id;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.notification.deleteMany({});
      // L'ajout seul des deux tables passe par la porte déclarée
      // (`hrp.evaluation_purge`) : c'est elle que `HRP-090` réutilise plutôt
      // que d'en ouvrir une quatrième.
      await prisma.db.$executeRawUnsafe(`SET LOCAL hrp.evaluation_purge = 'on'`);
      await prisma.db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL hrp.evaluation_purge = 'on'`);
        await tx.evaluationAcknowledgement.deleteMany({});
        await tx.evaluationEmployeeComment.deleteMany({});
        await tx.evaluationAnswer.deleteMany({});
        await tx.evaluation.deleteMany({});
        await tx.evaluationCampaign.deleteMany({});
      });
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 — avant finalisation, rien
  // -------------------------------------------------------------------------

  it('TST-019 : avant finalisation, l’évaluation n’expose aucun contenu', async () => {
    const lignes = await lancer('Entretiens 2027', { debut: '2027-01-01', fin: '2027-12-31' });
    const id = lignes.get(dossierEvalue) as string;
    await soumettre(id, 8);

    const { evaluations } = await mesEvaluations();
    expect(evaluations).toHaveLength(1);

    const ligne = evaluations[0] as MonEvaluation;
    expect(ligne.disponible).toBe(false);
    if (ligne.disponible) throw new Error('inattendu');
    expect(ligne.motif).toBe('NON_FINALISEE');
    // La **forme** ferme la porte : il n'y a aucun champ où une note,
    // un commentaire ou un score aurait pu entrer.
    expect(Object.keys(ligne).sort()).toEqual(['campagne', 'disponible', 'id', 'motif']);
  });

  it('CA-1 : l’appel direct à la prise de connaissance est refusé, sans 404', async () => {
    const lignes = await lancer('Entretiens 2027', { debut: '2027-01-01', fin: '2027-12-31' });
    const id = lignes.get(dossierEvalue) as string;
    await soumettre(id, 8);

    const refus = await prendreConnaissance(id).expect(403);
    expect(refus.body).toMatchObject({ details: [{ rule: 'evaluation-non-consultable' }] });

    await commenter(id, 'Je ne suis pas d’accord.').expect(403);
  });

  it('l’évaluation d’un collègue n’est pas lue : 404, jamais 403', async () => {
    const lignes = await lancer('Entretiens 2027', { debut: '2027-01-01', fin: '2027-12-31' });
    const id = lignes.get(dossierAutre) as string;
    await soumettre(id, 8);
    await finaliser(id);

    // La campagne a lancé une évaluation pour chacun : ce qui se vérifie
    // ici est qu'aucune liste ne porte **celle de l'autre**.
    await prendreConnaissance(id, cookieEvalue).expect(404);
    const miennes = (await mesEvaluations(cookieEvalue)).evaluations;
    expect(miennes.map((ligne) => ligne.id)).not.toContain(id);
    expect((await mesEvaluations(cookieAutre)).evaluations.map((ligne) => ligne.id)).toEqual([id]);
  });

  // -------------------------------------------------------------------------
  // CA-2, CA-3 — ce que l'évalué voit
  // -------------------------------------------------------------------------

  it('CA-2 : finalisée et publiante — notes, commentaires, score et évaluateur', async () => {
    await finalisee();

    const ligne = (await mesEvaluations()).evaluations[0] as MonEvaluationOuverte;
    expect(ligne.disponible).toBe(true);
    expect(ligne.evaluateur?.id).toBe(dossierManager);
    expect(ligne.score.scoreCentiemes).toBe(400);
    expect(ligne.criteres[0]?.note).toBe(8);
    expect(ligne.criteres[0]?.commentaire).toBe('Le travail rendu est constant et documenté.');
    expect(ligne.pointsForts).toContain('Rigueur');
    expect(ligne.finaliseeLe).not.toBeNull();
    expect(ligne.priseDeConnaissance).toBeNull();
  });

  it('CA-3 : campagne non publiante — un motif, et aucune donnée', async () => {
    await finalisee('Essai 2027', { debut: '2027-01-01', fin: '2027-06-30' }, false);

    const ligne = (await mesEvaluations()).evaluations[0] as MonEvaluation;
    expect(ligne.disponible).toBe(false);
    if (ligne.disponible) throw new Error('inattendu');
    expect(ligne.motif).toBe('POLITIQUE');
    expect(Object.keys(ligne).sort()).toEqual(['campagne', 'disponible', 'id', 'motif']);
  });

  it('CA-3 : la politique ferme aussi les gestes', async () => {
    const id = await finalisee('Essai 2027', { debut: '2027-01-01', fin: '2027-06-30' }, false);
    const refus = await prendreConnaissance(id).expect(403);
    expect(refus.body).toMatchObject({ details: [{ rule: 'evaluation-non-consultable' }] });
  });

  // -------------------------------------------------------------------------
  // CA-5 — la prise de connaissance
  // -------------------------------------------------------------------------

  it('CA-5 : datée, notifiée au manager et aux RH, puis indisponible', async () => {
    const id = await finalisee();

    const rendue = (await prendreConnaissance(id).expect(201)).body as MonEvaluationOuverte;
    expect(rendue.priseDeConnaissance?.prisLe).toEqual(expect.any(String));

    const versManager = await notifications('performance.prise_de_connaissance');
    expect(versManager.map((ligne) => ligne.recipientUserId)).toEqual([compteManager]);
    const versRh = await notifications('performance.prise_de_connaissance.rh');
    expect(versRh.map((ligne) => ligne.recipientUserId)).toEqual([compteRh]);

    // `CA-5` — « l'action n'est plus disponible ».
    const refus = await prendreConnaissance(id).expect(409);
    expect(refus.body).toMatchObject({
      details: [{ rule: 'evaluation-prise-de-connaissance-faite' }],
    });
  });

  it('CA-5 : la trace porte le cycle reconnu, et `before` est nul', async () => {
    const id = await finalisee();
    await prendreConnaissance(id).expect(201);

    const lignes = await entrees(id, AUDIT_ACTIONS.PRISE_DE_CONNAISSANCE);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]?.before).toBeNull();
    expect((lignes[0]?.after as { cycle: string }).cycle).toEqual(expect.any(String));
  });

  // -------------------------------------------------------------------------
  // CA-6 — le commentaire
  // -------------------------------------------------------------------------

  it('CA-6 : conservé, horodaté, et visible du manager comme des RH', async () => {
    const id = await finalisee();
    const DESACCORD = 'Je conteste la note du critère « Qualité » : le projet a été livré à temps.';

    const rendue = (await commenter(id, DESACCORD).expect(201)).body as MonEvaluationOuverte;
    expect(rendue.commentaires).toHaveLength(1);
    expect(rendue.commentaires[0]?.contenu).toBe(DESACCORD);
    expect(rendue.commentaires[0]?.ajouteLe).toEqual(expect.any(String));

    const vueManager = (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${id}`))
        .set('Cookie', cookieManager)
        .expect(200)
    ).body as FicheEvaluation;
    expect(vueManager.commentairesEvalue[0]?.contenu).toBe(DESACCORD);

    const vueRh = (
      await request(app.getHttpServer())
        .get(url(`/performance/evaluations/${id}/detail`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as { commentairesEvalue: { contenu: string }[] };
    expect(vueRh.commentairesEvalue[0]?.contenu).toBe(DESACCORD);
  });

  it('CA-6 : un commentaire vide est refusé, et le texte entre au journal', async () => {
    const id = await finalisee();
    await commenter(id, '   ').expect(422);

    await commenter(id, 'Rien à ajouter, merci.').expect(201);
    const lignes = await entrees(id, AUDIT_ACTIONS.COMMENTER_EVALUATION);
    expect(lignes).toHaveLength(1);
    expect((lignes[0]?.after as { contenu: string }).contenu).toBe('Rien à ajouter, merci.');
  });

  it('CA-6 : commenter ne rouvre rien — l’évaluation reste finalisée', async () => {
    const id = await finalisee();
    await commenter(id, 'Je prends note.').expect(201);

    const statut = await runWithTenant(TENANT_A, () =>
      prisma.db.evaluation.findFirstOrThrow({ where: { id }, select: { status: true } }),
    );
    expect(statut.status).toBe('FINALIZED');
  });

  // -------------------------------------------------------------------------
  // CA-7 — une réouverture rend la prise de connaissance à refaire
  // -------------------------------------------------------------------------

  it('CA-7 : refinalisée, l’évaluation redemande une prise de connaissance', async () => {
    const id = await finalisee();
    await prendreConnaissance(id).expect(201);

    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${id}/rouvrir`))
      .set('Cookie', cookieRh)
      .send({ motif: 'Le score doit être corrigé après vérification des livrables.' })
      .expect(201);
    await finaliser(id);

    const ligne = (await mesEvaluations()).evaluations[0] as MonEvaluationOuverte;
    expect(ligne.disponible).toBe(true);
    // Le cycle a changé : la prise de connaissance précédente reste au
    // registre, elle n'est plus celle du cycle courant.
    expect(ligne.priseDeConnaissance).toBeNull();

    await prendreConnaissance(id).expect(201);
    const lignes = await entrees(id, AUDIT_ACTIONS.PRISE_DE_CONNAISSANCE);
    expect(lignes).toHaveLength(2);
  });

  it('CA-7 : un commentaire d’un cycle précédent n’est pas effacé', async () => {
    const id = await finalisee();
    await commenter(id, 'Désaccord sur la première version.').expect(201);
    const premier = (await mesEvaluations()).evaluations[0] as MonEvaluationOuverte;
    const cycleUn = premier.commentaires[0]?.cycle;

    await request(app.getHttpServer())
      .post(url(`/performance/evaluations/${id}/rouvrir`))
      .set('Cookie', cookieRh)
      .send({ motif: 'Le score doit être corrigé après vérification des livrables.' })
      .expect(201);
    await finaliser(id);

    const ligne = (await mesEvaluations()).evaluations[0] as MonEvaluationOuverte;
    expect(ligne.commentaires).toHaveLength(1);
    expect(ligne.commentaires[0]?.cycle).toBe(cycleUn);
    expect(ligne.commentaires[0]?.cycle).not.toBe(ligne.finaliseeLe);
  });

  // -------------------------------------------------------------------------
  // CA-8 — l'historique
  // -------------------------------------------------------------------------

  it('CA-8 : les périodes précédentes figurent, la plus récente en tête', async () => {
    await finalisee('Entretiens 2026', { debut: '2026-01-01', fin: '2026-12-31' });
    await finalisee('Entretiens 2027', { debut: '2027-01-01', fin: '2027-12-31' });

    const { evaluations } = await mesEvaluations();
    expect(evaluations.map((ligne) => ligne.campagne.nom)).toEqual([
      'Entretiens 2027',
      'Entretiens 2026',
    ]);
  });

  // -------------------------------------------------------------------------
  // Ajout seul
  // -------------------------------------------------------------------------

  it('un accusé de lecture ne se réécrit pas, et ne s’efface pas sans la porte', async () => {
    const id = await finalisee();
    await prendreConnaissance(id).expect(201);

    await commenter(id, 'Je maintiens mon désaccord.').expect(201);

    // En SQL brut : c'est le **déclencheur** qu'on éprouve, et le vérifier
    // à travers le client filtré aurait éprouvé l'extension d'isolation.
    await expect(
      runWithoutTenant('écriture interdite (test)', () =>
        prisma.db.$executeRawUnsafe(
          `UPDATE "evaluation_acknowledgement" SET "acknowledged_at" = now() WHERE "evaluation_id" = '${id}'`,
        ),
      ),
    ).rejects.toThrow(/append-only/);

    await expect(
      runWithoutTenant('suppression interdite (test)', () =>
        prisma.db.$executeRawUnsafe(
          `DELETE FROM "evaluation_employee_comment" WHERE "evaluation_id" = '${id}'`,
        ),
      ),
    ).rejects.toThrow(/append-only/);
  });
});
