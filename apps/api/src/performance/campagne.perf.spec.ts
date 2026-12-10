import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../app.module';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { CampagneService } from './campagne.service';
import { ModeleEvaluationService } from './modele.service';
import { SuiviCampagneService } from './suivi.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Lancement d'une campagne sur mille employés (HRP-078, `CA-7`).
 *
 * **Hors de `verify`** (`pnpm test:perf`), comme l'organigramme (`HRP-053`)
 * et Mon espace (`HRP-074`) : ce fichier amorce mille dossiers, ce qui n'a
 * pas sa place à chaque commit. Son seuil est **bloquant**.
 *
 * Ce qui est mesuré est le **lancement entier** — sélection, filtrage,
 * écriture, audit — et non une requête isolée : c'est ce geste-là que les RH
 * attendent devant leur écran, et `CA-7` le borne à soixante secondes.
 *
 * Le budget local est **plus sévère que la spécification** : cinq secondes
 * au lieu de soixante. Mesurer à soixante aurait laissé passer une
 * régression d'un facteur dix — la même précaution qu'en `HRP-074`.
 */
describe('Lancement d’une campagne — tenue de charge', () => {
  let moduleDeTest: TestingModule;
  let prisma: PrismaService;
  let campagnes: CampagneService;
  let modeles: ModeleEvaluationService;
  let suivis: SuiviCampagneService;

  /** Mille employés : le haut de la cible, et la borne de `CA-7`. */
  const EFFECTIF = 1_000;
  /** Collaborateurs par manager : une structure réaliste. */
  const PAR_MANAGER = 8;
  /** Budget, en millisecondes. Bloquant. */
  const SEUIL_MS = 5_000;
  /**
   * Budget du suivi (`HRP-092`, `CA-7`). **Plus sévère que la
   * spécification** : elle borne le chargement de l'écran à deux secondes,
   * dont le réseau et le rendu prennent la moitié — mesurer le serveur à
   * deux secondes aurait laissé passer une régression d'un facteur quatre
   * (`HRP-069`, `HRP-074`, même précaution).
   */
  const SEUIL_SUIVI_MS = 1_000;

  let campagneId = '';

  beforeAll(async () => {
    moduleDeTest = await Test.createTestingModule({ imports: [AppModule] }).compile();
    prisma = moduleDeTest.get(PrismaService);
    campagnes = moduleDeTest.get(CampagneService);
    modeles = moduleDeTest.get(ModeleEvaluationService);
    suivis = moduleDeTest.get(SuiviCampagneService);

    await resetDatabase(prisma);
    await seedTenants(prisma);

    const grille = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille de charge',
        echelle: { minimum: 1, maximum: 5, pas: 'ENTIER' },
        criteres: [{ libelle: 'Qualité', ponderation: 10_000, ordre: 0, obligatoire: true }],
      }),
    );
    const modeleId = (await runWithTenant(TENANT_A, () => modeles.publier(grille.id))).id;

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
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
        select: { id: true },
      });

      await prisma.db.employee.createMany({
        data: Array.from({ length: EFFECTIF }, (_valeur, index) => ({
          tenantId: TENANT_A,
          employeeNumber: `A-${String(index).padStart(4, '0')}`,
          firstName: 'Témoin',
          lastName: `N${String(index)}`,
          workEmail: `n${String(index)}@a.tn`,
          jobTitle: 'Ingénieure',
          siteId: site.id,
          departmentId: departement.id,
          status: 'ACTIVE' as const,
          hireDate: new Date('2020-01-01T00:00:00.000Z'),
        })),
      });

      // Une hiérarchie réaliste : un manager pour huit, et un sommet sans
      // manager — c'est exactement l'anomalie que `CA-4` fait remonter.
      const dossiers = await prisma.db.employee.findMany({
        select: { id: true },
        orderBy: { employeeNumber: 'asc' },
      });

      for (let debut = 1; debut < dossiers.length; debut += PAR_MANAGER + 1) {
        const manager = dossiers[debut - 1]?.id;
        const equipe = dossiers
          .slice(debut, debut + PAR_MANAGER)
          .map((membre) => membre.id)
          .filter((id) => id !== manager);
        if (!manager || equipe.length === 0) continue;

        await prisma.db.employee.updateMany({
          where: { id: { in: equipe } },
          data: { managerId: manager },
        });
      }

      campagneId = (
        await campagnes.creer({
          nom: 'Entretiens de charge',
          modeleId,
          periodeDebut: '2027-01-01',
          periodeFin: '2027-12-31',
          ouvertureLe: '2028-01-05',
          clotureLe: '2028-01-31',
          criteres: {} as never,
        })
      ).id;
    });
  }, 300_000);

  afterAll(async () => {
    await resetDatabase(prisma);
    await moduleDeTest.close();
  });

  it('lance sur mille employés sous le budget, en une transaction — CA-7', async () => {
    const depart = performance.now();
    const rapport = await runWithTenant(TENANT_A, () => campagnes.lancer(campagneId, true));
    const duree = performance.now() - depart;

    const constat = `Lancement — ${rapport.evaluations} évaluation(s) sur ${String(EFFECTIF)} dossiers en ${duree.toFixed(0)} ms (budget ${String(SEUIL_MS)} ms)`;
    console.log(constat);

    // Le gros de l'effectif reçoit bien une évaluation : un seuil tenu sur
    // dix lignes ne dirait rien (`HRP-053`, même borne basse).
    expect(rapport.evaluations).toBeGreaterThan(EFFECTIF * 0.8);
    if (duree >= SEUIL_MS) throw new Error(`Budget dépassé — ${constat}`);
    expect(duree).toBeLessThan(SEUIL_MS);
  }, 300_000);

  it('relancer sur mille dossiers n’écrit aucun doublon — CA-3', async () => {
    const avant = await runWithoutTenant('comptage (test)', () =>
      prisma.db.evaluation.count({ where: { campaignId: campagneId } }),
    );

    await runWithTenant(TENANT_A, () => campagnes.lancer(campagneId, true));

    const apres = await runWithoutTenant('comptage (test)', () =>
      prisma.db.evaluation.count({ where: { campaignId: campagneId } }),
    );
    expect(apres).toBe(avant);
  }, 300_000);

  it('agrège le suivi de mille évaluations sous le budget — HRP-092, CA-7', async () => {
    const depart = performance.now();
    const vue = await runWithTenant(TENANT_A, () => suivis.suivi(campagneId));
    const duree = performance.now() - depart;

    const constat = `Suivi — ${String(vue.synthese.progression.total)} évaluation(s), ${String(vue.parEvaluateur.length)} évaluateur(s) en ${duree.toFixed(0)} ms (budget ${String(SEUIL_SUIVI_MS)} ms)`;
    console.log(constat);

    // Borne basse : un budget tenu sur dix lignes ne dirait rien
    // (`HRP-053`, même précaution).
    expect(vue.synthese.progression.total).toBeGreaterThan(EFFECTIF * 0.8);
    expect(vue.parEvaluateur.length).toBeGreaterThan(EFFECTIF / (PAR_MANAGER + 2));
    if (duree >= SEUIL_SUIVI_MS) throw new Error(`Budget dépassé — ${constat}`);
    expect(duree).toBeLessThan(SEUIL_SUIVI_MS);
  }, 300_000);
});
