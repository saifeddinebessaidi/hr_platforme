import { Test } from '@nestjs/testing';
import { REFUS_IMPORT, ROLES, type RapportImport } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Import en masse des employés (HRP-047).
 *
 * `TST-030` ne se vérifie qu'ici : **aucune importation partielle**. Une
 * erreur en dernière ligne doit laisser la base exactement comme elle était —
 * une propriété qu'aucun test unitaire ne peut prouver.
 */
describe('Import des employés', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh: string;

  const ENTETES = 'matricule;prenom;nom;email;poste;service;site;date d’entrée;manager';

  const csv = (...lignes: string[]): string =>
    Buffer.from([ENTETES, ...lignes].join('\n'), 'utf8').toString('base64');

  const analyser = (contenuBase64: string) =>
    request(app.getHttpServer())
      .post(url('/imports/employes/analyse'))
      .set('Cookie', cookieRh)
      .send({ nomFichier: 'employes.csv', contenuBase64 });

  const importer = (contenuBase64: string, options: Record<string, unknown> = {}) =>
    request(app.getHttpServer())
      .post(url('/imports/employes'))
      .set('Cookie', cookieRh)
      .send({ nomFichier: 'employes.csv', contenuBase64, options });

  const employes = () =>
    runWithTenant(TENANT_A, () =>
      prisma.db.employee.findMany({
        orderBy: { employeeNumber: 'asc' },
        select: { id: true, employeeNumber: true, managerId: true, jobTitle: true },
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

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.importMapping.deleteMany({});
      await prisma.db.invitation.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.grade.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.user.deleteMany({});
    });
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const rh = (
      await auth.createUser({ tenantId: TENANT_A, email: 'rh@a.tn', password: MOT_DE_PASSE })
    ).id;
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      // Le référentiel que le fichier cite : par leur **nom**, comme dans un
      // tableur.
      await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Tunis',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
        },
      });
      await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
      });
    });

    cookieRh = `hrp_session=${(await auth.ouvrirSession(rh)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 / TST-030 — aucune importation partielle
  // -------------------------------------------------------------------------

  describe('CA-1 — le rapport nomme chaque ligne fautive, et rien n’est importé', () => {
    it('désigne la ligne, la colonne et la nature de l’erreur', async () => {
      const reponse = await analyser(
        csv(
          'E-001;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;',
          'E-002;Sami;Trabelsi;pas-un-mail;Chef;Technique;Tunis;01/03/2026;',
        ),
      );

      const rapport = reponse.body.rapport as RapportImport;
      expect(rapport.lues).toBe(2);
      expect(rapport.erreurs).toHaveLength(1);
      expect(rapport.erreurs[0]).toMatchObject({
        ligne: 3,
        champ: 'emailPro',
        regle: REFUS_IMPORT.VALEUR_INVALIDE,
      });
    });

    it('n’importe aucune ligne quand la dernière est fautive (TST-030)', async () => {
      const refus = await importer(
        csv(
          'E-001;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;',
          'E-002;Sami;Trabelsi;sami@a.tn;Chef;Technique;Tunis;01/03/2026;',
          'E-003;Leïla;Khelifi;pas-un-mail;Analyste;Technique;Tunis;01/03/2026;',
        ),
      );

      expect(refus.status).toBe(422);
      // Les deux premières lignes étaient parfaitement valides : elles ne
      // doivent pas être passées pour autant.
      expect(await employes()).toHaveLength(0);
    });

    it('ne laisse aucune trace d’une analyse', async () => {
      await analyser(
        csv('E-001;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;'),
      ).expect(201);

      expect(await employes()).toHaveLength(0);
    });

    it('refuse un fichier sans ligne de données', async () => {
      const rapport = (await analyser(csv())).body.rapport as RapportImport;
      expect(rapport.erreurs[0]?.regle).toBe(REFUS_IMPORT.FICHIER_VIDE);
    });

    it('signale une colonne obligatoire absente du fichier', async () => {
      const sansEmail = Buffer.from('matricule;prenom\nE-001;Amina', 'utf8').toString('base64');

      const rapport = (await analyser(sansEmail)).body.rapport as RapportImport;
      expect(rapport.erreurs.map((erreur) => erreur.regle)).toContain(
        REFUS_IMPORT.COLONNE_MANQUANTE,
      );
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — l'import
  // -------------------------------------------------------------------------

  describe('CA-2 — un fichier valide crée tout, managers résolus', () => {
    it('crée les dossiers et relie les managers désignés dans le fichier', async () => {
      const resultat = await importer(
        csv(
          'E-001;Sami;Trabelsi;sami@a.tn;Chef;Technique;Tunis;01/03/2026;',
          'E-002;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;E-001',
        ),
      );

      expect(resultat.status).toBe(201);
      expect(resultat.body.crees).toBe(2);

      const lignes = await employes();
      const chef = lignes.find((employe) => employe.employeeNumber === 'E-001');
      const collaboratrice = lignes.find((employe) => employe.employeeNumber === 'E-002');
      // Le manager est désigné par un matricule qui n'existait pas encore au
      // moment d'écrire la ligne : la résolution est en deux temps.
      expect(collaboratrice?.managerId).toBe(chef?.id);
    });

    it('résout un manager désigné par son adresse', async () => {
      await importer(
        csv(
          'E-001;Sami;Trabelsi;sami@a.tn;Chef;Technique;Tunis;01/03/2026;',
          'E-002;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;sami@a.tn',
        ),
      ).expect(201);

      const lignes = await employes();
      expect(lignes[1]?.managerId).toBe(lignes[0]?.id);
    });

    it('accepte la date au format du tableur francophone', async () => {
      await importer(
        csv('E-001;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;31/12/2026;'),
      ).expect(201);

      const ligne = await runWithTenant(TENANT_A, () =>
        prisma.db.employee.findFirst({ select: { hireDate: true } }),
      );
      expect(ligne?.hireDate.toISOString().slice(0, 10)).toBe('2026-12-31');
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — les boucles
  // -------------------------------------------------------------------------

  describe('CA-3 — une boucle de managers est refusée avant toute écriture', () => {
    it('nomme les lignes du cycle', async () => {
      const rapport = (
        await analyser(
          csv(
            'E-001;Sami;Trabelsi;sami@a.tn;Chef;Technique;Tunis;01/03/2026;E-002',
            'E-002;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;E-001',
          ),
        )
      ).body.rapport as RapportImport;

      const boucle = rapport.erreurs.find((erreur) => erreur.regle === REFUS_IMPORT.BOUCLE_MANAGER);
      expect(boucle?.lignesLiees?.sort()).toEqual([2, 3]);
      expect(await employes()).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — les références inconnues
  // -------------------------------------------------------------------------

  describe('CA-4 — un département inexistant est signalé, jamais créé en silence', () => {
    it('refuse la ligne et nomme la référence', async () => {
      const rapport = (
        await analyser(
          csv('E-001;Amina;Ben Salah;amina@a.tn;Développeuse;Marketing;Tunis;01/03/2026;'),
        )
      ).body.rapport as RapportImport;

      expect(rapport.erreurs[0]).toMatchObject({
        champ: 'departement',
        regle: REFUS_IMPORT.REFERENCE_INCONNUE,
        valeur: 'Marketing',
      });
      // La création à la volée se **propose**, elle ne se fait pas.
      expect(rapport.referencesInconnues).toContain('departement:Marketing');
    });

    it('reconnaît une entité citée par son code aussi bien que par son nom', async () => {
      const parCode = (
        await analyser(csv('E-001;Amina;Ben Salah;amina@a.tn;Dev;TECH;TUNIS;01/03/2026;'))
      ).body.rapport as RapportImport;

      expect(parCode.erreurs).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — la correspondance enregistrée
  // -------------------------------------------------------------------------

  describe('CA-5 — la correspondance se retient d’un import à l’autre', () => {
    it('s’enregistre et se relit', async () => {
      await request(app.getHttpServer())
        .put(url('/imports/employes/correspondance'))
        .set('Cookie', cookieRh)
        .send({ correspondance: { matricule: 3, prenom: 0 } })
        .expect(200);

      const relue = await request(app.getHttpServer())
        .get(url('/imports/employes/correspondance'))
        .set('Cookie', cookieRh)
        .expect(200);

      expect(relue.body.correspondance).toEqual({ matricule: 3, prenom: 0 });
      expect(relue.body.enregistreeLe).not.toBeNull();
    });

    it('rend une correspondance vide au premier import', async () => {
      const vide = await request(app.getHttpServer())
        .get(url('/imports/employes/correspondance'))
        .set('Cookie', cookieRh)
        .expect(200);

      expect(vide.body).toEqual({ correspondance: {}, enregistreeLe: null });
    });
  });

  // -------------------------------------------------------------------------
  // CA-8 — les matricules déjà présents
  // -------------------------------------------------------------------------

  describe('CA-8 — un matricule déjà présent est signalé', () => {
    const lignePremiere =
      'E-001;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;';

    it('le signale en conflit sans bloquer l’analyse', async () => {
      await importer(csv(lignePremiere)).expect(201);

      const rapport = (await analyser(csv(lignePremiere))).body.rapport as RapportImport;
      expect(rapport.conflits).toEqual(['E-001']);
      // Un conflit n'est pas une erreur : l'utilisateur choisit quoi en faire.
      expect(rapport.erreurs).toHaveLength(0);
    });

    it('ignore la ligne par défaut', async () => {
      await importer(csv(lignePremiere)).expect(201);
      const second = await importer(
        csv('E-001;Amina;Ben Salah;amina@a.tn;Ingénieure;Technique;Tunis;01/03/2026;'),
      );

      expect(second.body.crees).toBe(0);
      expect(second.body.conflitsTraites).toBe(1);
      expect((await employes())[0]?.jobTitle).toBe('Développeuse');
    });

    it('met à jour la ligne quand l’utilisateur le demande', async () => {
      await importer(csv(lignePremiere)).expect(201);
      await importer(
        csv('E-001;Amina;Ben Salah;amina@a.tn;Ingénieure;Technique;Tunis;01/03/2026;'),
        { surConflit: 'METTRE_A_JOUR' },
      ).expect(201);

      expect((await employes())[0]?.jobTitle).toBe('Ingénieure');
    });

    it('refuse un matricule répété dans le même fichier', async () => {
      const rapport = (await analyser(csv(lignePremiere, lignePremiere))).body
        .rapport as RapportImport;

      const doublon = rapport.erreurs.find(
        (erreur) => erreur.regle === REFUS_IMPORT.DOUBLON_DANS_LE_FICHIER,
      );
      expect(doublon?.lignesLiees).toEqual([2, 3]);
    });
  });

  // -------------------------------------------------------------------------
  // CA-7 — les invitations
  // -------------------------------------------------------------------------

  describe('CA-7 — l’option d’invitation', () => {
    it('invite chaque employé importé', async () => {
      const resultat = await importer(
        csv('E-001;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;'),
        { inviter: true },
      );

      expect(resultat.body.invitations).toBe(1);
      const invitations = await runWithTenant(TENANT_A, () => prisma.db.invitation.findMany({}));
      expect(invitations).toHaveLength(1);
    });

    it('n’invite personne quand l’option est absente', async () => {
      await importer(
        csv('E-001;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;'),
      ).expect(201);

      expect(await runWithTenant(TENANT_A, () => prisma.db.invitation.findMany({}))).toHaveLength(
        0,
      );
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — la performance
  // -------------------------------------------------------------------------

  describe('CA-6 — 1 000 lignes en moins de 60 secondes', () => {
    it('importe dans le budget', async () => {
      const lignes = Array.from(
        { length: 1000 },
        (_, index) =>
          `P-${String(index).padStart(4, '0')};Prénom${index};Nom${index};p${index}@a.tn;` +
          `Développeuse;Technique;Tunis;01/03/2026;`,
      );

      const debut = Date.now();
      const resultat = await importer(csv(...lignes));
      const duree = Date.now() - debut;

      expect(resultat.status).toBe(201);
      expect(resultat.body.crees).toBe(1000);
      expect(duree).toBeLessThan(60_000);
    }, 120_000);
  });

  // -------------------------------------------------------------------------
  // Audit
  // -------------------------------------------------------------------------

  it('consigne l’import avec le fichier, son empreinte et le compte', async () => {
    await importer(
      csv('E-001;Amina;Ben Salah;amina@a.tn;Développeuse;Technique;Tunis;01/03/2026;'),
    ).expect(201);

    const journal = await runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({ where: { resourceType: 'import_employes' } }),
    );

    expect(journal).toHaveLength(1);
    expect(journal[0]?.after).toMatchObject({ fichier: 'employes.csv', crees: 1, lues: 1 });
    // L'empreinte identifie le fichier sans qu'on l'ait conservé.
    expect(String((journal[0]?.after as Record<string, unknown>)['empreinte'])).toHaveLength(64);
  });
});
