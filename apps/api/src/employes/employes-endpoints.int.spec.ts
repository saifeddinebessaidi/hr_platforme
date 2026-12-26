import { Test } from '@nestjs/testing';
import {
  PERMISSIONS,
  REFUS_EMPLOYE,
  ROLES,
  type EmployeFiche,
  type ReponseSalaire,
} from '@hrp/shared';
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
import { avecApprobation } from '../../test/changements';

/**
 * Écran `EMP-PRO-002` — création et modification d'un dossier (HRP-039).
 *
 * Ce qui s'éprouve ici ne s'éprouve **qu'ici** : les règles du dossier sont
 * déjà couvertes sans HTTP (`employes.int.spec.ts`), mais trois d'entre elles
 * ne vivent que sur le chemin de la requête —
 *
 *  • le **salaire** est une ressource séparée, sous sa propre permission, et
 *    absent du corps de la fiche même pour qui a le droit de le lire (`CA-2`) ;
 *  • les **champs sensibles** sont retirés de la réponse selon l'appelant
 *    (`HRP-035`, CA-5) ;
 *  • la **portée** `equipe_directe` répond 404 hors de l'équipe (`CA-6`), et
 *    cela se joue dans la garde, pas dans le service.
 *
 * La hiérarchie n'est **pas** simulée : `HierarchyService` lit la vraie table
 * employé, et c'est le seul moyen d'éprouver `CA-6` pour ce qu'il est.
 */
describe('Dossier employé — endpoints', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieRh: string;
  let cookieAdmin: string;
  let cookieManager: string;

  let managerUserId: string;
  let adminUserId: string;

  interface Socle {
    siteId: string;
    departementId: string;
    gradeId: string;
  }

  let socle: Socle;

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  const dossier = (surcharge: Record<string, unknown> = {}) => ({
    matricule: 'e-001',
    prenom: 'Amina',
    nom: 'Ben Salah',
    emailPro: 'amina@a.tn',
    poste: 'Développeuse',
    departementId: socle.departementId,
    siteId: socle.siteId,
    dateEmbauche: `${new Date().getUTCFullYear() + 1}-03-01`,
    ...surcharge,
  });

  const creerDossier = (surcharge: Record<string, unknown> = {}, cookieUtilise = cookieRh) =>
    request(app.getHttpServer())
      .post(url('/employes'))
      .set('Cookie', cookieUtilise)
      .send(dossier(surcharge));

  // Quatre yeux : la demande du RH est approuvée par l'administrateur.
  const modifierDossier = (id: string, corps: Record<string, unknown>, cookieUtilise = cookieRh) =>
    avecApprobation(
      app,
      request(app.getHttpServer())
        .patch(url(`/employes/${id}`))
        .set('Cookie', cookieUtilise)
        .send(corps),
      () => (cookieUtilise === cookieAdmin ? cookieRh : cookieAdmin),
    );

  const lireDossier = (id: string, cookieUtilise = cookieRh) =>
    request(app.getHttpServer())
      .get(url(`/employes/${id}`))
      .set('Cookie', cookieUtilise);

  const journalDe = (resourceType: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({ where: { resourceType }, orderBy: { occurredAt: 'asc' } }),
    );

  /** Accorde une permission à un rôle système de l'entreprise A. */
  const accorder = async (role: string, permission: string): Promise<void> => {
    await runWithTenant(TENANT_A, async () => {
      const ligne = await prisma.db.role.findFirst({ where: { code: role } });
      await prisma.db.rolePermission.create({
        data: { tenantId: TENANT_A, roleId: ligne!.id, permissionCode: permission },
      });
    });
  };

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
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employeeSalary.deleteMany({});
      await prisma.db.department.updateMany({ where: {}, data: { managerEmployeeId: null } });
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.customField.deleteMany({});
      await prisma.db.department.updateMany({ where: {}, data: { parentId: null } });
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.grade.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      // Les permissions ajoutées à un rôle par un test ne survivent pas au
      // suivant : un droit accordé une fois et oublié ferait passer au vert
      // des tests qui éprouvent précisément son absence.
      await prisma.db.rolePermission.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const creerCompte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    const rhUserId = await creerCompte('rh@a.tn');
    adminUserId = await creerCompte('admin@a.tn');
    managerUserId = await creerCompte('manager@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rhUserId, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(adminUserId, ROLES.TENANT_ADMIN);
      await attributions.assignSystemRole(managerUserId, ROLES.MANAGER);

      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Siège',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
        },
        select: { id: true },
      });
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });
      const grade = await prisma.db.grade.create({
        data: { tenantId: TENANT_A, code: 'G1', name: 'Junior', level: 1 },
        select: { id: true },
      });
      socle = { siteId: site.id, departementId: departement.id, gradeId: grade.id };
    });

    cookieRh = await cookie(rhUserId);
    cookieAdmin = await cookie(adminUserId);
    cookieManager = await cookie(managerUserId);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — création
  // -------------------------------------------------------------------------

  describe('CA-1 — un formulaire valide crée un dossier en pré-intégration', () => {
    it('crée le dossier et le fait apparaître dans l’annuaire', async () => {
      const cree = await creerDossier({ gradeId: socle.gradeId });

      expect(cree.status).toBe(201);
      expect(cree.body).toMatchObject({
        statut: 'PRE_ONBOARDING',
        // Normalisé par le schéma partagé, et non par l'écran : `e-001` saisi
        // et `E-001` importé désignent la même personne.
        matricule: 'E-001',
        managerId: null,
      });

      const annuaire = await request(app.getHttpServer())
        .get(url('/employes'))
        .set('Cookie', cookieRh);

      expect(annuaire.status).toBe(200);
      expect((annuaire.body as EmployeFiche[]).map((fiche) => fiche.matricule)).toEqual(['E-001']);
    });

    it('refuse un statut imposé par la requête', async () => {
      // Le statut a son propre point d'entrée : l'accepter au formulaire
      // ferait d'un départ une case à cocher, sans entrée d'audit dédiée.
      const cree = await creerDossier({ statut: 'ACTIVE' });

      expect(cree.status).toBe(201);
      expect((cree.body as EmployeFiche).statut).toBe('PRE_ONBOARDING');
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — le salaire, ni à l'écran ni dans la réponse
  // -------------------------------------------------------------------------

  describe('CA-2 — le salaire ne sort pas sans sa permission', () => {
    it('ne glisse aucun montant dans le corps de la fiche, même au porteur du droit', async () => {
      const employe = (await creerDossier()).body as EmployeFiche;
      await accorder(ROLES.TENANT_ADMIN, PERMISSIONS.EMPLOYES_SALAIRE_MODIFIER);
      await accorder(ROLES.TENANT_ADMIN, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);

      await request(app.getHttpServer())
        .put(url(`/employes/${employe.id}/salaire`))
        .set('Cookie', cookieAdmin)
        .send({ montant: '2500.00', devise: 'TND', effetAu: '2026-03-01' })
        .expect(200);

      const fiche = await lireDossier(employe.id, cookieAdmin);

      expect(fiche.status).toBe(200);
      expect(JSON.stringify(fiche.body)).not.toContain('2500');
      expect(Object.keys(fiche.body.employe as object)).not.toContain('salaire');
    });

    it('refuse la lecture du salaire au responsable RH, qui n’a pas ce droit', async () => {
      const employe = (await creerDossier()).body as EmployeFiche;

      const refus = await request(app.getHttpServer())
        .get(url(`/employes/${employe.id}/salaire`))
        .set('Cookie', cookieRh);

      expect(refus.status).toBe(403);
      expect(refus.body.code).toBe('FORBIDDEN');
    });

    it('rend le montant au porteur de la permission, sur sa ressource dédiée', async () => {
      const employe = (await creerDossier()).body as EmployeFiche;
      await accorder(ROLES.TENANT_ADMIN, PERMISSIONS.EMPLOYES_SALAIRE_MODIFIER);
      await accorder(ROLES.TENANT_ADMIN, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);

      await request(app.getHttpServer())
        .put(url(`/employes/${employe.id}/salaire`))
        .set('Cookie', cookieAdmin)
        .send({ montant: '2500.00', devise: 'TND', effetAu: '2026-03-01' })
        .expect(200);

      const lu = await request(app.getHttpServer())
        .get(url(`/employes/${employe.id}/salaire`))
        .set('Cookie', cookieAdmin);

      expect(lu.status).toBe(200);
      expect((lu.body as ReponseSalaire).salaire).toMatchObject({
        montant: '2500.00',
        devise: 'TND',
      });

      // Le montant est **stocké** au journal et masqué à la relecture
      // (`HRP-026`, CA-3) : un journal qui n'aurait pas conservé l'ancien
      // salaire ne prouverait rien le jour où la question se pose.
      const journal = await journalDe('salaire');
      expect(journal).toHaveLength(1);
      expect(journal[0]?.sensitiveFields).toEqual(['salaire']);
    });

    it('rend `null` plutôt qu’un 404 lorsqu’aucun salaire n’est enregistré', async () => {
      const employe = (await creerDossier()).body as EmployeFiche;
      await accorder(ROLES.TENANT_ADMIN, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);

      const lu = await request(app.getHttpServer())
        .get(url(`/employes/${employe.id}/salaire`))
        .set('Cookie', cookieAdmin);

      expect(lu.status).toBe(200);
      expect(lu.body).toEqual({ salaire: null });
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — la boucle de managers, dite explicitement
  // -------------------------------------------------------------------------

  describe('CA-3 — le refus de boucle nomme la chaîne', () => {
    it('refuse et dit laquelle', async () => {
      const chef = (await creerDossier({ matricule: 'e-001', emailPro: 'chef@a.tn' }))
        .body as EmployeFiche;
      const collaborateur = (
        await creerDossier({ matricule: 'e-002', emailPro: 'collab@a.tn', managerId: chef.id })
      ).body as EmployeFiche;

      const refus = await modifierDossier(chef.id, { managerId: collaborateur.id });

      // **409 et non 422** : la saisie est bien formée, c'est l'état de la
      // hiérarchie qui la refuse — et il peut changer sans que le formulaire
      // change (`HRP-037`).
      expect(refus.status).toBe(409);
      expect(refus.body.details?.[0]).toMatchObject({
        field: 'managerId',
        rule: REFUS_EMPLOYE.BOUCLE_MANAGER,
      });
      // La chaîne est **nommée** : « relation circulaire détectée » laisserait
      // l'utilisateur chercher laquelle sur un organigramme de trois cents
      // personnes.
      expect(refus.body.details[0].params.chemin).toContain('Amina Ben Salah');
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — audit du changement de manager
  // -------------------------------------------------------------------------

  describe('CA-4 — le changement de manager laisse une trace lisible', () => {
    it('consigne l’ancien et le nouveau manager, à part de la modification', async () => {
      const chef = (await creerDossier({ matricule: 'e-001', emailPro: 'chef@a.tn' }))
        .body as EmployeFiche;
      const employe = (await creerDossier({ matricule: 'e-002', emailPro: 'e2@a.tn' }))
        .body as EmployeFiche;
      await viderLeJournalDAudit(prisma);

      await modifierDossier(employe.id, { managerId: chef.id, poste: 'Ingénieure' }).expect(200);

      const journal = await journalDe('employe');
      const actions = journal.map((ligne) => ligne.action);
      expect(actions).toEqual(['modifier', 'changer_manager']);

      const changement = journal[1];
      expect(changement?.before).toEqual({ managerId: null });
      expect(changement?.after).toEqual({ managerId: chef.id });

      // Champ par champ : l'entrée « modifier » ne recopie pas les trente
      // champs de la fiche, seulement ceux qui ont bougé.
      expect(Object.keys(journal[0]?.after as object).sort()).toEqual(['managerId', 'poste']);
    });

    it('n’écrit aucune entrée lorsque la requête ne change rien', async () => {
      const employe = (await creerDossier()).body as EmployeFiche;
      await viderLeJournalDAudit(prisma);

      await modifierDossier(employe.id, { poste: 'Développeuse' }).expect(200);

      expect(await journalDe('employe')).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — champs personnalisés
  // -------------------------------------------------------------------------

  describe('CA-5 — un champ obligatoire non renseigné désigne le champ', () => {
    // On ne déclare plus de champ (retour produit) : ceux qui existent déjà
    // restent contrôlés, d'où une écriture directe en base.
    const declarer = (corps: {
      code: string;
      label: string;
      type: 'LIST' | 'TEXT';
      options?: string[];
      required?: boolean;
      sensitive?: boolean;
    }) =>
      runWithTenant(TENANT_A, () =>
        prisma.db.customField.create({ data: { tenantId: TENANT_A, ...corps } }),
      );

    it('accepte une embauche passée, refuse au-delà de l’an prochain', async () => {
      const passee = await creerDossier({ dateEmbauche: '2015-03-01' });
      expect(passee.status).toBe(201);
      expect((passee.body as { dateEmbauche: string }).dateEmbauche).toBe('2015-03-01');

      const annee = new Date().getUTCFullYear() + 2;
      const refus = await creerDossier({
        matricule: 'e-777',
        emailPro: 'loin@a.tn',
        dateEmbauche: `${annee}-01-01`,
      });
      expect(refus.status).toBe(422);
      expect(refus.body.details[0].field).toBe('dateEmbauche');
    });

    it('refuse la création en nommant le champ manquant', async () => {
      await declarer({
        code: 'TAILLE_TSHIRT',
        label: 'Taille de t-shirt',
        type: 'LIST',
        options: ['S', 'M', 'L'],
        required: true,
      });

      const refus = await creerDossier({ champsPersonnalises: {} });

      expect(refus.status).toBe(422);
      expect(refus.body.details?.[0]).toMatchObject({
        field: 'TAILLE_TSHIRT',
        rule: 'champ-valeur-obligatoire',
      });
    });

    it('refuse une valeur hors de la liste déclarée', async () => {
      await declarer({
        code: 'CONTRAT',
        label: 'Type de contrat',
        type: 'LIST',
        options: ['CDI', 'CDD'],
      });

      const refus = await creerDossier({ champsPersonnalises: { CONTRAT: 'STAGE' } });

      expect(refus.status).toBe(422);
      expect(refus.body.details?.[0]?.field).toBe('CONTRAT');
    });

    it('retire de la réponse un champ sensible, sans effacer sa valeur', async () => {
      await declarer({
        code: 'DOSSIER_MEDICAL',
        label: 'Dossier médical',
        type: 'TEXT',
        sensitive: true,
      });

      const employe = (await creerDossier({ champsPersonnalises: { DOSSIER_MEDICAL: 'suivi' } }))
        .body as EmployeFiche;

      // Le responsable RH détient `employes.champ_sensible.consulter`.
      expect((employe.champsPersonnalises as Record<string, unknown>)['DOSSIER_MEDICAL']).toBe(
        'suivi',
      );

      // L'administrateur ne le détient pas : le champ est **absent**, pas masqué.
      const vuParAdmin = (await lireDossier(employe.id, cookieAdmin)).body.employe as EmployeFiche;
      expect(Object.keys(vuParAdmin.champsPersonnalises)).not.toContain('DOSSIER_MEDICAL');

      // Et une modification faite sans l'avoir vu ne l'efface pas : la saisie
      // est fusionnée, jamais réécrite en bloc.
      await modifierDossier(employe.id, { champsPersonnalises: {} }, cookieAdmin).expect(200);

      const relu = (await lireDossier(employe.id)).body.employe as EmployeFiche;
      expect((relu.champsPersonnalises as Record<string, unknown>)['DOSSIER_MEDICAL']).toBe(
        'suivi',
      );
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — portée équipe directe
  // -------------------------------------------------------------------------

  describe('CA-6 — hors de son équipe, un manager obtient 404', () => {
    it('ouvre le dossier de son collaborateur et ferme celui des autres', async () => {
      const chef = (await creerDossier({ matricule: 'm-001', emailPro: 'chef@a.tn' }))
        .body as EmployeFiche;
      const collaborateur = (
        await creerDossier({ matricule: 'e-002', emailPro: 'collab@a.tn', managerId: chef.id })
      ).body as EmployeFiche;
      const etranger = (await creerDossier({ matricule: 'e-003', emailPro: 'autre@a.tn' }))
        .body as EmployeFiche;

      // Le compte du manager est rattaché à son dossier (`HRP-038`) : sans ce
      // lien, la portée ne désigne personne et la garde refuse tout.
      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.update({ where: { id: chef.id }, data: { userId: managerUserId } }),
      );

      await lireDossier(collaborateur.id, cookieManager).expect(200);

      const refuse = await lireDossier(etranger.id, cookieManager);
      // **404 et non 403** : un 403 confirmerait que le dossier existe.
      expect(refuse.status).toBe(404);
    });
  });
});
