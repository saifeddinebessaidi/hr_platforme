import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { ROLES, REFUS_FICHIER, type FichierFiche, type LienSigne } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { getEnv, REPO_ROOT } from '../config/env';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { FichiersService } from './fichiers.service';
import { cleDeSignature, signerJeton } from './liens';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Socle de stockage de fichiers (HRP-044).
 *
 * Ce qui s'éprouve ici ne s'éprouve qu'ici : le fichier **réellement écrit sur
 * le disque**, le lien rejoué depuis une autre entreprise, et le refus opposé
 * à qui n'a pas le droit — trois choses qui passent par la base, la garde et
 * le système de fichiers.
 */
describe('Stockage de fichiers', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let fichiers: FichiersService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  /** Responsable RH de A : il détient `employes.document.consulter`. */
  let cookieRh: string;
  /** Salarié ordinaire de A : il ne le détient pas. */
  let cookieSalarie: string;
  /** Responsable RH de l'entreprise **B**. */
  let cookieRhB: string;

  const PDF = Buffer.from('%PDF-1.7\nun contrat de travail');

  const deposer = (tenantId = TENANT_A, contenu = PDF, nom = 'contrat.pdf') =>
    runWithTenant(tenantId, () =>
      fichiers.deposer({ domaine: 'employe_document', nomOrigine: nom, contenu }),
    );

  const emettreUnLien = (id: string, cookie: string) =>
    request(app.getHttpServer())
      .post(url(`/fichiers/${id}/lien`))
      .set('Cookie', cookie);

  const journalDe = (action: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { action, resourceType: 'fichier' },
        orderBy: { occurredAt: 'asc' },
      }),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);
    fichiers = module.get(FichiersService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.file.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.rolePermission.deleteMany({});
      await prisma.db.role.deleteMany({});
      await prisma.db.user.deleteMany({});
    });
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());
    await runWithTenant(TENANT_B, () => app.get(RolesService).provisionSystemRoles());

    const compte = async (email: string, tenantId: string) =>
      (await auth.createUser({ tenantId, email, password: MOT_DE_PASSE })).id;

    const rh = await compte('rh@a.tn', TENANT_A);
    const salarie = await compte('salarie@a.tn', TENANT_A);
    const rhB = await compte('rh@b.tn', TENANT_B);

    await runWithTenant(TENANT_A, () => attributions.assignSystemRole(rh, ROLES.HR_MANAGER));
    await runWithTenant(TENANT_B, () => attributions.assignSystemRole(rhB, ROLES.HR_MANAGER));

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieSalarie = await cookie(salarie);
    cookieRhB = await cookie(rhB);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — chiffré au repos, cloisonné par la clé
  // -------------------------------------------------------------------------

  describe('CA-1 — chiffré au repos, sous une clé qui porte le tenant', () => {
    it('écrit un contenu illisible sous un chemin qui nomme l’entreprise', async () => {
      const depose = await deposer();

      const ligne = await runWithTenant(TENANT_A, () =>
        prisma.db.file.findFirst({ where: { id: depose.id } }),
      );
      expect(ligne?.storageKey).toMatch(new RegExp(`^tenant/${TENANT_A}/employe_document/\\d{4}/`));

      // Sur le disque : du chiffré. Une sauvegarde emportée n'est pas un
      // contrat lisible.
      const brut = await readFile(join(REPO_ROOT, getEnv().STOCKAGE_DIR, ligne!.storageKey));
      expect(brut.toString('latin1')).not.toContain('contrat de travail');
      expect(brut.length).toBeGreaterThan(PDF.length);
    });

    it('enregistre l’empreinte du clair, pour reconnaître un doublon', async () => {
      const premier = await deposer();
      const second = await deposer();

      // Deux chiffrements du même contenu diffèrent ; leurs empreintes, non.
      expect(premier.empreinte).toBe(second.empreinte);
      expect(premier.id).not.toBe(second.id);
    });

    it('refuse en base une clé qui ne porte pas le bon tenant', async () => {
      // La contrainte vit dans la base : une erreur d'isolation ne doit pas
      // dépendre de la bonne volonté du service.
      await expect(
        runWithoutTenant('test de la contrainte', () =>
          prisma.db.file.create({
            data: {
              tenantId: TENANT_A,
              storageKey: `tenant/${TENANT_B}/employe_document/2026/triche`,
              originalName: 'triche.pdf',
              fileType: 'PDF',
              sizeBytes: 10,
              checksum: 'a'.repeat(64),
              domain: 'employe_document',
            },
          }),
        ),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 et CA-6 — ce qui entre
  // -------------------------------------------------------------------------

  describe('CA-5 et CA-6 — ce qui est refusé au dépôt', () => {
    const refus = async (contenu: Buffer, nom: string, max?: number): Promise<string> => {
      try {
        await runWithTenant(TENANT_A, () =>
          fichiers.deposer({
            domaine: 'employe_document',
            nomOrigine: nom,
            contenu,
            ...(max === undefined ? {} : { tailleMax: max }),
          }),
        );
        return 'accepté';
      } catch (erreur) {
        return (erreur as { details?: { rule: string }[] }).details?.[0]?.rule ?? 'inconnu';
      }
    };

    it('refuse un exécutable renommé en .pdf (CA-6)', async () => {
      await expect(refus(Buffer.from([0x4d, 0x5a, 0x90, 0x00]), 'contrat.pdf')).resolves.toBe(
        REFUS_FICHIER.TYPE_NON_AUTORISE,
      );
    });

    it('refuse un fichier trop volumineux (CA-5)', async () => {
      await expect(refus(Buffer.concat([PDF, Buffer.alloc(100)]), 'gros.pdf', 32)).resolves.toBe(
        REFUS_FICHIER.TROP_VOLUMINEUX,
      );
    });

    it('refuse un fichier vide', async () => {
      await expect(refus(Buffer.alloc(0), 'vide.pdf')).resolves.toBe(REFUS_FICHIER.VIDE);
    });

    it('ne laisse aucune trace d’un dépôt refusé', async () => {
      await refus(Buffer.from('pas un pdf'), 'contrat.pdf');

      const lignes = await runWithTenant(TENANT_A, () => prisma.db.file.findMany({}));
      expect(lignes).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2, CA-3, CA-4 — les liens
  // -------------------------------------------------------------------------

  describe('liens signés', () => {
    it('sert le contenu contre un lien valide', async () => {
      const depose = await deposer();

      const lien = (await emettreUnLien(depose.id, cookieRh).expect(201)).body as LienSigne;
      const telechargement = await request(app.getHttpServer())
        .get(url(lien.url))
        .set('Cookie', cookieRh);

      expect(telechargement.status).toBe(200);
      expect(telechargement.headers['content-type']).toContain('application/pdf');
      expect(telechargement.headers['cache-control']).toContain('no-store');
      expect(Buffer.from(telechargement.body as Buffer).toString()).toBe(PDF.toString());
    });

    it('refuse un lien expiré (CA-2)', async () => {
      const depose = await deposer();
      const cle = cleDeSignature(Buffer.from(getEnv().STOCKAGE_CLE, 'hex'));
      const perime = signerJeton(
        {
          fichierId: depose.id,
          tenantId: TENANT_A,
          expiration: Math.floor(Date.now() / 1000) - 1,
        },
        cle,
      );

      const refuse = await request(app.getHttpServer())
        .get(url(`/fichiers/telecharger?jeton=${encodeURIComponent(perime)}`))
        .set('Cookie', cookieRh);

      expect(refuse.status).toBe(404);
    });

    it('refuse un lien à qui n’a pas le droit, en 404 (CA-3)', async () => {
      const depose = await deposer();

      // 404 et non 403 : dire 403 confirmerait que le fichier existe.
      await emettreUnLien(depose.id, cookieSalarie).expect(404);
    });

    it('refuse un lien de A rejoué depuis une session de B (CA-4)', async () => {
      const depose = await deposer();
      const lien = (await emettreUnLien(depose.id, cookieRh).expect(201)).body as LienSigne;

      // Le jeton est parfaitement signé — il ne désigne simplement pas
      // l'entreprise de l'appelant.
      const refuse = await request(app.getHttpServer()).get(url(lien.url)).set('Cookie', cookieRhB);

      expect(refuse.status).toBe(404);
    });

    it('refuse un téléchargement sans session, quelle que soit la signature', async () => {
      const depose = await deposer();
      const lien = (await emettreUnLien(depose.id, cookieRh).expect(201)).body as LienSigne;

      // **Aucune URL publique permanente** : la signature ne remplace pas la
      // session, elle s'y ajoute.
      await request(app.getHttpServer()).get(url(lien.url)).expect(401);
    });

    it('consigne l’émission du lien, sans le contenu', async () => {
      const depose = await deposer();
      await emettreUnLien(depose.id, cookieRh).expect(201);

      const journal = await journalDe('consulter');
      expect(journal).toHaveLength(1);
      expect(journal[0]?.resourceId).toBe(depose.id);
      expect(JSON.stringify(journal[0]?.after)).not.toContain('contrat de travail');
    });
  });

  // -------------------------------------------------------------------------
  // Suppression
  // -------------------------------------------------------------------------

  describe('suppression', () => {
    it('efface le contenu et la ligne, et le consigne', async () => {
      // Le responsable RH détient déjà `employes.document.supprimer`.
      const depose = await deposer();

      await request(app.getHttpServer())
        .delete(url(`/fichiers/${depose.id}`))
        .set('Cookie', cookieRh)
        .expect(204);

      const restant = await runWithTenant(TENANT_A, () => prisma.db.file.findMany({}));
      expect(restant).toHaveLength(0);
      expect(await journalDe('supprimer')).toHaveLength(1);
    });

    it('refuse en 404 un fichier d’une autre entreprise', async () => {
      const depose = await deposer(TENANT_B);

      await request(app.getHttpServer())
        .delete(url(`/fichiers/${depose.id}`))
        .set('Cookie', cookieRh)
        .expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // Isolation
  // -------------------------------------------------------------------------

  it('ne rend pas les métadonnées d’un fichier d’une autre entreprise', async () => {
    const depose: FichierFiche = await deposer(TENANT_B);

    await expect(runWithTenant(TENANT_A, () => fichiers.lire(depose.id))).rejects.toThrow();
  });
});
