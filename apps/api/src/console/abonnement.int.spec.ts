import { Controller, Get, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CHAMPS_ENTREPRISE_FICHE,
  ERROR_CODES,
  LIMITE_EMPLOYES_ATTEINTE,
  MODULES_OPTIONNELS,
  PERMISSIONS,
  ROLES,
  SCOPES,
  type EntrepriseFiche,
} from '@hrp/shared';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { SessionService } from '../auth/session.service';
import { HierarchyService } from '../authz/hierarchy.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RequierePermission } from '../authz/permission.decorator';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AuditService } from '../common/audit/audit.service';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { AbonnementService, ACTIONS_ABONNEMENT } from './abonnement.service';

/**
 * Console opérateur — suspension, réactivation et offre (HRP-021).
 *
 * La suite est montée sur l'application réelle, parce que ce qui est en jeu
 * n'est pas le contenu d'une colonne mais ce qu'une suspension **empêche** :
 * la connexion, les sessions ouvertes, les requêtes RH. Trois chemins
 * différents, trois endroits du code, et seul un montage complet les traverse.
 *
 * Un contrôleur témoin porte une permission du domaine `conges` : c'est le
 * seul moyen d'éprouver aujourd'hui la fermeture d'un module, les écrans de
 * congés appartenant à l'épique 3 (`HRP-056` et suivants).
 */

@Controller('cobayes-conges')
class CobayeCongesController {
  @Get()
  @RequierePermission(PERMISSIONS.CONGES_DEMANDE_CONSULTER)
  lister(): { ok: boolean } {
    return { ok: true };
  }
}

@Module({ controllers: [CobayeCongesController] })
class CobayeCongesModule {}

describe('Console opérateur — statut et offre', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let sessions: SessionService;
  let abonnements: AbonnementService;
  let audit: AuditService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const MOTIF = 'impayé de la facture de novembre';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let operateur: string;
  let salarie: string;
  let cookieOperateur: string;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  const changerStatut = (statut: string, motif = MOTIF, id = TENANT_A) =>
    request(app.getHttpServer())
      .patch(url(`/console/entreprises/${id}/statut`))
      .set('Cookie', cookieOperateur)
      .send({ statut, motif });

  const changerOffre = (corps: object, id = TENANT_A) =>
    request(app.getHttpServer())
      .patch(url(`/console/entreprises/${id}/offre`))
      .set('Cookie', cookieOperateur)
      .send(corps);

  /** Remet l'entreprise A dans son état de départ entre deux cas. */
  const reactiver = async (): Promise<void> => {
    await runWithoutTenant('remise en état du cas de test', () =>
      prisma.db.tenant.update({
        where: { id: TENANT_A },
        data: {
          status: 'ACTIVE',
          maxEmployees: null,
          activeModules: [...MODULES_OPTIONNELS],
        },
      }),
    );
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule, CobayeCongesModule],
    })
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    sessions = module.get(SessionService);
    abonnements = module.get(AbonnementService);
    audit = module.get(AuditService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    operateur = (
      await auth.createUser({ tenantId: null, email: 'ops@hrp.tn', password: MOT_DE_PASSE })
    ).id;
    salarie = (
      await auth.createUser({ tenantId: TENANT_A, email: 'salarie@a.tn', password: MOT_DE_PASSE })
    ).id;

    await runWithTenant(TENANT_A, () =>
      module.get(RoleAssignmentService).assignSystemRole(salarie, ROLES.EMPLOYEE, SCOPES.PROPRE),
    );

    cookieOperateur = await cookie(operateur);
  });

  afterEach(reactiver);

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — la suspension ferme la porte, et le dit
  // -------------------------------------------------------------------------
  describe('CA-1 — une entreprise suspendue n’ouvre plus rien', () => {
    it('refuse la connexion avec un code qui explique la suspension', async () => {
      expect((await changerStatut('SUSPENDED')).status).toBe(200);

      const reponse = await request(app.getHttpServer())
        .post(url('/auth/login'))
        .send({ entreprise: 'entreprise-a', email: 'salarie@a.tn', password: MOT_DE_PASSE });

      // Le code distingue « votre entreprise est suspendue » de « identifiants
      // incorrects ». Sans cette distinction, l'utilisateur part réinitialiser
      // un mot de passe parfaitement valide.
      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe(ERROR_CODES.TENANT_SUSPENDED);
      expect(reponse.headers['set-cookie']).toBeUndefined();
    });

    it('refuse toute requête RH, même avec une session ouverte après coup', async () => {
      expect((await changerStatut('SUSPENDED')).status).toBe(200);

      const reponse = await request(app.getHttpServer())
        .get(url('/notifications'))
        .set('Cookie', await cookie(salarie));

      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe(ERROR_CODES.TENANT_SUSPENDED);
    });

    it('n’empêche pas l’opérateur de travailler sur une autre entreprise', async () => {
      expect((await changerStatut('SUSPENDED')).status).toBe(200);

      const reponse = await request(app.getHttpServer())
        .get(url(`/console/entreprises/${TENANT_B}`))
        .set('Cookie', cookieOperateur);

      expect(reponse.status).toBe(200);
      expect((reponse.body as EntrepriseFiche).statut).toBe('ACTIVE');
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — les sessions tombent tout de suite
  // -------------------------------------------------------------------------
  describe('CA-3 — sessions révoquées immédiatement', () => {
    it('ferme les sessions ouvertes de l’entreprise, et d’elle seule', async () => {
      const cookieSalarie = await cookie(salarie);

      // Avant : la session fonctionne.
      expect(
        (await request(app.getHttpServer()).get(url('/notifications')).set('Cookie', cookieSalarie))
          .status,
      ).toBe(200);

      await changerStatut('SUSPENDED');

      // Après : le jeton n'existe plus. 401 et non 403 — ce n'est pas un droit
      // qui manque, c'est la session qui a été fermée.
      const apres = await request(app.getHttpServer())
        .get(url('/notifications'))
        .set('Cookie', cookieSalarie);
      expect(apres.status).toBe(401);

      // La session de l'opérateur, elle, n'appartient à aucune entreprise.
      expect(await sessions.validate(cookieOperateur.split('=')[1] as string)).not.toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — la réactivation ne restaure rien, parce que rien n'a été défait
  // -------------------------------------------------------------------------
  describe('CA-2 — réactivation à l’identique', () => {
    it('laisse les données intactes de bout en bout', async () => {
      const inventaire = async (): Promise<Record<string, number>> =>
        runWithoutTenant('inventaire du cas de test', async () => ({
          comptes: await prisma.db.user.count({ where: { tenantId: TENANT_A } }),
          roles: await prisma.db.role.count({ where: { tenantId: TENANT_A } }),
          attributions: await prisma.db.roleAssignment.count({ where: { tenantId: TENANT_A } }),
          permissions: await prisma.db.rolePermission.count({ where: { tenantId: TENANT_A } }),
        }));

      const avant = await inventaire();

      await changerStatut('SUSPENDED');
      expect(await inventaire()).toEqual(avant);

      const reponse = await changerStatut('ACTIVE', 'régularisation du paiement');
      expect(reponse.status).toBe(200);
      expect((reponse.body as EntrepriseFiche).statut).toBe('ACTIVE');
      expect(await inventaire()).toEqual(avant);
    });

    it('rouvre la connexion avec les mêmes identifiants', async () => {
      await changerStatut('SUSPENDED');
      await changerStatut('ACTIVE', 'régularisation du paiement');

      const reponse = await request(app.getHttpServer())
        .post(url('/auth/login'))
        .send({ entreprise: 'entreprise-a', email: 'salarie@a.tn', password: MOT_DE_PASSE });

      expect(reponse.status).toBe(200);
    });

    it('refuse de rejouer l’état courant', async () => {
      const reponse = await changerStatut('ACTIVE', 'remise en service inutile');

      // Deux opérateurs sur le même dossier : l'accepter écrirait une entrée
      // d'audit décrivant un changement qui n'a pas eu lieu.
      expect(reponse.status).toBe(409);
      expect(reponse.body.details?.[0]?.rule).toBe('deja-dans-cet-etat');
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — l'offre borne l'effectif et les modules
  // -------------------------------------------------------------------------
  describe('CA-4 — limites de l’offre', () => {
    it('refuse la création au-delà du plafond, et l’autorise en deçà', async () => {
      expect(
        (await changerOffre({ maxEmployes: 50, modulesActifs: [], motif: 'offre PME 50 postes' }))
          .status,
      ).toBe(200);

      // Le domaine employés n'existe pas encore (`HRP-033`) : la limite est
      // éprouvée là où elle sera appelée, avec l'effectif que son appelant
      // comptera.
      await expect(abonnements.assurerCapaciteEmploye(TENANT_A, 49)).resolves.toBeUndefined();

      await expect(abonnements.assurerCapaciteEmploye(TENANT_A, 50)).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [{ rule: LIMITE_EMPLOYES_ATTEINTE, params: { max: 50 } }],
      });
    });

    it('n’impose aucun plafond quand l’offre n’en a pas', async () => {
      await expect(abonnements.assurerCapaciteEmploye(TENANT_A, 10_000)).resolves.toBeUndefined();
    });

    it('ferme un module non souscrit, sans toucher aux droits', async () => {
      const cookieSalarie = await cookie(salarie);
      const congés = () =>
        request(app.getHttpServer()).get(url('/cobayes-conges')).set('Cookie', cookieSalarie);

      expect((await congés()).status).toBe(200);

      await changerOffre({
        maxEmployes: null,
        modulesActifs: MODULES_OPTIONNELS.filter((module) => module !== 'conges'),
        motif: 'résiliation du module congés',
      });

      const reponse = await congés();
      // Ni 403 « permission refusée » ni 404 : le salarié détient toujours le
      // droit, c'est le module qui n'est plus vendu.
      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe(ERROR_CODES.MODULE_INACTIVE);
      expect(reponse.body.details?.[0]?.params?.module).toBe('conges');
    });

    it('ne ferme jamais le socle', async () => {
      await changerOffre({ maxEmployes: null, modulesActifs: [], motif: 'offre socle seule' });

      // Aucun module optionnel : les notifications, l'administration et le
      // journal restent ouverts, sans quoi l'offre deviendrait une suspension.
      const reponse = await request(app.getHttpServer())
        .get(url('/notifications'))
        .set('Cookie', await cookie(salarie));

      expect(reponse.status).toBe(200);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — motif obligatoire et tracé
  // -------------------------------------------------------------------------
  describe('CA-5 — motif obligatoire et consigné', () => {
    it('refuse un changement sans motif', async () => {
      const sansMotif = await request(app.getHttpServer())
        .patch(url(`/console/entreprises/${TENANT_A}/statut`))
        .set('Cookie', cookieOperateur)
        .send({ statut: 'SUSPENDED' });

      expect(sansMotif.status).toBe(422);
      expect(sansMotif.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);

      // Et l'entreprise n'a pas bougé.
      const fiche = await request(app.getHttpServer())
        .get(url(`/console/entreprises/${TENANT_A}`))
        .set('Cookie', cookieOperateur);
      expect((fiche.body as EntrepriseFiche).statut).toBe('ACTIVE');
    });

    it('consigne la suspension, son motif et son acteur dans le journal du client', async () => {
      await changerStatut('SUSPENDED');

      const entrees = await runWithTenant(TENANT_A, () =>
        audit.rechercher({}, { page: 1, pageSize: 50 }),
      );
      const suspension = entrees.items.find(
        (entree) => entree.action === ACTIONS_ABONNEMENT.SUSPENDRE,
      );

      expect(suspension).toBeDefined();
      expect(suspension?.reason).toBe(MOTIF);
      expect(suspension?.actorUserId).toBe(operateur);
      expect(suspension?.before).toEqual({ statut: 'ACTIVE' });
      expect(suspension?.after).toEqual({ statut: 'SUSPENDED' });
      // Dans le journal de l'entreprise concernée, pas dans un journal de
      // plateforme : c'est le client qui doit pouvoir y lire ce qui lui arrive.
      expect(suspension?.tenantId).toBe(TENANT_A);
    });

    it('consigne le changement d’offre avec l’avant et l’après', async () => {
      await changerOffre({
        maxEmployes: 25,
        modulesActifs: ['conges', 'rapports'],
        motif: 'passage à l’offre Essentiel',
      });

      const entrees = await runWithTenant(TENANT_A, () =>
        audit.rechercher({}, { page: 1, pageSize: 50 }),
      );
      const changement = entrees.items.find(
        (entree) => entree.action === ACTIONS_ABONNEMENT.CHANGER_OFFRE,
      );

      expect(changement?.after).toEqual({
        maxEmployes: 25,
        modulesActifs: ['conges', 'rapports'],
      });
      expect(changement?.before).toMatchObject({ maxEmployes: null });
    });
  });

  // -------------------------------------------------------------------------
  // Fiche et cloisonnement
  // -------------------------------------------------------------------------
  describe('Fiche d’exploitation', () => {
    it('ne contient que les champs figés, et aucune donnée RH', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url(`/console/entreprises/${TENANT_A}`))
        .set('Cookie', cookieOperateur);

      expect(reponse.status).toBe(200);
      expect(Object.keys(reponse.body as EntrepriseFiche).sort()).toEqual(
        [...CHAMPS_ENTREPRISE_FICHE].sort(),
      );
    });

    it('répond 404 sur un identifiant inconnu et 422 sur un identifiant mal formé', async () => {
      const inconnue = await request(app.getHttpServer())
        .get(url('/console/entreprises/01930000-0000-7000-8000-0000000000ff'))
        .set('Cookie', cookieOperateur);
      expect(inconnue.status).toBe(404);

      const malForme = await request(app.getHttpServer())
        .get(url('/console/entreprises/pas-un-uuid'))
        .set('Cookie', cookieOperateur);
      expect(malForme.status).toBe(422);
    });

    it('reste fermée à un compte d’entreprise', async () => {
      for (const chemin of [
        `/console/entreprises/${TENANT_A}`,
        `/console/entreprises/${TENANT_A}/statut`,
      ]) {
        const reponse = await request(app.getHttpServer())
          .get(url(chemin))
          .set('Cookie', await cookie(salarie));

        expect([403, 404]).toContain(reponse.status);
      }
    });
  });
});
