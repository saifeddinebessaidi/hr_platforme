import { Test } from '@nestjs/testing';
import {
  ERROR_CODES,
  MFA_SETUP_PATH,
  NAVIGATION,
  PERMISSIONS,
  ROLES,
  SCOPES,
  navigationPour,
  type ContexteUtilisateur,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { HierarchyService } from '../authz/hierarchy.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';

/**
 * Contexte de session et navigation dérivée (HRP-031).
 *
 * Le point que cette suite tient, et qu'aucun test d'interface ne pourrait
 * tenir : **le masquage est doublé d'un refus serveur**. Une entrée absente du
 * menu n'est pas seulement invisible, son endpoint répond 403 (`CA-4`). C'est
 * la seule des deux moitiés qui protège quelque chose.
 */
describe('Mon espace — contexte (HRP-031)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let salarie: string;
  let responsableRh: string;
  let managerRh: string;

  let cookieSalarie: string;
  let cookieRh: string;
  let cookieCumul: string;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  const contexte = async (cookieUtilise: string): Promise<ContexteUtilisateur> =>
    (await request(app.getHttpServer()).get(url('/moi/contexte')).set('Cookie', cookieUtilise))
      .body as ContexteUtilisateur;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    salarie = (
      await auth.createUser({ tenantId: TENANT_A, email: 'salarie@a.tn', password: MOT_DE_PASSE })
    ).id;
    responsableRh = (
      await auth.createUser({ tenantId: TENANT_A, email: 'rh@a.tn', password: MOT_DE_PASSE })
    ).id;
    managerRh = (
      await auth.createUser({ tenantId: TENANT_A, email: 'cumul@a.tn', password: MOT_DE_PASSE })
    ).id;

    const attributions = module.get(RoleAssignmentService);
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(responsableRh, ROLES.HR_MANAGER, SCOPES.ENTREPRISE);
      await attributions.assignSystemRole(managerRh, ROLES.HR_MANAGER, SCOPES.ENTREPRISE);
      await attributions.assignSystemRole(managerRh, ROLES.MANAGER, SCOPES.EQUIPE_DIRECTE);
    });

    cookieSalarie = await cookie(salarie);
    cookieRh = await cookie(responsableRh);
    cookieCumul = await cookie(managerRh);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Le contexte lui-même
  // -------------------------------------------------------------------------
  describe('GET /moi/contexte', () => {
    it('rend l’identité, les rôles, les permissions effectives et l’entreprise', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/moi/contexte'))
        .set('Cookie', cookieRh);

      expect(reponse.status).toBe(200);

      const corps = reponse.body as ContexteUtilisateur;
      expect(corps.userId).toBe(responsableRh);
      expect(corps.roles).toContain(ROLES.HR_MANAGER);
      expect(corps.entreprise).toEqual({
        id: TENANT_A,
        nom: 'Entreprise A',
        slug: 'entreprise-a',
      });
      expect(corps.mfaSetupRequired).toBe(false);
    });

    /**
     * La `Map` des droits effectifs se sérialise en `{}` si personne ne la
     * convertit : une panne silencieuse qui viderait tous les menus.
     */
    it('aplatit les droits effectifs en permission → portée', async () => {
      const corps = await contexte(cookieRh);

      expect(corps.permissions[PERMISSIONS.CONGES_POLITIQUE_CONFIGURER]).toBe(SCOPES.ENTREPRISE);
      expect(corps.permissions[PERMISSIONS.MOI_DOSSIER_CONSULTER]).toBe(SCOPES.PROPRE);
    });

    it('n’accepte aucun identifiant d’utilisateur en paramètre (HRP-068)', async () => {
      const corps = (
        await request(app.getHttpServer())
          .get(url(`/moi/contexte?userId=${salarie}`))
          .set('Cookie', cookieRh)
      ).body as ContexteUtilisateur;

      // Le paramètre est ignoré : c'est toujours son propre contexte.
      expect(corps.userId).toBe(responsableRh);
    });

    it('refuse un appel sans session', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/moi/contexte'));

      expect(reponse.status).toBe(401);
      expect(reponse.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it('interdit la mise en cache de la réponse', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/moi/contexte'))
        .set('Cookie', cookieRh);

      expect(reponse.headers['cache-control']).toContain('no-store');
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 et CA-3 — la navigation que le contexte produit
  // -------------------------------------------------------------------------
  describe('CA-2 — un employé sans autre rôle', () => {
    it('est envoyé sur Mon espace', async () => {
      expect((await contexte(cookieSalarie)).destination).toBe('/moi');
    });

    it('ne voit que les entrées auxquelles il a droit', async () => {
      const corps = await contexte(cookieSalarie);
      const vues = navigationPour(Object.keys(corps.permissions)).map((entree) => entree.id);

      expect(vues).toContain('monEspace');
      expect(vues).not.toContain('employes');
      expect(vues).not.toContain('journalAudit');
    });
  });

  describe('CA-3 — cumul Manager et Responsable RH', () => {
    it('voit l’union des deux jeux d’entrées, sans doublon', async () => {
      const [rh, cumul] = await Promise.all([contexte(cookieRh), contexte(cookieCumul)]);

      const idsRh = navigationPour(Object.keys(rh.permissions)).map((entree) => entree.id);
      const idsCumul = navigationPour(Object.keys(cumul.permissions)).map((entree) => entree.id);

      expect(new Set(idsCumul).size).toBe(idsCumul.length);
      for (const id of idsRh) {
        expect(idsCumul).toContain(id);
      }
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — le masquage est doublé d'un refus serveur
  // -------------------------------------------------------------------------
  describe('CA-4 — une entrée masquée est refusée par le serveur', () => {
    /**
     * Le journal d'audit est aujourd'hui la seule entrée de menu dont
     * l'endpoint existe. Elle suffit à éprouver la règle de bout en bout : le
     * salarié ne la voit pas, et l'appel direct répond 403, pas une page
     * vide.
     */
    it('refuse le journal d’audit au salarié, qui ne voit pas l’entrée', async () => {
      const corps = await contexte(cookieSalarie);
      const vues = navigationPour(Object.keys(corps.permissions)).map((entree) => entree.id);
      expect(vues).not.toContain('journalAudit');

      const reponse = await request(app.getHttpServer())
        .get(url('/audit'))
        .set('Cookie', cookieSalarie);

      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe(ERROR_CODES.FORBIDDEN);
    });

    it('l’accorde au responsable RH, qui voit l’entrée', async () => {
      const corps = await contexte(cookieRh);
      const vues = navigationPour(Object.keys(corps.permissions)).map((entree) => entree.id);
      expect(vues).toContain('journalAudit');

      const reponse = await request(app.getHttpServer()).get(url('/audit')).set('Cookie', cookieRh);

      expect(reponse.status).toBe(200);
    });

    /**
     * Le garde-fou structurel : chaque entrée s'adosse à une permission du
     * catalogue, donc à quelque chose que la garde sait refuser (`HRP-017`).
     * Une entrée adossée à une permission inventée serait invisible pour tout
     * le monde, ou pire, ouverte à tous — et personne ne s'en apercevrait.
     */
    it('adosse chaque entrée à une permission que la garde connaît', () => {
      const catalogue = new Set<string>(Object.values(PERMISSIONS));

      const orphelines = NAVIGATION.filter(
        (entree) => entree.permissionRequise !== null && !catalogue.has(entree.permissionRequise),
      ).map((entree) => entree.id);

      expect(orphelines).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Configuration MFA imposée
  // -------------------------------------------------------------------------
  it('reste joignable pendant la configuration de second facteur imposée', async () => {
    // La contrainte est portée par la **session** (`HRP-015`, CA-5), pas
    // recalculée à chaque requête : on ouvre donc une session contrainte,
    // comme le fait la connexion d'un compte dont l'entreprise impose le
    // second facteur.
    const session = await auth.ouvrirSession(responsableRh, { mfaSetupRequired: true });
    const contraint = `hrp_session=${session.token}`;
    const reponse = await request(app.getHttpServer())
      .get(url('/moi/contexte'))
      .set('Cookie', contraint);

    expect(reponse.status).toBe(200);
    const corps = reponse.body as ContexteUtilisateur;
    expect(corps.mfaSetupRequired).toBe(true);
    // Une session contrainte n'a qu'un endroit où aller.
    expect(corps.destination).toBe(MFA_SETUP_PATH);
  });
});
