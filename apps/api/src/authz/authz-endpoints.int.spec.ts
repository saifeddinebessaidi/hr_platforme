import { Controller, Get, Module, Param } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ERROR_CODES, PERMISSIONS, ROLES, SCOPES } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { API_PREFIX } from '../common/api.constants';
import { ApiException } from '../common/errors/api-exception';
import { rootLogger } from '../common/logger/logger';
import { runWithTenant } from '../common/tenant/tenant-context';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';
import { HierarchyService } from './hierarchy.service';
import { PermissionCatalogService } from './permission-catalog.service';
import { Public, RequierePermission } from './permission.decorator';
import { RoleAssignmentService } from './role-assignment.service';
import { RolesService } from './roles.service';
import { SCOPED_MODELS } from './scope-condition';

/**
 * Garde d'autorisation, de bout en bout (HRP-017).
 *
 * L'application est montée telle qu'elle tourne — middlewares, garde globale,
 * intercepteur de portée, filtre d'erreurs — et interrogée par HTTP. Ce qui
 * est vérifié ici est donc bien ce que reçoit un navigateur.
 *
 * Les tables RH n'existent pas encore : le modèle `RoleAssignment` sert de
 * **ressource témoin**, déclarée portée le temps de la suite. Le mécanisme
 * éprouvé est exactement celui qui s'appliquera aux demandes de congé
 * (`HRP-056`) et aux évaluations (`HRP-080`) — seule la ligne de
 * `SCOPED_MODELS` changera.
 *
 * Cette suite est le point de départ de la **suite systématique d'accès** que
 * chaque nouveau ticket étend : un appel sans la permission requise doit
 * répondre 403, un appel hors portée 404.
 */

/** Périmètre renvoyé par la hiérarchie simulée. La vraie est éprouvée par `hierarchy.int.spec`. */
let perimetreSimule: readonly string[] = [];

@Controller('cobayes')
class CobayeController {
  constructor(private readonly prisma: PrismaService) {}

  /** Aucun décorateur : l'endpoint doit être inaccessible (`CA-1`). */
  @Get('oubli')
  oubli(): { ok: boolean } {
    return { ok: true };
  }

  @Get('ouvert')
  @Public()
  ouvert(): { ok: boolean } {
    return { ok: true };
  }

  /** Liste portée : le contrôleur ne filtre rien lui-même (`CA-2`). */
  @Get('attributions')
  @RequierePermission(PERMISSIONS.CONGES_DEMANDE_CONSULTER)
  lister(): Promise<{ id: string; userId: string }[]> {
    return this.prisma.db.roleAssignment.findMany({ select: { id: true, userId: true } });
  }

  /** Accès par identifiant : hors portée, la ligne est introuvable (`CA-3`). */
  @Get('attributions/:id')
  @RequierePermission(PERMISSIONS.CONGES_DEMANDE_CONSULTER)
  async une(@Param('id') id: string): Promise<{ id: string }> {
    const ligne = await this.prisma.db.roleAssignment.findFirst({
      where: { id },
      select: { id: true },
    });

    if (!ligne) throw ApiException.notFound('attribution');
    return ligne;
  }

  /** Permission qu'un manager ne détient pas. */
  @Get('salaires')
  @RequierePermission(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER)
  salaires(): { ok: boolean } {
    return { ok: true };
  }
}

@Module({ imports: [PrismaModule], controllers: [CobayeController] })
class CobayeModule {}

describe('Garde d’autorisation — API', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let manager: string;
  let collaborateur: string;
  let responsableRh: string;

  let cookieManager: string;
  let cookieRh: string;

  let attributionManager: string;
  let attributionCollaborateur: string;
  let attributionRh: string;

  const cookie = async (userId: string): Promise<string> => {
    const session = await auth.ouvrirSession(userId);
    return `hrp_session=${session.token}`;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule, CobayeModule] })
      // La résolution hiérarchique réelle exige la table employé (`HRP-032`).
      // Ce qui est éprouvé ici est la garde, pas la récursion SQL — celle-ci a
      // sa propre suite, sur une table témoin.
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => perimetreSimule })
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

    manager = (
      await auth.createUser({ tenantId: TENANT_A, email: 'manager@a.tn', password: MOT_DE_PASSE })
    ).id;
    collaborateur = (
      await auth.createUser({ tenantId: TENANT_A, email: 'equipe@a.tn', password: MOT_DE_PASSE })
    ).id;
    responsableRh = (
      await auth.createUser({ tenantId: TENANT_A, email: 'rh@a.tn', password: MOT_DE_PASSE })
    ).id;

    const attributions = module.get(RoleAssignmentService);
    await runWithTenant(TENANT_A, async () => {
      attributionManager = (
        await attributions.assignSystemRole(manager, ROLES.MANAGER, SCOPES.EQUIPE_DIRECTE)
      ).id;
      attributionCollaborateur = (
        await attributions.assignSystemRole(collaborateur, ROLES.AUDITOR, SCOPES.ENTREPRISE)
      ).id;
      attributionRh = (
        await attributions.assignSystemRole(responsableRh, ROLES.HR_MANAGER, SCOPES.ENTREPRISE)
      ).id;
    });

    cookieManager = await cookie(manager);
    cookieRh = await cookie(responsableRh);

    // Le modèle témoin devient porté : son `userId` tient lieu d'employé.
    SCOPED_MODELS['RoleAssignment'] = { employeField: 'userId' };
    perimetreSimule = [collaborateur];
  });

  afterAll(async () => {
    delete SCOPED_MODELS['RoleAssignment'];
    await resetDatabase(prisma);
    await app.close();
  });

  // ---------------------------------------------------------------------------
  // CA-1 — refus par défaut
  // ---------------------------------------------------------------------------
  describe('CA-1 — un endpoint sans décorateur est inaccessible', () => {
    it('refuse un utilisateur authentifié', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/cobayes/oubli'))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe(ERROR_CODES.FORBIDDEN);
    });

    /**
     * Un endpoint non déclaré ne doit pas davantage être atteignable sans
     * session — et le code renvoyé reste 401, parce qu'il manque bien une
     * session avant qu'il manque un droit.
     */
    it('refuse aussi un appel sans session', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/cobayes/oubli'));

      expect(reponse.status).toBe(401);
      expect(reponse.body.code).toBe(ERROR_CODES.UNAUTHENTICATED);
    });

    it('laisse passer un endpoint explicitement public', async () => {
      const reponse = await request(app.getHttpServer()).get(url('/cobayes/ouvert'));
      expect(reponse.status).toBe(200);
    });

    it('refuse une permission que l’utilisateur ne détient pas', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/cobayes/salaires'))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(403);
    });

    it('accorde la permission détenue', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/cobayes/attributions'))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(200);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-2 — la portée filtre la liste, sans que le contrôleur s'en mêle
  // ---------------------------------------------------------------------------
  describe('CA-2 — la liste est filtrée par la portée', () => {
    it('ne rend au manager que les lignes de son équipe directe', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/cobayes/attributions'))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(200);
      expect(reponse.body).toEqual([{ id: attributionCollaborateur, userId: collaborateur }]);
    });

    it('rend toute l’entreprise à une portée entreprise', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/cobayes/attributions'))
        .set('Cookie', cookieRh);

      expect(reponse.status).toBe(200);
      expect(reponse.body.map((ligne: { id: string }) => ligne.id).sort()).toEqual(
        [attributionManager, attributionCollaborateur, attributionRh].sort(),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // CA-3 — hors portée, 404 et non 403
  // ---------------------------------------------------------------------------
  describe('CA-3 — accès par identifiant hors portée', () => {
    it('rend 404, jamais 403, sur une ressource hors portée', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url(`/cobayes/attributions/${attributionRh}`))
        .set('Cookie', cookieManager);

      // 403 dirait « cette ressource existe, mais pas pour vous ». C'est déjà
      // une information : la même réponse qu'un identifiant inventé, donc 404.
      expect(reponse.status).toBe(404);
      expect(reponse.body.code).toBe(ERROR_CODES.NOT_FOUND);
    });

    it('rend la même réponse qu’un identifiant inexistant', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/cobayes/attributions/01930000-0000-7000-8000-00000000dead'))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(404);
    });

    it('rend la ressource qui est dans la portée', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url(`/cobayes/attributions/${attributionCollaborateur}`))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(200);
      expect(reponse.body).toEqual({ id: attributionCollaborateur });
    });

    /**
     * Le filtre de portée s'ajoute au champ unique, il ne le remplace pas :
     * sans cela, un `findFirst` par identifiant répondrait une erreur serveur
     * au lieu d'un 404.
     */
    it('reste un 404 propre, pas une erreur serveur', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url(`/cobayes/attributions/${attributionManager}`))
        .set('Cookie', cookieManager);

      expect(reponse.status).toBe(404);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-4 — tout refus laisse une trace exploitable
  // ---------------------------------------------------------------------------
  describe('CA-4 — journalisation du refus', () => {
    it('journalise en « warn » l’utilisateur, la permission et la route', async () => {
      const trace = jest.spyOn(rootLogger, 'warn').mockImplementation(() => undefined);

      await request(app.getHttpServer()).get(url('/cobayes/salaires')).set('Cookie', cookieManager);

      expect(trace).toHaveBeenCalledWith(
        expect.objectContaining({
          context: 'authz',
          data: expect.objectContaining({
            userId: manager,
            tenantId: TENANT_A,
            permission: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
            ressource: expect.stringContaining('/cobayes/salaires'),
            motif: 'permission non détenue',
          }),
        }),
        'Accès refusé',
      );

      trace.mockRestore();
    });

    it('dit qu’aucune permission n’était déclarée', async () => {
      const trace = jest.spyOn(rootLogger, 'warn').mockImplementation(() => undefined);

      await request(app.getHttpServer()).get(url('/cobayes/oubli')).set('Cookie', cookieManager);

      expect(trace).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            permission: null,
            motif: 'aucune permission déclarée sur l’endpoint',
          }),
        }),
        'Accès refusé',
      );

      trace.mockRestore();
    });
  });

  // ---------------------------------------------------------------------------
  // Endpoints du socle — la garde globale ne les a pas cassés
  // ---------------------------------------------------------------------------
  describe('endpoints du socle', () => {
    it('laisse la sonde de santé publique', async () => {
      await expect(
        request(app.getHttpServer())
          .get(url('/health'))
          .then((r) => r.status),
      ).resolves.toBe(200);
    });

    it('exige une session sur « auth/moi »', async () => {
      const sans = await request(app.getHttpServer()).get(url('/auth/moi'));
      expect(sans.status).toBe(401);

      const avec = await request(app.getHttpServer())
        .get(url('/auth/moi'))
        .set('Cookie', cookieManager);
      expect(avec.status).toBe(200);
      expect(avec.body.userId).toBe(manager);
    });
  });
});
