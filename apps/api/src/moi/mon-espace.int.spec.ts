import { Test, type TestingModule } from '@nestjs/testing';
import { ROLES, type MonEspace } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant } from '../common/tenant/tenant-context';
import { DemandeCongesService } from '../conges/demande.service';
import { SoldeCongesService } from '../conges/solde.service';
import { DocumentsService } from '../documents/documents.service';
import { EntretienService } from '../performance/entretien.service';
import { PrismaService } from '../prisma/prisma.service';
import { MonEspaceService } from './mon-espace.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Mon espace — `EMP-ESP-001` (HRP-069, `CA-ESP-01`, `TST-001`).
 *
 * Six choses s'y vérifient :
 *
 *  • l'écran arrive **en un appel** et porte les quatre zones de `CA-ESP-01` ;
 *  • l'équipe compte le manager et les collègues (`CA-1`, `TST-001`) ;
 *  • sans manager, la carte **montre le département** (`CA-2`) ;
 *  • les demandes en cours portent statut et date (`CA-3`) ;
 *  • un dossier en pré-intégration a ses **actions fermées avec une raison**
 *    (`CA-4`) ;
 *  • un manager y accède aussi (`CA-7`), et aucun identifiant n'est accepté.
 */
describe('Mon espace — EMP-ESP-001', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let moduleDeTest: TestingModule;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie = '';
  let cookieManager = '';
  let cookieSolitaire = '';
  let cookieNouveau = '';
  let compteSalarie = '';
  let dossierSalarie = '';
  let dossierManager = '';
  let dossierSolitaire = '';
  let typeCp = '';

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    moduleDeTest = module;

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const creer = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    compteSalarie = await creer('salarie@a.tn');
    const compteManager = await creer('manager@a.tn');
    const compteSolitaire = await creer('solitaire@a.tn');
    const compteNouveau = await creer('nouveau@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);
      await attributions.assignSystemRole(compteSolitaire, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteNouveau, ROLES.EMPLOYEE);

      const calendrier = await prisma.db.holidayCalendar.create({
        data: { tenantId: TENANT_A, code: 'TN', name: 'Tunisie', country: 'TN' },
        select: { id: true },
      });
      await prisma.db.holiday.create({
        data: {
          tenantId: TENANT_A,
          calendarId: calendrier.id,
          date: new Date(`${moisCourant()}-15T00:00:00.000Z`),
          label: 'Fête de la République',
        },
      });

      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Tunis',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
          holidayCalendarId: calendrier.id,
        },
        select: { id: true },
      });
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
        select: { id: true },
      });

      typeCp = (
        await prisma.db.leaveType.create({
          data: { tenantId: TENANT_A, code: 'CP', name: 'Congé payé', color: '#2e7d32' },
          select: { id: true },
        })
      ).id;

      const dossier = async (
        matricule: string,
        options: { userId?: string; statut?: string } = {},
      ) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: site.id,
              departmentId: departement.id,
              status: (options.statut ?? 'ACTIVE') as never,
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...(options.userId ? { userId: options.userId } : {}),
            },
            select: { id: true },
          })
        ).id;

      dossierManager = await dossier('A-000', { userId: compteManager });
      dossierSalarie = await dossier('A-001', { userId: compteSalarie });
      dossierSolitaire = await dossier('A-100', { userId: compteSolitaire });
      await dossier('A-200', { userId: compteNouveau, statut: 'PRE_ONBOARDING' });

      // `CA-1` — cinq collaborateurs, plus le manager : six personnes.
      const collaborateurs = [dossierSalarie];
      for (const matricule of ['A-002', 'A-003', 'A-004', 'A-005']) {
        collaborateurs.push(await dossier(matricule));
      }
      await prisma.db.employee.updateMany({
        where: { id: { in: collaborateurs } },
        data: { managerId: dossierManager },
      });

      await prisma.db.leaveBalanceMovement.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierSalarie,
          leaveTypeId: typeCp,
          nature: 'ACQUISITION',
          quantityHalfDays: 40,
          effectiveOn: new Date('2026-01-01T00:00:00.000Z'),
          period: '2026',
        },
      });
    });

    cookieSalarie = await cookie(compteSalarie);
    cookieManager = await cookie(compteManager);
    cookieSolitaire = await cookie(compteSolitaire);
    cookieNouveau = await cookie(compteNouveau);
  });

  afterAll(async () => {
    await viderLeJournalDAudit(prisma);
    await resetDatabase(prisma);
    await app.close();
  });

  const espace = async (cookieAppelant: string, attendu = 200): Promise<MonEspace> =>
    (
      await request(app.getHttpServer())
        .get(url('/moi/espace'))
        .set('Cookie', cookieAppelant)
        .expect(attendu)
    ).body as MonEspace;

  // -------------------------------------------------------------------------
  // CA-1 — TST-001
  // -------------------------------------------------------------------------

  it('rend les quatre zones en un seul appel — CA-1, CA-ESP-01, TST-001', async () => {
    const mien = await espace(cookieSalarie);

    // Mes informations.
    expect(mien.informations.matricule).toBe('A-001');
    expect(mien.informations.departement).toBe('Produit');
    expect(mien.informations.site).toBe('Tunis');

    // Mon équipe : six personnes, dont le manager.
    expect(mien.equipe.etat).toBe('ok');
    const equipe = mien.equipe.etat === 'ok' ? mien.equipe.valeur : null;
    expect(equipe?.manager?.employeId).toBe(dossierManager);
    expect(equipe?.manager?.estManager).toBe(true);
    expect((equipe?.collegues.length ?? 0) + 1).toBe(6);

    // Mon calendrier, et mon solde par type.
    expect(mien.calendrier.etat).toBe('ok');
    expect(mien.soldes.etat).toBe('ok');
    const soldes = mien.soldes.etat === 'ok' ? mien.soldes.valeur : [];
    expect(soldes.map((solde) => solde.typeCongeCode)).toEqual(['CP']);
    expect(soldes[0]?.disponibleDemiJournees).toBe(40);
  });

  it('montre les jours fériés du site sur le mois en cours', async () => {
    const mien = await espace(cookieSalarie);
    const calendrier = mien.calendrier.etat === 'ok' ? mien.calendrier.valeur : null;

    expect(calendrier?.mois).toBe(moisCourant());
    expect(calendrier?.joursFeries.map((ferie) => ferie.libelle)).toContain(
      'Fête de la République',
    );
  });

  // -------------------------------------------------------------------------
  // CA-2 — sans manager
  // -------------------------------------------------------------------------

  it('montre le département plutôt qu’une carte vide sans manager — CA-2', async () => {
    const mien = await espace(cookieSolitaire);
    const equipe = mien.equipe.etat === 'ok' ? mien.equipe.valeur : null;

    // Ni erreur, ni carte muette : le département est l'autre rattachement.
    expect(mien.equipe.etat).toBe('ok');
    expect(equipe?.manager).toBeNull();
    expect(equipe?.collegues).toEqual([]);
    expect(equipe?.departement).toBe('Produit');
  });

  // -------------------------------------------------------------------------
  // CA-3 — mes demandes en cours
  // -------------------------------------------------------------------------

  it('liste les demandes en cours avec leur statut et leur date — CA-3', async () => {
    await request(app.getHttpServer())
      .post(url('/conges/demandes'))
      .set('Cookie', cookieSalarie)
      .send({ typeCongeId: typeCp, debut: '2027-06-07', fin: '2027-06-08' })
      .expect(201);

    const mien = await espace(cookieSalarie);
    const demandes = mien.demandes.etat === 'ok' ? mien.demandes.valeur : [];

    expect(demandes).toHaveLength(1);
    expect(demandes[0]?.statut).toBe('EN_ATTENTE');
    expect(demandes[0]?.soumiseLe).toBeTruthy();
  });

  // -------------------------------------------------------------------------
  // CA-4 — pré-intégration
  // -------------------------------------------------------------------------

  it('ferme les actions de congé en pré-intégration, avec une raison — CA-4', async () => {
    const mien = await espace(cookieNouveau);

    // L'écran s'ouvre : `CA-4` demande l'accès, pas le refus.
    expect(mien.informations.matricule).toBe('A-200');
    expect(mien.actions.congePossible).toBe(false);
    // Une raison, pas un bouton grisé muet.
    expect(mien.actions.raison).toBe('PRE_INTEGRATION');
  });

  it('laisse les actions ouvertes à un dossier actif', async () => {
    const mien = await espace(cookieSalarie);
    expect(mien.actions).toEqual({ congePossible: true, raison: null });
  });

  // -------------------------------------------------------------------------
  // CA-7, RG-SEC-02
  // -------------------------------------------------------------------------

  it('s’ouvre aussi à un manager — CA-7', async () => {
    // Le rôle Employé implicite : un manager a lui aussi un espace.
    const mien = await espace(cookieManager);
    expect(mien.informations.matricule).toBe('A-000');
  });

  it('n’accepte aucun identifiant d’employé — RG-SEC-02', async () => {
    await request(app.getHttpServer())
      .get(url(`/moi/espace?employeId=${dossierManager}`))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  // -------------------------------------------------------------------------
  // Performance — NFR-PER-01, pas de N+1 sur l'équipe
  // -------------------------------------------------------------------------

  it('n’émet pas une requête par collègue — CA-1, spécification', async () => {
    /*
     * Le N+1 que la spécification nomme ne pouvait naître qu'à un endroit :
     * l'équipe. On **compte** plutôt que de raisonner (`HRP-053`, même
     * méthode et même mandataire), et on compare deux populations — une
     * équipe de six et un dossier seul. Si le nombre d'appels suivait
     * l'effectif, l'écart se verrait ici.
     *
     * Le compteur ne voit que les requêtes de **ce** service : celles des
     * soldes, des demandes et des documents passent par leurs propres
     * instances. C'est exactement ce qu'on veut mesurer — eux ont leurs
     * tickets et leurs tests, l'assemblage est à nous.
     */
    const avecEquipe = await compterLesRequetes(dossierSalarie);
    const sansEquipe = await compterLesRequetes(dossierSolitaire);

    // Borne basse : un compteur qui ne compte rien validerait le test.
    expect(sansEquipe).toBeGreaterThan(2);
    // Une équipe de six ne coûte pas cinq requêtes de plus.
    expect(avecEquipe - sansEquipe).toBeLessThanOrEqual(1);
  });

  /**
   * Compte les requêtes Prisma émises par l'agrégat pour un dossier.
   *
   * Le mandataire est posé sur une **instance neuve** du service plutôt que
   * sur le client global : redéfinir `prisma.db` casserait les internes du
   * client, que d'autres services tiennent déjà. Même technique qu'en
   * `HRP-053`.
   */
  async function compterLesRequetes(employeId: string): Promise<number> {
    let appels = 0;
    const reel = prisma.db as unknown as Record<string, unknown>;

    const mandataire = new Proxy(reel, {
      get(cible, propriete, recepteur) {
        const valeur = Reflect.get(cible, propriete, recepteur) as unknown;

        if (valeur !== null && typeof valeur === 'object') {
          return new Proxy(valeur, {
            get(delegue, operation, recepteurDelegue) {
              const methode = Reflect.get(delegue, operation, recepteurDelegue) as unknown;
              if (typeof methode !== 'function') return methode;
              return (...args: unknown[]) => {
                appels += 1;
                return (methode as (...a: unknown[]) => unknown).apply(delegue, args);
              };
            },
          });
        }

        return valeur;
      },
    });

    const service = new MonEspaceService(
      { db: mandataire } as unknown as PrismaService,
      moduleDeTest.get(SoldeCongesService),
      moduleDeTest.get(DemandeCongesService),
      moduleDeTest.get(DocumentsService),
      moduleDeTest.get(EntretienService),
    );

    await runWithTenant(TENANT_A, () =>
      service.espace(employeId, { tous: false, equipe: false, userId: compteSalarie }),
    );
    return appels;
  }

  /** Le mois courant, en `AAAA-MM`. */
  function moisCourant(): string {
    return new Date().toISOString().slice(0, 7);
  }
});
