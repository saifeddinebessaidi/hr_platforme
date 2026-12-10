import { Test } from '@nestjs/testing';
import { REFUS_MODELE, ROLES, type ModeleFiche } from '@hrp/shared';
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
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Endpoints des grilles d'évaluation (HRP-077, `CA-6`).
 *
 * Ce qui s'y vérifie n'est pas la règle métier — `HRP-075` et `HRP-076` s'en
 * chargent — mais **qui a le droit de quoi** : un manager relit la grille
 * sur laquelle il évalue, un salarié n'y a pas accès, et seul le
 * configurateur écrit. « Masquer n'est jamais protéger » (`HRP-031`) : ce
 * sont ces appels directs qui comptent, pas les boutons de l'écran.
 */
describe('Grilles d’évaluation — endpoints', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh = '';
  let cookieManager = '';
  let cookieSalarie = '';
  let modeleId = '';

  const criteres = (poids: readonly number[]) =>
    poids.map((ponderation, index) => ({
      libelle: `Critère ${String(index)}`,
      ponderation,
      ordre: index,
      obligatoire: true,
    }));

  const corpsModele = (nom = 'Entretien annuel') => ({
    nom,
    echelle: { minimum: 1, maximum: 5, pas: 'ENTIER' },
    criteres: criteres([4000, 2500, 2000, 1500]),
  });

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

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    const rh = await compte('rh@a.tn');
    const manager = await compte('manager@a.tn');
    const salarie = await compte('salarie@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(manager, ROLES.MANAGER);
      await attributions.assignSystemRole(salarie, ROLES.EMPLOYEE);
    });

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieManager = await cookie(manager);
    cookieSalarie = await cookie(salarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.evaluation.deleteMany({});
      await prisma.db.evaluationCampaign.deleteMany({});
      await prisma.db.evaluationCriterion.deleteMany({});
      const tous = await prisma.db.evaluationTemplate.findMany({
        select: { id: true },
        orderBy: { version: 'desc' },
      });
      for (const modele of tous) {
        await prisma.db.evaluationTemplate.delete({ where: { id: modele.id } });
      }
    });

    modeleId = (
      (
        await request(app.getHttpServer())
          .post(url('/performance/modeles'))
          .set('Cookie', cookieRh)
          .send(corpsModele())
          .expect(201)
      ).body as ModeleFiche
    ).id;
  });

  // -------------------------------------------------------------------------
  // Lecture — CA-6
  // -------------------------------------------------------------------------

  it('ouvre la lecture au responsable RH et au manager', async () => {
    for (const cookie of [cookieRh, cookieManager]) {
      const reponse = await request(app.getHttpServer())
        .get(url('/performance/modeles'))
        .set('Cookie', cookie)
        .expect(200);

      expect((reponse.body as ModeleFiche[]).map((modele) => modele.id)).toEqual([modeleId]);
    }
  });

  it('refuse la lecture au salarié', async () => {
    // Un salarié n'évalue personne : la grille ne le concerne pas tant que
    // son évaluation n'existe pas (`HRP-082`).
    await request(app.getHttpServer())
      .get(url('/performance/modeles'))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  // -------------------------------------------------------------------------
  // Écriture — CA-6
  // -------------------------------------------------------------------------

  it('refuse toute écriture au manager, qui ne fait que lire — CA-6', async () => {
    const serveur = app.getHttpServer();

    await request(serveur)
      .post(url('/performance/modeles'))
      .set('Cookie', cookieManager)
      .send(corpsModele('Ma grille à moi'))
      .expect(403);

    await request(serveur)
      .patch(url(`/performance/modeles/${modeleId}`))
      .set('Cookie', cookieManager)
      .send({ nom: 'Renommée' })
      .expect(403);

    await request(serveur)
      .post(url(`/performance/modeles/${modeleId}/publier`))
      .set('Cookie', cookieManager)
      .expect(403);

    await request(serveur)
      .post(url(`/performance/modeles/${modeleId}/versions`))
      .set('Cookie', cookieManager)
      .expect(403);

    await request(serveur)
      .post(url(`/performance/modeles/${modeleId}/dupliquer`))
      .set('Cookie', cookieManager)
      .send({ nom: 'Copie' })
      .expect(403);
  });

  it('laisse le responsable RH publier', async () => {
    const reponse = await request(app.getHttpServer())
      .post(url(`/performance/modeles/${modeleId}/publier`))
      .set('Cookie', cookieRh)
      .expect(201);

    expect((reponse.body as ModeleFiche).statut).toBe('PUBLIE');
  });

  // -------------------------------------------------------------------------
  // Les gestes de l'écran
  // -------------------------------------------------------------------------

  it('duplique en exigeant un nom — CA-7', async () => {
    // Sans nom exigé, « Entretien annuel (copie) » se retrouve en production
    // six mois plus tard.
    await request(app.getHttpServer())
      .post(url(`/performance/modeles/${modeleId}/dupliquer`))
      .set('Cookie', cookieRh)
      .send({})
      .expect(422);

    const copie = await request(app.getHttpServer())
      .post(url(`/performance/modeles/${modeleId}/dupliquer`))
      .set('Cookie', cookieRh)
      .send({ nom: 'Période d’essai' })
      .expect(201);

    expect((copie.body as ModeleFiche).nom).toBe('Période d’essai');
    expect((copie.body as ModeleFiche).statut).toBe('BROUILLON');
  });

  it('conserve l’ordre des critères tel qu’il est envoyé — CA-5', async () => {
    const reponse = await request(app.getHttpServer())
      .patch(url(`/performance/modeles/${modeleId}`))
      .set('Cookie', cookieRh)
      .send({
        criteres: [
          { libelle: 'Autonomie', ponderation: 3000, ordre: 0, obligatoire: true },
          { libelle: 'Qualité', ponderation: 7000, ordre: 1, obligatoire: true },
        ],
      })
      .expect(200);

    expect((reponse.body as ModeleFiche).criteres.map((critere) => critere.libelle)).toEqual([
      'Autonomie',
      'Qualité',
    ]);
  });

  it('refuse un identifiant inconnu par un 404', async () => {
    await request(app.getHttpServer())
      .get(url('/performance/modeles/01930000-0000-7000-8000-0000000000ff'))
      .set('Cookie', cookieRh)
      .expect(404);
  });
  // -------------------------------------------------------------------------
  // HRP-080 — RG-EVA-03 : la grille se verrouille dès qu'une campagne s'en sert
  // -------------------------------------------------------------------------

  describe('verrou d’une grille en service — RG-EVA-03', () => {
    /** Publie la grille, lui attache une campagne et la met dans ce statut. */
    const campagneSur = async (modele: string, statut: string, nom: string): Promise<string> => {
      // Publier est idempotent du point de vue du test : la seconde campagne
      // s'attache à une grille déjà publiée.
      await request(app.getHttpServer())
        .post(url(`/performance/modeles/${modele}/publier`))
        .set('Cookie', cookieRh);

      const campagne = (
        await request(app.getHttpServer())
          .post(url('/performance/campagnes'))
          .set('Cookie', cookieRh)
          .send({
            nom,
            modeleId: modele,
            periodeDebut: '2027-01-01',
            periodeFin: '2027-12-31',
            ouvertureLe: '2028-01-05',
            clotureLe: '2028-01-31',
            criteres: {},
          })
          .expect(201)
      ).body as { id: string };

      if (statut !== 'DRAFT') {
        await runWithoutTenant('mise en statut (test)', () =>
          prisma.db.evaluationCampaign.update({
            where: { id: campagne.id },
            data: {
              status: statut as never,
              launchedAt: new Date(),
              ...(statut === 'CLOSED' ? { closedAt: new Date() } : {}),
            },
          }),
        );
      }
      return campagne.id;
    };

    const tenterDeModifier = () =>
      request(app.getHttpServer())
        .patch(url(`/performance/modeles/${modeleId}`))
        .set('Cookie', cookieRh)
        .send({ criteres: criteres([10_000]) });

    it('refuse par appel direct, en nommant la campagne — CA-1, CA-2, CA-6', async () => {
      await campagneSur(modeleId, 'LAUNCHED', 'Entretiens 2027');

      const reponse = await tenterDeModifier().expect(409);

      expect(reponse.body).toMatchObject({
        details: [
          {
            rule: REFUS_MODELE.MODELE_UTILISE,
            params: { campagnes: 'Entretiens 2027', nombre: 1 },
          },
        ],
      });
    });

    it('nomme **toutes** les campagnes bloquantes', async () => {
      await campagneSur(modeleId, 'LAUNCHED', 'Entretiens 2027');
      await campagneSur(modeleId, 'CLOSED', 'Bilan 2026');

      const reponse = await tenterDeModifier().expect(409);
      const details = (reponse.body as { details: { params: { campagnes: string } }[] }).details;

      // Triées par nom : un ordre d'insertion aurait suivi le hasard des
      // créations.
      expect(details[0]?.params.campagnes).toBe('Bilan 2026, Entretiens 2027');
    });

    it('verrouille aussi sous une campagne clôturée — CA-4', async () => {
      await campagneSur(modeleId, 'CLOSED', 'Bilan 2026');
      await tenterDeModifier().expect(409);
    });

    it('laisse modifier sous une campagne en brouillon — CA-5', async () => {
      await campagneSur(modeleId, 'DRAFT', 'Brouillon 2028');
      await tenterDeModifier().expect(200);
    });

    it('verrouille aussi l’échelle, pas seulement les critères — CA-1', async () => {
      await campagneSur(modeleId, 'LAUNCHED', 'Entretiens 2027');

      await request(app.getHttpServer())
        .patch(url(`/performance/modeles/${modeleId}`))
        .set('Cookie', cookieRh)
        .send({ echelle: { minimum: 1, maximum: 10, pas: 'ENTIER' } })
        .expect(409);
    });

    it('porte les campagnes bloquantes sur la fiche, avant toute tentative', async () => {
      await campagneSur(modeleId, 'LAUNCHED', 'Entretiens 2027');

      const fiche = (
        await request(app.getHttpServer())
          .get(url(`/performance/modeles/${modeleId}`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as ModeleFiche;

      expect(fiche.utilise).toBe(true);
      expect(fiche.campagnesBloquantes).toEqual([
        { id: expect.any(String), nom: 'Entretiens 2027', statut: 'LANCEE' },
      ]);
    });

    it('la nouvelle version est libre et n’affecte pas la campagne en cours — CA-3', async () => {
      const campagneId = await campagneSur(modeleId, 'LAUNCHED', 'Entretiens 2027');

      const version = (
        await request(app.getHttpServer())
          .post(url(`/performance/modeles/${modeleId}/versions`))
          .set('Cookie', cookieRh)
          .expect(201)
      ).body as ModeleFiche;

      expect(version.utilise).toBe(false);
      expect(version.campagnesBloquantes).toEqual([]);

      await request(app.getHttpServer())
        .patch(url(`/performance/modeles/${version.id}`))
        .set('Cookie', cookieRh)
        .send({ criteres: criteres([10_000]) })
        .expect(200);

      // La campagne en cours pointe toujours sur la version d'origine.
      const campagne = await runWithoutTenant('lecture (test)', () =>
        prisma.db.evaluationCampaign.findUnique({
          where: { id: campagneId },
          select: { templateId: true },
        }),
      );
      expect(campagne?.templateId).toBe(modeleId);
    });

    it('consigne la tentative refusée', async () => {
      await campagneSur(modeleId, 'LAUNCHED', 'Entretiens 2027');
      await tenterDeModifier().expect(409);

      const entrees = await runWithoutTenant('lecture du journal (test)', () =>
        prisma.db.journalAudit.findMany({
          where: {
            resourceType: AUDIT_RESOURCES.MODELE_EVALUATION,
            action: AUDIT_ACTIONS.MODIFICATION_REFUSEE,
            resourceId: modeleId,
          },
        }),
      );

      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.after).toMatchObject({
        refus: REFUS_MODELE.MODELE_UTILISE,
        campagnes: ['Entretiens 2027'],
      });
      // Rien n'a été écrit : une entrée « modifié » devant une écriture qui
      // n'a pas eu lieu ferait croire à un geste.
      expect(entrees[0]?.before).toBeNull();
    });
  });
});
