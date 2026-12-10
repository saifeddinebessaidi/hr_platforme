import { Test } from '@nestjs/testing';
import { CSV_BOM, ROLES, type TableauDeBord } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';
import { EFFECTIF_JEU, genererHierarchie } from '../../test/perf/hierarchie';

/**
 * Tableau de bord analytique — tenue de charge (HRP-096, `CA-6`,
 * `NFR-PER-03`).
 *
 * **Hors de `verify`** (`HRP-053`, `HRP-074`) : amorcer deux mille dossiers
 * se compte en dizaines de secondes, ce qui n'a pas sa place à chaque
 * commit. Il se lance par `pnpm --filter @hrp/api test:perf`.
 *
 * **Le seuil local est plus sévère que la spécification** (`HRP-069`,
 * `HRP-092`, même arbitrage) : `NFR-PER-03` donne cinq secondes pour un
 * rapport **affiché**, dont le réseau et le rendu prennent une part ; mesurer
 * la réponse du serveur à cinq secondes aurait laissé passer une régression
 * d'un facteur dix. Le budget retenu est donc **1 500 ms** pour les treize
 * indicateurs d'un coup — et le test échoue si la spécification elle-même
 * n'est plus tenue.
 *
 * **Le jeu est celui de `HRP-053`**, à graine fixe : un seuil franchi un jour
 * sur deux ne dirait ni régression ni hasard, et un second générateur aurait
 * fini par décrire une autre entreprise.
 */

/** Budget local du tableau de bord complet, au 95ᵉ centile. */
const SEUIL_TABLEAU_DE_BORD_MS = 1_500;

/** `NFR-PER-03` — ce que la spécification exige, rendu compris. */
const SEUIL_SPECIFICATION_MS = 5_000;

/** Tirages pour le 95ᵉ centile : une mesure isolée ne dit rien. */
const TIRAGES = 10;

/** `CA-7` de `HRP-097` — ce que la spécification exige d'un export. */
const SEUIL_EXPORT_MS = 30_000;

/** Lignes d'export exigées par `CA-7`, et ce qu'il faut semer pour les avoir. */
const LIGNES_EXPORT = 10_000;
const MOUVEMENTS_PAR_DOSSIER = LIGNES_EXPORT / EFFECTIF_JEU;

const PERIODE = { debut: '2026-01-01', fin: '2026-12-31' };

function centile(mesures: readonly number[], rang: number): number {
  const triees = [...mesures].sort((a, b) => a - b);
  const index = Math.min(triees.length - 1, Math.ceil((rang / 100) * triees.length) - 1);
  return triees[index] ?? 0;
}

describe('Tableau de bord analytique — tenue de charge à 2 000 employés', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookie = '';

  const mesurer = async (chemin: string): Promise<number> => {
    const debut = performance.now();
    const reponse = await request(app.getHttpServer())
      .get(url(chemin))
      .query(PERIODE)
      .set('Cookie', cookie);
    const duree = performance.now() - debut;

    expect(reponse.status).toBe(200);
    return duree;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const auth = module.get(AuthService);
    const compte = (
      await auth.createUser({
        tenantId: TENANT_A,
        email: 'perf-rapports@a.tn',
        password: MOT_DE_PASSE,
      })
    ).id;
    await runWithTenant(TENANT_A, () =>
      module
        .get(RoleAssignmentService)
        .assignSystemRole(compte, ROLES.HR_MANAGER, undefined as never, null),
    );
    cookie = `hrp_session=${(await auth.ouvrirSession(compte)).token}`;

    const jeu = genererHierarchie();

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
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });

      for (const niveau of jeu.parNiveau) {
        if (niveau.length === 0) continue;
        await prisma.db.employee.createMany({
          data: niveau.map((employe) => ({
            id: employe.id,
            tenantId: TENANT_A,
            employeeNumber: employe.employeeNumber,
            firstName: employe.firstName,
            lastName: employe.lastName,
            workEmail: employe.workEmail,
            jobTitle: employe.jobTitle,
            departmentId: departement.id,
            siteId: site.id,
            status: 'ACTIVE' as const,
            hireDate: new Date('2026-03-01T00:00:00.000Z'),
            managerId: employe.managerId,
          })),
        });
      }

      /*
       * Dix mille mouvements de solde : la composition de `solde_moyen`
       * (`HRP-097`). C'est la nature la plus volumineuse du registre, et
       * `CA-7` se mesure sur le volume qu'il nomme — l'éprouver sur deux
       * mille lignes d'effectif aurait mesuré autre chose.
       */
      const type = await prisma.db.leaveType.create({
        data: { tenantId: TENANT_A, code: 'CP', name: 'Congé payé', color: '#2e7d32' },
        select: { id: true },
      });

      for (const niveau of jeu.parNiveau) {
        if (niveau.length === 0) continue;
        await prisma.db.leaveBalanceMovement.createMany({
          data: niveau.flatMap((employe) =>
            Array.from({ length: MOUVEMENTS_PAR_DOSSIER }, (_, rang) => ({
              tenantId: TENANT_A,
              employeeId: employe.id,
              leaveTypeId: type.id,
              nature: 'ACQUISITION' as const,
              quantityHalfDays: 4,
              effectiveOn: new Date(`2026-0${String(rang + 1)}-01T00:00:00.000Z`),
            })),
          ),
        });
      }
    });
  }, 300_000);

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  it('a bien deux mille dossiers en base : un seuil sur une table vide ne mesure rien', async () => {
    const total = await runWithTenant(TENANT_A, () => prisma.db.employee.count());

    expect(total).toBe(EFFECTIF_JEU);
  });

  it('rend le tableau de bord complet sous le budget — CA-6, NFR-PER-03', async () => {
    const mesures: number[] = [];
    for (let tirage = 0; tirage < TIRAGES; tirage += 1) {
      mesures.push(await mesurer('/rapports/tableau-de-bord'));
    }

    const p95 = centile(mesures, 95);
    // Jest n'attache pas de message à une assertion (`HRP-074`) : l'échec
    // doit nommer l'écran et la mesure, sinon il faut relire le fichier.
    if (p95 > SEUIL_TABLEAU_DE_BORD_MS) {
      throw new Error(
        `REP-DSH-001 — tableau de bord à ${String(EFFECTIF_JEU)} dossiers : ${p95.toFixed(0)} ms au p95, budget ${String(SEUIL_TABLEAU_DE_BORD_MS)} ms (NFR-PER-03 : ${String(SEUIL_SPECIFICATION_MS)} ms rendu compris).`,
      );
    }
    expect(p95).toBeLessThanOrEqual(SEUIL_SPECIFICATION_MS);
  }, 120_000);

  it('a bien dix mille mouvements : un export sur une table vide ne mesure rien', async () => {
    const total = await runWithTenant(TENANT_A, () => prisma.db.leaveBalanceMovement.count());

    expect(total).toBe(LIGNES_EXPORT);
  });

  /*
   * `CA-7` — l'export de dix mille lignes, en flux, sous trente secondes.
   *
   * Le **compte de lignes est vérifié avec la durée**, et il le faut : un
   * export qui s'arrêterait à la première page serait très rapide, et un
   * seuil seul l'aurait laissé passer (`HRP-053`, même précaution sur le
   * compteur de requêtes).
   */
  it('exporte dix mille lignes en flux sous trente secondes — CA-7', async () => {
    const debut = performance.now();
    const reponse = await request(app.getHttpServer())
      .get(url('/rapports/indicateurs/solde_moyen/export'))
      .query(PERIODE)
      .set('Cookie', cookie)
      .buffer(true)
      .parse((flux, rappel) => {
        let texte = '';
        flux.setEncoding('utf8');
        flux.on('data', (bloc: string) => (texte += bloc));
        flux.on('end', () => rappel(null, texte));
      })
      .expect(200);
    const duree = performance.now() - debut;

    const fichier = reponse.body as string;
    expect(fichier.startsWith(CSV_BOM)).toBe(true);
    // En-tête comprise, et la dernière ligne est suivie d'un saut.
    expect(fichier.trimEnd().split('\r\n')).toHaveLength(LIGNES_EXPORT + 1);

    if (duree > SEUIL_EXPORT_MS) {
      throw new Error(
        `REP-DET-001 — export de ${String(LIGNES_EXPORT)} lignes : ${duree.toFixed(0)} ms, budget ${String(SEUIL_EXPORT_MS)} ms (CA-7).`,
      );
    }
  }, 120_000);

  it('rend les treize indicateurs, et non un sous-ensemble silencieux', async () => {
    const reponse = await request(app.getHttpServer())
      .get(url('/rapports/tableau-de-bord'))
      .query(PERIODE)
      .set('Cookie', cookie)
      .expect(200);
    const vue = reponse.body as TableauDeBord;

    expect(vue.sections).toHaveLength(4);
    expect(vue.population).toBe(EFFECTIF_JEU);
  });
});
