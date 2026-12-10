import { Test, type TestingModule } from '@nestjs/testing';
import {
  CHARGE_EVALUATION_MAX,
  REFUS_CAMPAGNE,
  type ApercuCampagne,
  type CampagneFiche,
} from '@hrp/shared';
import { AppModule } from '../app.module';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { CampagneService } from './campagne.service';
import { ModeleEvaluationService } from './modele.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Campagnes d'évaluation (HRP-078, `TST-017`, `CA-EVA-05`, `RG-EVA-01`).
 *
 * Le test qui porte le ticket est `TST-017` : un manager à quatre
 * collaborateurs directs voit **exactement** quatre évaluations, et aucune
 * pour les autres employés. Le reste décrit ce qui l'entoure — l'instantané
 * du manager, l'idempotence, les anomalies, et ce qui se fige au lancement.
 */
describe('Campagnes d’évaluation', () => {
  let moduleDeTest: TestingModule;
  let prisma: PrismaService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;

  let modeleId = '';
  let site = '';
  let departement = '';
  let autreDepartement = '';

  const CAMPAGNE = {
    nom: 'Entretiens 2027',
    periodeDebut: '2027-01-01',
    periodeFin: '2027-12-31',
    ouvertureLe: '2028-01-05',
    clotureLe: '2028-01-31',
  };

  const creerCampagne = (criteres: Record<string, unknown> = {}) =>
    runWithTenant(TENANT_A, () =>
      campagnes.creer({ ...CAMPAGNE, modeleId, criteres: criteres as never }),
    );

  const dossier = async (
    matricule: string,
    options: { managerId?: string | null; statut?: string; embauche?: string; dept?: string } = {},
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
              departmentId: options.dept ?? departement,
              status: (options.statut ?? 'ACTIVE') as never,
              hireDate: new Date(`${options.embauche ?? '2020-01-01'}T00:00:00.000Z`),
              ...(options.statut === 'LEFT'
                ? { departureDate: new Date('2026-12-31T00:00:00.000Z') }
                : {}),
              ...(options.managerId ? { managerId: options.managerId } : {}),
            },
            select: { id: true },
          })
        ).id,
    );

  const evaluationsDe = (campagneId: string) =>
    runWithoutTenant('lecture des évaluations (test)', () =>
      prisma.db.evaluation.findMany({
        where: { campaignId: campagneId },
        select: { employeeId: true, evaluatorId: true, status: true, templateId: true },
      }),
    );

  beforeAll(async () => {
    moduleDeTest = await Test.createTestingModule({ imports: [AppModule] }).compile();
    prisma = moduleDeTest.get(PrismaService);
    campagnes = moduleDeTest.get(CampagneService);
    modeles = moduleDeTest.get(ModeleEvaluationService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await moduleDeTest.close();
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.evaluation.deleteMany({});
      await prisma.db.evaluationCampaign.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.evaluationCriterion.deleteMany({});
      const tous = await prisma.db.evaluationTemplate.findMany({
        select: { id: true },
        orderBy: { version: 'desc' },
      });
      for (const modele of tous) {
        await prisma.db.evaluationTemplate.delete({ where: { id: modele.id } });
      }
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
    });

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
      autreDepartement = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'VENTE', name: 'Ventes' },
          select: { id: true },
        })
      ).id;
    });

    const grille = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille 2027',
        echelle: { minimum: 1, maximum: 5, pas: 'ENTIER' },
        criteres: [{ libelle: 'Qualité', ponderation: 10_000, ordre: 0, obligatoire: true }],
      }),
    );
    modeleId = (await runWithTenant(TENANT_A, () => modeles.publier(grille.id))).id;
  });

  // -------------------------------------------------------------------------
  // TST-017 — le cœur du ticket
  // -------------------------------------------------------------------------

  it('un manager à quatre directs reçoit exactement quatre évaluations — TST-017, CA-EVA-05', async () => {
    const manager = await dossier('M-001');
    const equipe: string[] = [];
    for (const matricule of ['E-001', 'E-002', 'E-003', 'E-004']) {
      equipe.push(await dossier(matricule, { managerId: manager }));
    }

    // Une autre équipe, qui ne doit rien changer pour M.
    const autreManager = await dossier('M-002');
    await dossier('E-005', { managerId: autreManager });

    const campagne = await creerCampagne();
    const rapport = await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    const evaluations = await evaluationsDe(campagne.id);
    const siennes = evaluations.filter((evaluation) => evaluation.evaluatorId === manager);

    expect(siennes).toHaveLength(4);
    expect(siennes.map((evaluation) => evaluation.employeeId).sort()).toEqual([...equipe].sort());
    // Et aucune pour les autres employés : les deux managers n'ont pas de
    // manager eux-mêmes, ils sont donc écartés.
    expect(rapport.evaluations).toBe(5);
    expect(rapport.ecartes.map((ecarte) => ecarte.nom).sort()).toEqual([
      'Témoin M-001',
      'Témoin M-002',
    ]);
  });

  it('fige le manager direct comme évaluateur — CA-2, RG-EVA-01', async () => {
    const manager = await dossier('M-001');
    const employe = await dossier('E-001', { managerId: manager });

    const campagne = await creerCampagne();
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    const [evaluation] = await evaluationsDe(campagne.id);
    expect(evaluation?.evaluatorId).toBe(manager);
    expect(evaluation?.employeeId).toBe(employe);
    expect(evaluation?.evaluatorId).not.toBe(evaluation?.employeeId);
    // La grille est figée sur l'évaluation : elle doit rester interprétable
    // sans dépendre d'une jointure à la campagne.
    expect(evaluation?.templateId).toBe(modeleId);
    expect(evaluation?.status).toBe('TODO');
  });

  it('ne suit pas une mobilité postérieure au lancement', async () => {
    const premier = await dossier('M-001');
    const second = await dossier('M-002');
    const employe = await dossier('E-001', { managerId: premier });

    const campagne = await creerCampagne();
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    await runWithTenant(TENANT_A, () =>
      prisma.db.employee.update({ where: { id: employe }, data: { managerId: second } }),
    );

    // L'évaluation d'avril ne se confie pas au manager de septembre, qui n'a
    // rien vu du travail évalué. La réaffectation est une décision (`HRP-088`).
    const [evaluation] = await evaluationsDe(campagne.id);
    expect(evaluation?.evaluatorId).toBe(premier);
  });

  // -------------------------------------------------------------------------
  // CA-3 — l'idempotence
  // -------------------------------------------------------------------------

  it('relancer une campagne ne crée aucun doublon — CA-3', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });

    const campagne = await creerCampagne();
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    expect(await evaluationsDe(campagne.id)).toHaveLength(1);
  });

  it('rattrape un dossier arrivé entre deux lancements', async () => {
    // L'index unique garantit l'absence de doublon ; relancer est donc un
    // rattrapage sûr, pas une opération à redouter.
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });

    const campagne = await creerCampagne();
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    await dossier('E-002', { managerId: manager });
    const rapport = await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    expect(await evaluationsDe(campagne.id)).toHaveLength(2);
    expect(rapport.evaluations).toBe(2);
  });

  // -------------------------------------------------------------------------
  // CA-4 — les employés sans manager
  // -------------------------------------------------------------------------

  it('refuse de lancer tant que les sans-manager n’ont pas été écartés — CA-4', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    await dossier('ORPHELIN');

    const campagne = await creerCampagne();

    await expect(
      runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, false)),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      details: [{ rule: REFUS_CAMPAGNE.SANS_MANAGER }],
    });

    // Rien n'a été écrit : un refus ne lance pas à moitié.
    expect(await evaluationsDe(campagne.id)).toHaveLength(0);
  });

  it('les liste dans l’aperçu, avant toute confirmation — CA-4', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    await dossier('ORPHELIN');

    const campagne = await creerCampagne();
    const apercu = await runWithTenant(TENANT_A, () => campagnes.apercu(campagne.id));

    expect(apercu.anomalies.map((anomalie) => anomalie.nom)).toEqual([
      'Témoin M-001',
      'Témoin ORPHELIN',
    ]);
    // L'aperçu n'écrit rien.
    expect(await evaluationsDe(campagne.id)).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // CA-5 et CA-6 — le périmètre
  // -------------------------------------------------------------------------

  it('compte exactement ce que le lancement créera — CA-5', async () => {
    const manager = await dossier('M-001');
    for (const matricule of ['E-001', 'E-002']) {
      await dossier(matricule, { managerId: manager });
    }

    const campagne = await creerCampagne();
    const apercu: ApercuCampagne = await runWithTenant(TENANT_A, () =>
      campagnes.apercu(campagne.id),
    );
    const rapport = await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    expect(apercu.evaluations).toBe(rapport.evaluations);
    expect(apercu.evaluateurs).toBe(rapport.evaluateurs);
    expect(apercu.evaluations).toBe(2);
    expect(apercu.evaluateurs).toBe(1);
  });

  it('n’inclut ni pré-intégration ni parti — CA-6', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    await dossier('ARRIVANT', { managerId: manager, statut: 'PRE_ONBOARDING' });
    await dossier('PARTI', { managerId: manager, statut: 'LEFT' });

    const campagne = await creerCampagne();
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    const evaluations = await evaluationsDe(campagne.id);
    expect(evaluations).toHaveLength(1);
  });

  it('restreint au département demandé', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    await dossier('E-VENTE', { managerId: manager, dept: autreDepartement });

    const campagne = await creerCampagne({ departementIds: [departement] });
    const rapport = await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    expect(rapport.evaluations).toBe(1);
  });

  it('applique l’ancienneté minimale', async () => {
    const manager = await dossier('M-001');
    await dossier('ANCIEN', { managerId: manager, embauche: '2020-01-01' });
    await dossier('ARRIVE_HIER', {
      managerId: manager,
      embauche: new Date().toISOString().slice(0, 10),
    });

    const campagne = await creerCampagne({ ancienneteMinMois: 6 });
    const rapport = await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    expect(rapport.evaluations).toBe(1);
  });

  // -------------------------------------------------------------------------
  // CA-8 — ce qui se fige au lancement
  // -------------------------------------------------------------------------

  it('laisse tout modifier en brouillon — CA-8', async () => {
    const campagne = await creerCampagne();

    const apres = await runWithTenant(TENANT_A, () =>
      campagnes.modifier(campagne.id, {
        nom: 'Entretiens 2027 — révisés',
        periodeFin: '2027-11-30',
      }),
    );

    expect(apres.nom).toBe('Entretiens 2027 — révisés');
    expect(apres.periodeFin).toBe('2027-11-30');
  });

  it('ne laisse que les échéances une fois lancée — CA-8', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    const campagne = await creerCampagne();
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    // Les échéances, oui : une campagne se prolonge souvent d'une semaine.
    const prolongee = await runWithTenant(TENANT_A, () =>
      campagnes.modifier(campagne.id, { clotureLe: '2028-02-28' }),
    );
    expect(prolongee.clotureLe).toBe('2028-02-28');

    // Le périmètre, non : les évaluations existent.
    await expect(
      runWithTenant(TENANT_A, () =>
        campagnes.modifier(campagne.id, { criteres: { ancienneteMinMois: 12 } as never }),
      ),
    ).rejects.toMatchObject({ details: [{ rule: REFUS_CAMPAGNE.CAMPAGNE_LANCEE }] });
  });

  it('refuse aussi par la base, l’écran n’étant pas le seul chemin', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    const campagne = await creerCampagne();
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    await expect(
      runWithoutTenant('écriture directe (test)', () =>
        prisma.db.$executeRawUnsafe(
          'UPDATE "evaluation_campaign" SET "period_end" = $1 WHERE "id" = $2::uuid',
          new Date('2026-01-01T00:00:00.000Z'),
          campagne.id,
        ),
      ),
    ).rejects.toThrow(/campagne-lancee/);
  });

  // -------------------------------------------------------------------------
  // Garde-fous
  // -------------------------------------------------------------------------

  it('refuse une campagne sur une grille en brouillon', async () => {
    const brouillon = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Jamais publiée',
        echelle: { minimum: 1, maximum: 5, pas: 'ENTIER' },
        criteres: [{ libelle: 'Q', ponderation: 10_000, ordre: 0, obligatoire: true }],
      }),
    );

    await expect(
      runWithTenant(TENANT_A, () =>
        campagnes.creer({ ...CAMPAGNE, modeleId: brouillon.id, criteres: {} as never }),
      ),
    ).rejects.toMatchObject({ details: [{ rule: REFUS_CAMPAGNE.MODELE_NON_PUBLIE }] });
  });

  it('refuse un lancement qui ne créerait rien', async () => {
    const campagne = await creerCampagne();

    await expect(
      runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true)),
    ).rejects.toMatchObject({ details: [{ rule: REFUS_CAMPAGNE.AUCUN_ELIGIBLE }] });
  });

  it('consigne le lancement avec le nombre d’évaluations générées', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    const campagne = await creerCampagne();
    await viderLeJournalDAudit(prisma);

    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    const entrees = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: {
          resourceType: AUDIT_RESOURCES.CAMPAGNE_EVALUATION,
          action: AUDIT_ACTIONS.LANCER,
        },
      }),
    );

    expect(entrees).toHaveLength(1);
    expect(entrees[0]?.after).toMatchObject({ evaluations: 1, evaluateurs: 1, ecartes: 1 });
  });

  it('clôture une campagne lancée, sans rien supprimer', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    const campagne = await creerCampagne();
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    const close: CampagneFiche = await runWithTenant(TENANT_A, () =>
      campagnes.cloturer(campagne.id),
    );

    expect(close.statut).toBe('CLOTUREE');
    expect(await evaluationsDe(campagne.id)).toHaveLength(1);
  });
  // -------------------------------------------------------------------------
  // HRP-079 — ce que la prévisualisation montre, et ce qu'elle bloque
  // -------------------------------------------------------------------------

  it('rend la répartition par département — CA-1', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    await dossier('E-002', { managerId: manager, dept: autreDepartement });

    const campagne = await creerCampagne();
    const apercu: ApercuCampagne = await runWithTenant(TENANT_A, () =>
      campagnes.apercu(campagne.id),
    );

    expect(apercu.repartition).toEqual([
      { departementId: departement, departement: 'Produit', eligibles: 2, evaluations: 1 },
      { departementId: autreDepartement, departement: 'Ventes', eligibles: 1, evaluations: 1 },
    ]);
  });

  it('nomme un manager surchargé même s’il est hors du périmètre évalué', async () => {
    // Le manager est aux Ventes, la campagne porte sur Produit : son nom
    // n'est pas dans le lot sélectionné, et sans la requête dédiée
    // l'anomalie dirait « 16 évaluations » sans dire pour qui.
    const manager = await dossier('M-001', { dept: autreDepartement });
    for (let index = 0; index < CHARGE_EVALUATION_MAX + 1; index += 1) {
      await dossier(`E-${String(index).padStart(3, '0')}`, { managerId: manager });
    }

    const campagne = await creerCampagne({ departementIds: [departement] });
    const apercu = await runWithTenant(TENANT_A, () => campagnes.apercu(campagne.id));

    expect(apercu.anomalies).toContainEqual({
      employeId: manager,
      nom: 'Témoin M-001',
      motif: 'CHARGE_ELEVEE',
      nombre: CHARGE_EVALUATION_MAX + 1,
    });
  });

  it('une charge élevée n’empêche pas de lancer — CA-2', async () => {
    const manager = await dossier('M-001', { dept: autreDepartement });
    for (let index = 0; index < CHARGE_EVALUATION_MAX + 1; index += 1) {
      await dossier(`E-${String(index).padStart(3, '0')}`, { managerId: manager });
    }

    const campagne = await creerCampagne({ departementIds: [departement] });
    const rapport = await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, false));

    expect(rapport.evaluations).toBe(CHARGE_EVALUATION_MAX + 1);
    expect(rapport.ecartes).toEqual([]);
  });

  it('signale un préavis retenu sans empêcher son évaluation', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager, statut: 'NOTICE' });

    const campagne = await creerCampagne({ statuts: ['ACTIVE', 'NOTICE'] });
    const apercu = await runWithTenant(TENANT_A, () => campagnes.apercu(campagne.id));

    expect(apercu.anomalies.filter((anomalie) => anomalie.motif === 'EN_PREAVIS')).toEqual([
      { employeId: expect.any(String), nom: 'Témoin E-001', motif: 'EN_PREAVIS' },
    ]);
    expect(apercu.evaluations).toBe(1);
  });

  it('l’aperçu annonce exactement ce que le lancement écrit — CA-1, CA-6', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    await dossier('E-002', { managerId: manager, dept: autreDepartement });
    await dossier('O-001');

    const campagne = await creerCampagne();
    const apercu = await runWithTenant(TENANT_A, () => campagnes.apercu(campagne.id));
    const rapport = await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    expect(rapport.evaluations).toBe(apercu.evaluations);
    expect(rapport.evaluateurs).toBe(apercu.evaluateurs);
    expect(await evaluationsDe(campagne.id)).toHaveLength(apercu.evaluations);
  });

  // -------------------------------------------------------------------------
  // CA-7 — suppression
  // -------------------------------------------------------------------------

  it('supprime une campagne en brouillon et le consigne — CA-7', async () => {
    const campagne = await creerCampagne();
    await viderLeJournalDAudit(prisma);

    await runWithTenant(TENANT_A, () => campagnes.supprimer(campagne.id));

    await expect(runWithTenant(TENANT_A, () => campagnes.lire(campagne.id))).rejects.toMatchObject({
      status: 404,
    });

    const entrees = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: {
          resourceType: AUDIT_RESOURCES.CAMPAGNE_EVALUATION,
          action: AUDIT_ACTIONS.SUPPRIMER,
        },
      }),
    );
    expect(entrees).toHaveLength(1);
  });

  it('refuse de supprimer une campagne lancée : elle se clôture — CA-7', async () => {
    const manager = await dossier('M-001');
    await dossier('E-001', { managerId: manager });
    const campagne = await creerCampagne();
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    await expect(
      runWithTenant(TENANT_A, () => campagnes.supprimer(campagne.id)),
    ).rejects.toMatchObject({
      status: 409,
      details: [{ rule: REFUS_CAMPAGNE.NON_SUPPRIMABLE }],
    });

    // Rien n'a bougé : ni la campagne, ni les évaluations déjà créées.
    expect(await evaluationsDe(campagne.id)).toHaveLength(1);
  });
});
