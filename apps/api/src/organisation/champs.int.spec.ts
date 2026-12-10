import { Body, Controller, Module, Patch } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  PERMISSIONS,
  ROLES,
  type ChampPersonnaliseFiche,
  type ConfigurationChampsEmploye,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { HierarchyService } from '../authz/hierarchy.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RequierePermission } from '../authz/permission.decorator';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { flushAuditEvents } from '../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { ModificationParEmploye } from './champs-employe.guard';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Champs personnalisés et liste blanche (HRP-035).
 *
 * Deux choses s'y vérifient, et elles ne se vérifient qu'ici :
 *
 *  • **le refus vient du serveur** (`CA-1`, `CA-2`, `TST-002`) — la requête
 *    est envoyée directement, sans passer par aucun formulaire, et c'est bien
 *    un 403 assorti d'une entrée d'audit qui revient ;
 *  • **la liste noire ne se configure pas** (`CA-3`) — l'administrateur n'a
 *    pas le pouvoir de l'ouvrir, et la base le lui refuserait de toute façon.
 */

// ---------------------------------------------------------------------------
// Témoin — l'écran de `HRP-070` n'existe pas encore, la garde si
// ---------------------------------------------------------------------------

/**
 * Endpoint témoin : un employé écrivant sur son propre dossier.
 *
 * L'écran de modification est hors périmètre du ticket (`HRP-070`) et la
 * table `employee` n'arrive qu'avec `HRP-036` — mais la **règle**, elle, est
 * livrée aujourd'hui, et une règle de sécurité non éprouvée n'est qu'une
 * intention. Ce contrôleur est déclaré exactement comme le sera celui de
 * `HRP-070` : un marqueur d'accès, et `@ModificationParEmploye()`.
 *
 * Il n'écrit rien. S'il répond, c'est que la garde a laissé passer — ce que
 * les tests ci-dessous lisent aussi bien qu'un refus.
 */
@Controller('cobayes-dossier')
class CobayeDossierController {
  @Patch()
  @RequierePermission(PERMISSIONS.MOI_DOSSIER_MODIFIER)
  @ModificationParEmploye()
  modifier(@Body() corps: Record<string, unknown>): { ecrit: string[] } {
    return { ecrit: Object.keys(corps) };
  }
}

@Module({ controllers: [CobayeDossierController] })
class CobayeDossierModule {}

// ---------------------------------------------------------------------------

describe('Champs personnalisés et champs modifiables par l’employé', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let administrateur: string;
  let responsableRh: string;
  let salarie: string;

  let cookieAdmin: string;
  let cookieRh: string;
  let cookieSalarie: string;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule, CobayeDossierModule],
    })
      // La table employé n'arrive qu'avec `HRP-036` : aucune portée de données
      // n'est en jeu ici, seules les permissions et la liste blanche le sont.
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      .compile();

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
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.customField.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.tenant.updateMany({ where: {}, data: { employeeEditableFields: [] } });
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    const creer = async (email: string, tenantId: string) =>
      (await auth.createUser({ tenantId, email, password: MOT_DE_PASSE })).id;

    administrateur = await creer('admin@a.tn', TENANT_A);
    responsableRh = await creer('rh@a.tn', TENANT_A);
    salarie = await creer('salarie@a.tn', TENANT_A);

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(administrateur, ROLES.TENANT_ADMIN);
      await attributions.assignSystemRole(responsableRh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(salarie, ROLES.EMPLOYEE);
    });

    cookieAdmin = await cookie(administrateur);
    cookieRh = await cookie(responsableRh);
    cookieSalarie = await cookie(salarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  const creerChamp = (corps: Record<string, unknown>, cookieUtilise = cookieAdmin) =>
    request(app.getHttpServer())
      .post(url('/champs-personnalises'))
      .set('Cookie', cookieUtilise)
      .send(corps);

  const ouvrir = (champs: readonly string[], cookieUtilise = cookieAdmin) =>
    request(app.getHttpServer())
      .put(url('/champs-modifiables-employe'))
      .set('Cookie', cookieUtilise)
      .send({ champs });

  const modifierDossier = (corps: Record<string, unknown>, cookieUtilise = cookieSalarie) =>
    request(app.getHttpServer())
      .patch(url('/cobayes-dossier'))
      .set('Cookie', cookieUtilise)
      .send(corps);

  // Le refus de la garde est consigné **hors de la requête** (`HRP-042`) :
  // l'attente vit dans le lecteur et non aux points d'appel, où elle aurait
  // fini par manquer au suivant (`HRP-100`, `CA-7`).
  const auditDe = async (resourceType: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({ where: { resourceType }, orderBy: { occurredAt: 'asc' } }),
    );
  };

  // -------------------------------------------------------------------------
  // CA-1 — le défaut interdit tout
  // -------------------------------------------------------------------------

  describe('CA-1 — la configuration par défaut n’ouvre rien', () => {
    it('refuse en 403 un champ non listé, sans rien modifier', async () => {
      const reponse = await modifierDossier({ telephone: '+216 20 000 000' });

      expect(reponse.status).toBe(403);
      expect(reponse.body.code).toBe('FORBIDDEN');
      expect(reponse.body.details).toEqual([{ field: 'telephone', rule: 'champ-non-modifiable' }]);
    });

    it('laisse passer exactement ce que l’entreprise a ouvert', async () => {
      await ouvrir(['telephone']).expect(200);

      await expect(modifierDossier({ telephone: '+216 20 000 000' })).resolves.toMatchObject({
        status: 200,
      });
      await expect(modifierDossier({ ville: 'Sfax' })).resolves.toMatchObject({ status: 403 });
    });

    it('ne refuse rien à une requête qui n’écrit aucun champ', async () => {
      await expect(modifierDossier({})).resolves.toMatchObject({ status: 200 });
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 / TST-002 — la requête directe
  // -------------------------------------------------------------------------

  describe('CA-2 (TST-002) — requête directe modifiant le poste', () => {
    it('répond 403 et consigne la tentative', async () => {
      // Tout ce qui pouvait être ouvert l'est : le refus ne doit rien à une
      // configuration restrictive, il tient à la liste noire elle-même.
      await ouvrir(['telephone', 'adresse', 'ville']).expect(200);

      const reponse = await modifierDossier({ poste: 'Directeur général' });

      expect(reponse.status).toBe(403);
      expect(reponse.body.details).toEqual([{ field: 'poste', rule: 'champ-reserve-rh' }]);

      const journal = await auditDe('employe');
      expect(journal).toHaveLength(1);
      expect(journal[0]?.action).toBe('acces_refuse');
      expect(journal[0]?.actorUserId).toBe(salarie);
      expect(journal[0]?.after).toMatchObject({
        champs: ['poste'],
        motifs: ['champ-reserve-rh'],
      });
    });

    it('nomme tous les champs refusés, pas seulement le premier', async () => {
      const reponse = await modifierDossier({ poste: 'DG', salaire: '99999.00' });

      expect(reponse.status).toBe(403);
      expect(reponse.body.details.map((detail: { field: string }) => detail.field)).toEqual([
        'poste',
        'salaire',
      ]);
    });

    it('refuse un champ personnalisé que l’entreprise n’a pas ouvert', async () => {
      await creerChamp({ code: 'taille_tshirt', libelle: 'Taille', type: 'TEXT' }).expect(201);

      const reponse = await modifierDossier({ champsPersonnalises: { TAILLE_TSHIRT: 'M' } });

      expect(reponse.status).toBe(403);
      expect(reponse.body.details).toEqual([{ field: 'TAILLE_TSHIRT', rule: 'champ-inconnu' }]);
    });

    it('laisse passer un champ personnalisé déclaré modifiable', async () => {
      await creerChamp({
        code: 'taille_tshirt',
        libelle: 'Taille',
        type: 'TEXT',
        modifiableParEmploye: true,
      }).expect(201);

      await expect(
        modifierDossier({ champsPersonnalises: { TAILLE_TSHIRT: 'M' } }),
      ).resolves.toMatchObject({ status: 200 });
    });

    it('ne s’applique pas aux routes RH : la garde ne tranche que ce qui est marqué', async () => {
      // Un responsable RH *doit* pouvoir toucher ce que l'employé ne peut pas.
      // La garde n'a donc rien à faire sur ses routes — vérifié ici parce
      // qu'une garde globale trop zélée casserait exactement cela.
      await expect(
        request(app.getHttpServer()).get(url('/champs-personnalises')).set('Cookie', cookieRh),
      ).resolves.toMatchObject({ status: 200 });
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — la liste noire n'est pas configurable
  // -------------------------------------------------------------------------

  describe('CA-3 — poste, manager, salaire et statut ne s’ouvrent jamais', () => {
    it.each(['poste', 'managerId', 'salaire', 'statut'])(
      'refuse « %s » à l’administrateur',
      async (champ) => {
        const reponse = await ouvrir(['telephone', champ]);

        expect(reponse.status).toBe(422);
        expect(
          reponse.body.details.some(
            (detail: { rule: string }) => detail.rule === 'champ-reserve-rh',
          ),
        ).toBe(true);

        const configuration = (
          await request(app.getHttpServer())
            .get(url('/champs-modifiables-employe'))
            .set('Cookie', cookieAdmin)
        ).body as ConfigurationChampsEmploye;
        expect(configuration.champsModifiables).toEqual([]);
      },
    );

    it('refuse la liste noire **en base**, l’écran n’étant pas le seul chemin', async () => {
      // La contrainte `CHECK` de la migration est le dernier filet : un import
      // ou une main sur la base passerait à côté de l'application.
      await expect(
        runWithoutTenant('écriture directe (test)', () =>
          prisma.db.$executeRawUnsafe(
            `UPDATE "tenant" SET "employee_editable_fields" = ARRAY['poste']::TEXT[] WHERE "id" = $1::uuid`,
            TENANT_A,
          ),
        ),
      ).rejects.toThrow();
    });

    it('consigne l’ouverture d’un champ au journal', async () => {
      await ouvrir(['adresse', 'ville']).expect(200);

      const journal = await auditDe('champs_modifiables_employe');
      expect(journal).toHaveLength(1);
      expect(journal[0]?.before).toEqual({ champs: [] });
      expect(journal[0]?.after).toEqual({ champs: ['adresse', 'ville'] });
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — valeur hors de la liste à choix
  // -------------------------------------------------------------------------

  describe('CA-4 — champ de type liste', () => {
    it('exige des valeurs à la déclaration', async () => {
      const reponse = await creerChamp({ code: 'contrat', libelle: 'Contrat', type: 'LIST' });

      expect(reponse.status).toBe(422);
    });

    it('accepte une valeur de la liste et refuse les autres', async () => {
      const champ = (
        await creerChamp({
          code: 'contrat',
          libelle: 'Type de contrat',
          type: 'LIST',
          valeursPossibles: ['CDI', 'CDD'],
          modifiableParEmploye: true,
        }).expect(201)
      ).body as ChampPersonnaliseFiche;

      expect(champ.valeursPossibles).toEqual(['CDI', 'CDD']);

      // La validation de la valeur elle-même est une fonction pure éprouvée
      // sans base (`schemaValeursChamps`) ; ce qui se vérifie ici est que la
      // configuration qui la nourrit arrive intacte jusqu'au client.
      const lus = (
        await request(app.getHttpServer())
          .get(url('/champs-personnalises'))
          .set('Cookie', cookieAdmin)
      ).body as ChampPersonnaliseFiche[];

      expect(lus[0]?.valeursPossibles).toEqual(['CDI', 'CDD']);
    });

    it('refuse des valeurs sur un champ qui n’est pas une liste', async () => {
      await creerChamp({
        code: 'note',
        libelle: 'Note',
        type: 'TEXT',
        valeursPossibles: ['a'],
      }).expect(422);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — champ sensible
  // -------------------------------------------------------------------------

  describe('CA-5 — un champ sensible n’apparaît pas sans la permission', () => {
    beforeEach(async () => {
      await creerChamp({ code: 'public', libelle: 'Taille', type: 'TEXT' }).expect(201);
      await creerChamp({
        code: 'medical',
        libelle: 'Restriction médicale',
        type: 'TEXT',
        sensible: true,
      }).expect(201);
    });

    it('le retire de la réponse pour l’administrateur, qui n’a pas la permission', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/champs-personnalises'))
        .set('Cookie', cookieAdmin);

      expect(reponse.status).toBe(200);
      expect((reponse.body as ChampPersonnaliseFiche[]).map((champ) => champ.code)).toEqual([
        'PUBLIC',
      ]);
      // Retiré, pas masqué : le libellé lui-même ne doit pas fuiter.
      expect(JSON.stringify(reponse.body)).not.toContain('médicale');
    });

    it('le rend au responsable RH, qui la détient', async () => {
      const reponse = await request(app.getHttpServer())
        .get(url('/champs-personnalises'))
        .set('Cookie', cookieRh);

      expect((reponse.body as ChampPersonnaliseFiche[]).map((champ) => champ.code).sort()).toEqual([
        'MEDICAL',
        'PUBLIC',
      ]);
    });

    it('refuse de l’ouvrir en même temps à l’écriture de l’employé', async () => {
      await creerChamp({
        code: 'bancaire',
        libelle: 'RIB',
        type: 'TEXT',
        sensible: true,
        modifiableParEmploye: true,
      }).expect(422);
    });

    it('refuse aussi la bascule après coup', async () => {
      const champ = (
        await creerChamp({
          code: 'ouvert',
          libelle: 'Ouvert',
          type: 'TEXT',
          modifiableParEmploye: true,
        }).expect(201)
      ).body as ChampPersonnaliseFiche;

      await request(app.getHttpServer())
        .patch(url(`/champs-personnalises/${champ.id}`))
        .set('Cookie', cookieAdmin)
        .send({ sensible: true })
        .expect(409);
    });
  });

  // -------------------------------------------------------------------------
  // Cycle de vie et isolation
  // -------------------------------------------------------------------------

  describe('cycle de vie', () => {
    it('archive plutôt que de supprimer, et masque l’archivé par défaut', async () => {
      const champ = (
        await creerChamp({ code: 'taille', libelle: 'Taille', type: 'TEXT' }).expect(201)
      ).body as ChampPersonnaliseFiche;

      await request(app.getHttpServer())
        .patch(url(`/champs-personnalises/${champ.id}/statut`))
        .set('Cookie', cookieAdmin)
        .send({ statut: 'ARCHIVED' })
        .expect(200);

      const actifs = await request(app.getHttpServer())
        .get(url('/champs-personnalises'))
        .set('Cookie', cookieAdmin);
      expect(actifs.body).toEqual([]);

      const tous = await request(app.getHttpServer())
        .get(url('/champs-personnalises?inclureArchives=true'))
        .set('Cookie', cookieAdmin);
      expect(tous.body).toHaveLength(1);
    });

    it('refuse un code en double dans la même entreprise', async () => {
      await creerChamp({ code: 'taille', libelle: 'Taille', type: 'TEXT' }).expect(201);
      const doublon = await creerChamp({ code: 'TAILLE', libelle: 'Autre', type: 'TEXT' });

      expect(doublon.status).toBe(409);
      expect(doublon.body.details[0].rule).toBe('champ-code-en-double');
    });

    it('refuse au salarié jusqu’à la lecture de la configuration', async () => {
      await expect(
        request(app.getHttpServer()).get(url('/champs-personnalises')).set('Cookie', cookieSalarie),
      ).resolves.toMatchObject({ status: 403 });
    });

    it('ouvre la lecture au responsable RH mais lui refuse l’écriture', async () => {
      await expect(
        request(app.getHttpServer())
          .get(url('/champs-modifiables-employe'))
          .set('Cookie', cookieRh),
      ).resolves.toMatchObject({ status: 200 });

      await expect(ouvrir(['telephone'], cookieRh)).resolves.toMatchObject({ status: 403 });
    });
  });
});
