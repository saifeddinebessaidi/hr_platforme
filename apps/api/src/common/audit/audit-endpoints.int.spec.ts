import { Test } from '@nestjs/testing';
import { ERROR_CODES, ROLES, SCOPES, VALEUR_AUDIT_MASQUEE } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { AuthService } from '../../auth/auth.service';
import { PermissionCatalogService } from '../../authz/permission-catalog.service';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { RolesService } from '../../authz/roles.service';
import { API_PREFIX } from '../api.constants';
import { PrismaService } from '../../prisma/prisma.service';
import { runWithTenant, runWithoutTenant } from '../tenant/tenant-context';
import { TENANT_A, resetDatabase, seedTenants } from '../../../test/db';
import { AUDIT_ACTIONS } from './audit-entry';
import { AuditService } from './audit.service';

/**
 * Journal d'audit, de bout en bout (HRP-027).
 *
 * L'application est montée telle qu'elle tourne — garde d'autorisation
 * comprise — et interrogée par HTTP : ce qui est vérifié ici est ce que
 * reçoit un navigateur.
 */
describe('Journal d’audit — API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let audit: AuditService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let auditeur: string;
  let auditeurRestreint: string;
  let manager: string;
  let responsableRh: string;

  let cookieAuditeur: string;
  let cookieRestreint: string;
  let cookieManager: string;
  let cookieRh: string;

  const viderLeJournal = () =>
    prisma.db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL hrp.audit_purge = 'on'");
      await tx.$executeRawUnsafe('DELETE FROM "journal_audit"');
    });

  /** Une modification de salaire, consignée avec sa valeur sensible. */
  const consignerSalaire = (acteur: string) =>
    runWithTenant(
      TENANT_A,
      () =>
        audit.consigner({
          resourceType: 'employe',
          resourceId: 'emp-42',
          action: AUDIT_ACTIONS.MODIFIER,
          before: { poste: 'Développeuse', salaire: 2400 },
          after: { poste: 'Développeuse senior', salaire: 2900 },
          sensitiveFields: ['salaire'],
        }),
      { userId: acteur },
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    audit = module.get(AuditService);
    const auth = module.get(AuthService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const creer = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    auditeur = await creer('auditeur@a.tn');
    auditeurRestreint = await creer('auditeur-dept@a.tn');
    manager = await creer('manager@a.tn');
    responsableRh = await creer('rh@a.tn');

    const attributions = module.get(RoleAssignmentService);
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(auditeur, ROLES.AUDITOR, SCOPES.ENTREPRISE);
      await attributions.assignSystemRole(
        auditeurRestreint,
        ROLES.AUDITOR,
        SCOPES.DEPARTEMENT,
        '01930000-0000-7000-8000-00000000d001',
      );
      await attributions.assignSystemRole(manager, ROLES.MANAGER, SCOPES.EQUIPE_DIRECTE);
      await attributions.assignSystemRole(responsableRh, ROLES.HR_MANAGER, SCOPES.ENTREPRISE);
    });

    const cookie = async (userId: string) =>
      `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

    cookieAuditeur = await cookie(auditeur);
    cookieRestreint = await cookie(auditeurRestreint);
    cookieManager = await cookie(manager);
    cookieRh = await cookie(responsableRh);
  });

  beforeEach(async () => {
    await runWithoutTenant('nettoyage', () => viderLeJournal());
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // ---------------------------------------------------------------------------
  // Autorisation
  // ---------------------------------------------------------------------------

  describe('autorisation', () => {
    it('refuse un rôle qui ne détient pas la permission — 403', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/audit'))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe(ERROR_CODES.FORBIDDEN);
    });

    it('refuse un appel sans session — 401', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/audit'));

      expect(reponse.status).toBe(401);
    });

    it('accepte l’auditeur et le responsable RH', async () => {
      await expect(
        request(app.getHttpServer()).get(url('/audit')).set('Cookie', cookieAuditeur),
      ).resolves.toMatchObject({ status: 200 });
      await expect(
        request(app.getHttpServer()).get(url('/audit')).set('Cookie', cookieRh),
      ).resolves.toMatchObject({ status: 200 });
    });

    it('refuse un corps de requête invalide — 422', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/audit?pageSize=10000'))
        .set('Cookie', cookieAuditeur);

      expect(reponse.status).toBe(422);
    });
  });

  describe('valeurs des filtres', () => {
    it('refuse un rôle qui ne lit pas le journal — 403', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/audit/filtres'))
        .set('Cookie', cookieManager);
      expect(reponse.status).toBe(403);
    });

    it('rend les auteurs nommés, les types et les actions du journal', async () => {
      await consignerSalaire(manager);
      await runWithTenant(
        TENANT_A,
        () => audit.consigner({ resourceType: 'role', action: AUDIT_ACTIONS.CREER }),
        { userId: auditeurRestreint },
      );

      const { body } = await request(app.getHttpServer())
        .get(url('/audit/filtres'))
        .set('Cookie', cookieAuditeur);

      expect(body.acteurs).toEqual([
        { id: auditeurRestreint, nom: 'auditeur-dept@a.tn' },
        { id: manager, nom: 'manager@a.tn' },
      ]);
      expect(body.typesRessource).toEqual(expect.arrayContaining(['employe', 'role']));
      expect(body.actions).toEqual(expect.arrayContaining(['creer', 'modifier']));
    });

    it('n’annonce pas les autres auteurs à une portée restreinte', async () => {
      await consignerSalaire(manager);

      const { body } = await request(app.getHttpServer())
        .get(url('/audit/filtres'))
        .set('Cookie', cookieRestreint);

      expect(body.acteurs).not.toContainEqual(expect.objectContaining({ id: manager }));
    });
  });

  // ---------------------------------------------------------------------------
  // CA-1 — filtres combinés
  // ---------------------------------------------------------------------------

  describe('CA-1 — filtres et compteur', () => {
    beforeEach(async () => {
      await runWithTenant(
        TENANT_A,
        async () => {
          await audit.consigner({
            resourceType: 'role',
            resourceId: 'r-1',
            action: AUDIT_ACTIONS.MODIFIER,
          });
          await audit.consigner({
            resourceType: 'employe',
            resourceId: 'e-1',
            action: AUDIT_ACTIONS.CREER,
          });
        },
        { userId: responsableRh },
      );
      await runWithTenant(
        TENANT_A,
        () => audit.consigner({ resourceType: 'employe', action: AUDIT_ACTIONS.EXPORTER }),
        { userId: manager },
      );
    });

    const lister = (parametres = '') =>
      request(app.getHttpServer())
        .get(url(`/audit${parametres}`))
        .set('Cookie', cookieAuditeur);

    it('rend les entrées du plus récent au plus ancien', async () => {
      const { body } = await lister();

      // La consultation elle-même s'ajoutant au journal, on s'en tient à
      // l'ordre et à la présence des trois actes consignés.
      expect(body.items[0].occurredAt >= body.items[1].occurredAt).toBe(true);
      expect(body.total).toBeGreaterThanOrEqual(3);
    });

    it('filtre par type de ressource, et le compteur suit', async () => {
      const { body } = await lister('?typeRessource=employe');

      expect(body.total).toBe(2);
      expect(
        body.items.every((item: { resourceType: string }) => item.resourceType === 'employe'),
      ).toBe(true);
    });

    it('combine ressource, action et acteur', async () => {
      const { body } = await lister(`?typeRessource=employe&action=creer&acteur=${responsableRh}`);

      expect(body.total).toBe(1);
      expect(body.items[0].resourceId).toBe('e-1');
    });

    it('filtre par période, borne haute exclue', async () => {
      const futur = new Date(Date.now() + 86_400_000).toISOString();
      const passe = new Date(Date.now() - 86_400_000).toISOString();

      const { body: vide } = await lister(`?jusqua=${passe}`);
      const { body: plein } = await lister(`?depuis=${passe}&jusqua=${futur}`);

      expect(vide.total).toBe(0);
      expect(plein.total).toBeGreaterThanOrEqual(3);
    });

    it('pagine', async () => {
      const { body } = await lister('?page=1&pageSize=2');

      expect(body.items).toHaveLength(2);
      expect(body.pageSize).toBe(2);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-3 — portée
  // ---------------------------------------------------------------------------

  describe('CA-3 — périmètre du lecteur', () => {
    it('l’auditeur d’entreprise voit les actes de tous', async () => {
      await consignerSalaire(responsableRh);

      const { body } = await request(app.getHttpServer())
        .get(url('/audit?typeRessource=employe'))
        .set('Cookie', cookieAuditeur);

      expect(body.total).toBe(1);
    });

    it('l’auditeur à portée restreinte ne voit pas les actes des autres', async () => {
      await consignerSalaire(responsableRh);

      const { body } = await request(app.getHttpServer())
        .get(url('/audit?typeRessource=employe'))
        .set('Cookie', cookieRestreint);

      expect(body.total).toBe(0);
    });

    it('ne voit pas les événements de plateforme, qui n’appartiennent à aucune entreprise', async () => {
      await runWithTenant(TENANT_A, () =>
        audit.consignerDetache({
          resourceType: 'authentification',
          action: 'auth.login.failed',
          tenantId: null,
        }),
      );

      const { body } = await request(app.getHttpServer())
        .get(url('/audit?typeRessource=authentification'))
        .set('Cookie', cookieAuditeur);

      expect(body.total).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-4 — champs sensibles
  // ---------------------------------------------------------------------------

  describe('CA-4 — valeur sensible masquée, changement visible', () => {
    beforeEach(async () => {
      await consignerSalaire(responsableRh);
    });

    const premiere = async (cookie: string) => {
      const { body } = await request(app.getHttpServer())
        .get(url('/audit?typeRessource=employe'))
        .set('Cookie', cookie);
      return body.items[0];
    };

    it('masque la valeur pour qui n’a pas la permission sur le champ', async () => {
      const entree = await premiere(cookieAuditeur);

      expect(entree.after.salaire).toBe(VALEUR_AUDIT_MASQUEE);
      expect(entree.before.salaire).toBe(VALEUR_AUDIT_MASQUEE);
      // La clé reste là : le fait que le salaire ait changé est lisible.
      expect(entree.sensitiveFields).toEqual(['salaire']);
      expect(entree.after.poste).toBe('Développeuse senior');
    });
  });

  // ---------------------------------------------------------------------------
  // La consultation est elle-même auditée
  // ---------------------------------------------------------------------------

  it('consigne la consultation du journal', async () => {
    await request(app.getHttpServer())
      .get(url('/audit?typeRessource=role'))
      .set('Cookie', cookieAuditeur);

    // L'écriture est détachée de la réponse : on attend qu'elle paraisse.
    await attendre(
      async () =>
        (
          await runWithoutTenant('contrôle', () =>
            prisma.db.journalAudit.findMany({ where: { resourceType: 'journal_audit' } }),
          )
        ).length > 0,
    );

    const [consultation] = await runWithoutTenant('contrôle', () =>
      prisma.db.journalAudit.findMany({ where: { resourceType: 'journal_audit' } }),
    );

    expect(consultation).toMatchObject({
      tenantId: TENANT_A,
      actorUserId: auditeur,
      action: AUDIT_ACTIONS.CONSULTER,
    });
    expect((consultation?.after as { filtres: string[] }).filtres).toContain('typeRessource');
  });

  // ---------------------------------------------------------------------------
  // CA-5 — volume
  // ---------------------------------------------------------------------------

  it('rend la première page de 100 000 entrées en moins d’une seconde (CA-5)', async () => {
    await runWithoutTenant('volume de test', () =>
      prisma.db.$executeRawUnsafe(
        `INSERT INTO "journal_audit" (id, tenant_id, occurred_at, actor_user_id, actor_roles,
           resource_type, resource_id, action, sensitive_fields)
         SELECT gen_random_uuid(), $1::uuid, now() - (n || ' seconds')::interval, $2::uuid,
                ARRAY['auditor'], 'employe', 'emp-' || n, 'modifier', ARRAY[]::text[]
         FROM generate_series(1, 100000) AS n`,
        TENANT_A,
        responsableRh,
      ),
    );

    const debut = Date.now();
    const { body, status } = await request(app.getHttpServer())
      .get(url('/audit?pageSize=25'))
      .set('Cookie', cookieAuditeur);
    const duree = Date.now() - debut;

    expect(status).toBe(200);
    expect(body.items).toHaveLength(25);
    expect(body.total).toBeGreaterThanOrEqual(100_000);
    expect(duree).toBeLessThan(1000);
  }, 120_000);
});

/** Attend qu'une condition devienne vraie, sans dormir inutilement. */
async function attendre(condition: () => Promise<boolean>, limiteMs = 2000): Promise<void> {
  const fin = Date.now() + limiteMs;
  while (Date.now() < fin) {
    if (await condition()) return;
    await new Promise((resoudre) => setTimeout(resoudre, 20));
  }
  throw new Error('Condition non remplie dans le délai imparti.');
}
