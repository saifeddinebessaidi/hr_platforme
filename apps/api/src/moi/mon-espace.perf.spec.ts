import { Test } from '@nestjs/testing';
import { ROLES } from '@hrp/shared';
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

/**
 * Tenue de charge de Mon espace (HRP-069 puis HRP-074, `NFR-PER-01`).
 *
 * **Hors de `verify`** (`pnpm test:perf`), comme l'organigramme (`HRP-053`) :
 * ce fichier amorce une entreprise entière, ce qui n'a pas sa place à chaque
 * commit. Son seuil est **bloquant** — un test de performance qu'on peut
 * ignorer ne mesure rien.
 *
 * Ce qu'il mesure est le **95ᵉ centile du temps de réponse de l'agrégat**,
 * `NFR-PER-01` étant écrit ainsi. Une moyenne aurait caché exactement ce qui
 * nous intéresse : la requête lente sur dix qui fait dire à l'utilisateur que
 * « c'est lent ».
 *
 * Le seuil local est **plus sévère que les deux secondes de la
 * spécification** : celles-ci couvrent le rendu complet, réseau et navigateur
 * compris, là où l'on ne mesure ici que le serveur. Les mesurer à deux
 * secondes aurait laissé passer une régression d'un facteur dix.
 *
 * `HRP-074` l'étend aux **cinq endpoints** de Mon espace et porte l'effectif
 * à 500 : une PME de cette taille est le haut de la cible, et un écran qui
 * tient à 200 peut très bien ne pas tenir à 500 — c'est exactement là que
 * naissent les `IN` d'un millier d'identifiants. Les budgets sont déclarés
 * **par endpoint** dans une table : un seuil unique pour l'agrégat et pour
 * une liste de documents aurait soit été trop lâche pour l'un, soit trop
 * serré pour l'autre.
 *
 * Un échec **nomme l'écran et la mesure** (`CA-7`) : « seuil dépassé » ferait
 * relancer la suite pour savoir lequel.
 */
describe('Mon espace — tenue de charge', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  /** Le haut de la cible : une PME de 500 dossiers. */
  const EFFECTIF = 500;
  /** Appels mesurés par endpoint. Assez pour qu'un 95ᵉ centile veuille dire quelque chose. */
  const MESURES = 20;

  /**
   * Budgets serveur, en millisecondes. **Bloquants.**
   *
   * `NFR-PER-01` fixe l'API à 500 ms ; l'agrégat garde le budget plus sévère
   * que `HRP-069` lui avait posé — il est le chemin critique de l'écran
   * d'accueil, et le relâcher aujourd'hui ferait perdre la mesure de
   * référence.
   */
  const BUDGETS: readonly { ecran: string; chemin: string; seuilMs: number }[] = [
    { ecran: 'EMP-ESP-001 — Mon espace', chemin: '/moi/espace', seuilMs: 400 },
    { ecran: 'EMP-ESP-002 — Mes informations', chemin: '/moi/informations', seuilMs: 500 },
    { ecran: 'EMP-ESP-003 — Mon équipe', chemin: '/moi/equipe', seuilMs: 500 },
    { ecran: 'Mon calendrier', chemin: '/moi/calendrier', seuilMs: 500 },
    { ecran: 'EMP-DOC-001 — Mes documents', chemin: '/moi/documents', seuilMs: 500 },
  ];

  let cookieSalarie = '';

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const compte = (
      await auth.createUser({ tenantId: TENANT_A, email: 'salarie@a.tn', password: MOT_DE_PASSE })
    ).id;

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compte, ROLES.EMPLOYEE);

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
      const type = await prisma.db.leaveType.create({
        data: { tenantId: TENANT_A, code: 'CP', name: 'Congé payé', color: '#2e7d32' },
        select: { id: true },
      });

      // Un effectif complet : l'agrégat ne doit pas en dépendre.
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
          ...(index === 0 ? { userId: compte } : {}),
        })),
      });

      const dossiers = await prisma.db.employee.findMany({
        select: { id: true },
        orderBy: { employeeNumber: 'asc' },
      });
      const moi = dossiers[0]!.id;
      const manager = dossiers[1]!.id;

      // Une équipe de dix autour de moi, et un manager. Lui en est exclu :
      // un dossier ne peut pas être son propre manager, et un `CHECK` le
      // tient en base (`HRP-036`).
      await prisma.db.employee.updateMany({
        where: {
          id: {
            in: dossiers
              .slice(0, 12)
              .map((dossier) => dossier.id)
              .filter((id) => id !== manager),
          },
        },
        data: { managerId: manager },
      });

      await prisma.db.leaveBalanceMovement.create({
        data: {
          tenantId: TENANT_A,
          employeeId: moi,
          leaveTypeId: type.id,
          nature: 'ACQUISITION',
          quantityHalfDays: 40,
          effectiveOn: new Date('2026-01-01T00:00:00.000Z'),
          period: '2026',
        },
      });
    });

    cookieSalarie = `hrp_session=${(await auth.ouvrirSession(compte)).token}`;
  }, 120_000);

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  it.each(BUDGETS)(
    '$ecran répond sous son budget au 95ᵉ centile — CA-2, CA-7, NFR-PER-01',
    async ({ ecran, chemin, seuilMs }) => {
      const mesures: number[] = [];

      // Un appel à blanc : la première requête paie l'ouverture des connexions
      // et la compilation des requêtes, qu'aucun utilisateur ne paie deux fois.
      await appeler(chemin);

      for (let index = 0; index < MESURES; index += 1) {
        const depart = performance.now();
        await appeler(chemin);
        mesures.push(performance.now() - depart);
      }

      const tries = [...mesures].sort((a, b) => a - b);
      const p95 = tries[Math.floor(tries.length * 0.95)] ?? tries[tries.length - 1] ?? 0;

      // `CA-7` — le message **nomme l'écran et la mesure** : « seuil dépassé »
      // ferait relancer la suite pour savoir lequel.
      const constat = `${ecran} — p95 ${p95.toFixed(0)} ms sur ${String(MESURES)} appels, effectif ${String(EFFECTIF)} (budget ${String(seuilMs)} ms)`;
      console.log(constat);
      // Jest n'attache pas de message à une assertion : l'échec est donc levé
      // explicitement, pour que le rapport nomme l'écran et le chiffre plutôt
      // que « expected 612 to be less than 500 ».
      if (p95 >= seuilMs) throw new Error(`Budget dépassé — ${constat}`);
      expect(p95).toBeLessThan(seuilMs);
    },
    180_000,
  );

  async function appeler(chemin: string): Promise<void> {
    await request(app.getHttpServer()).get(url(chemin)).set('Cookie', cookieSalarie).expect(200);
  }
});
