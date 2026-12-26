import {
  ROLES,
  type DemandePosteFiche,
  type ModelePosteFiche,
  type ModelePosteLigne,
  type PreRemplissageDemandePoste,
} from '@hrp/shared';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { flushAuditEvents } from '../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Modèles de fiches de poste versionnés (`HRP-109`, `EXI-POS-02`,
 * `POS-TPL-001`).
 *
 * Tout passe par le **contrôleur** (`HRP-080`, `CA-6`) : vérifier un verrou en
 * appelant le service aurait vérifié le mauvais chemin. Les deux déclencheurs
 * sont éprouvés à part, en court-circuitant le service, parce que l'écran
 * n'est pas le seul chemin d'écriture (`HRP-035`, `HRP-106`).
 *
 * La pièce maîtresse est `CA-1` : une demande née d'un modèle **ne bouge
 * pas** quand le modèle évolue — nouvelle version, réécriture de cette
 * version, archivage. Le ticket le nomme dans « Comment tester ».
 */
const MOT_DE_PASSE = 'MotDePasseAssezLong!1';

describe('Modèles de fiches de poste — HRP-109', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  let cookieRh: string;
  let cookieChef: string;
  let cookieEmploye: string;
  let chefId: string;
  let departementId: string;
  let competenceA: string;
  let competenceB: string;
  let competenceArchivee: string;
  let gradeId: string;

  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const http = () => request(app.getHttpServer());

  const creerModele = (corps: object, cookie = cookieRh) =>
    http().post(url('/postes/modeles')).set('Cookie', cookie).send(corps);
  const modifierModele = (id: string, corps: object, cookie = cookieRh) =>
    http()
      .patch(url(`/postes/modeles/${id}`))
      .set('Cookie', cookie)
      .send(corps);
  const gesteModele = (id: string, geste: string, cookie = cookieRh, corps: object = {}) =>
    http()
      .post(url(`/postes/modeles/${id}/${geste}`))
      .set('Cookie', cookie)
      .send(corps);
  const lireModele = (id: string, cookie = cookieRh) =>
    http()
      .get(url(`/postes/modeles/${id}`))
      .set('Cookie', cookie);
  const listerModeles = (query = '', cookie = cookieRh) =>
    http()
      .get(url(`/postes/modeles${query}`))
      .set('Cookie', cookie);

  const corpsModele = (surcharge: object = {}) => ({
    intitule: 'Développeur back-end',
    missions: 'Concevoir et maintenir les services de la plateforme.',
    experienceMinAnnees: 3,
    gradeId,
    competences: [
      { competenceId: competenceA, exigence: 'REQUISE', niveauMin: 3 },
      { competenceId: competenceB, exigence: 'SOUHAITEE', niveauMin: 2 },
    ],
    ...surcharge,
  });

  /** Crée un modèle, le publie, et rend sa fiche. */
  const modelePublie = async (surcharge: object = {}): Promise<ModelePosteFiche> => {
    const creation = await creerModele(corpsModele(surcharge));
    expect(creation.status).toBe(201);
    const id = (creation.body as ModelePosteFiche).id;
    const publication = await gesteModele(id, 'publier');
    expect(publication.status).toBe(201);
    return publication.body as ModelePosteFiche;
  };

  /** Une demande née d'un modèle — rien d'autre que l'intitulé n'est saisi. */
  const creerDemande = (modeleId: string, surcharge: object = {}) =>
    http()
      .post(url('/postes/demandes'))
      .set('Cookie', cookieChef)
      .send({
        intitule: 'Développeur back-end — équipe paiements',
        departementId,
        managerRecruteurId: chefId,
        typeContrat: 'CDI',
        motif: 'CREATION',
        modeleId,
        competences: [],
        ...surcharge,
      });

  const lireDemande = async (id: string) => {
    const reponse = await http()
      .get(url(`/postes/demandes/${id}`))
      .set('Cookie', cookieRh);
    expect(reponse.status).toBe(200);
    return reponse.body as DemandePosteFiche;
  };

  /**
   * Fait aboutir une demande **en base**, transition par transition.
   *
   * Le circuit n'est pas le sujet de cette suite (`HRP-106` l'éprouve) ; ce
   * qui compte pour `CA-5` est la paire soumission / clôture. Chaque pas
   * reste un couple légal de `demande_poste_transition`.
   */
  const pourvoirEnBase = (id: string, soumiseLe: Date, pourvueLe: Date) =>
    runWithTenant(TENANT_A, async () => {
      const pas = (data: object) => prisma.db.jobRequest.update({ where: { id }, data });
      await pas({ status: 'EN_VALIDATION', currentStepPosition: 1, submittedAt: soumiseLe });
      await pas({ status: 'VALIDEE', currentStepPosition: null, validatedAt: soumiseLe });
      await pas({ status: 'OUVERTE_INTERNE', openedAt: soumiseLe });
      await pas({ status: 'POURVUE', closedAt: pourvueLe });
    });

  const journal = async (action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { action, resourceType: 'modele_fiche_poste' },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
    const rh = await compte('rh@a.tn');
    const chef = await compte('chef@a.tn');
    const employe = await compte('employe@a.tn');

    const attributions = app.get(RoleAssignmentService);
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(chef, ROLES.MANAGER);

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
      departementId = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
          select: { id: true },
        })
      ).id;
      gradeId = (
        await prisma.db.grade.create({
          data: { tenantId: TENANT_A, code: 'CADRE', name: 'Cadre', level: 3 },
          select: { id: true },
        })
      ).id;
      chefId = (
        await prisma.db.employee.create({
          data: {
            tenantId: TENANT_A,
            employeeNumber: 'M-001',
            firstName: 'Sami',
            lastName: 'Trabelsi',
            workEmail: 'sami@a.tn',
            jobTitle: 'Responsable technique',
            departmentId: departementId,
            siteId: site.id,
            status: 'ACTIVE',
            hireDate: new Date('2026-03-01T00:00:00.000Z'),
            userId: chef,
          },
          select: { id: true },
        })
      ).id;

      const competence = async (label: string) =>
        (
          await prisma.db.skill.create({
            data: { tenantId: TENANT_A, label, labelNormalized: '', category: 'TECHNIQUE' },
            select: { id: true },
          })
        ).id;
      competenceA = await competence('TypeScript');
      competenceB = await competence('PostgreSQL');
      competenceArchivee = await competence('Perl');
      await prisma.db.skill.update({
        where: { id: competenceArchivee },
        data: { status: 'ARCHIVED' },
      });
    });

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieChef = await cookie(chef);
    cookieEmploye = await cookie(employe);
  });

  /*
   * Seul ce que les tests écrivent est remis à zéro : comptes, structure et
   * compétences sont posés une fois. Un `resetDatabase` par test (trois
   * empreintes Argon2 et un provisionnement de rôles à chaque fois) suffisait
   * à faire dépasser leur délai aux suites voisines sous couverture.
   */
  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.jobRequest.deleteMany({});
      // Les versions citent leur racine en `Restrict` : elles partent d'abord.
      await prisma.db.jobTemplate.deleteMany({ where: { parentId: { not: null } } });
      await prisma.db.jobTemplate.deleteMany({});
      await prisma.db.skill.updateMany({
        where: { id: { in: [competenceA, competenceB] } },
        data: { status: 'ACTIVE' },
      });
      await prisma.db.skill.deleteMany({ where: { tenantId: TENANT_B } });
    });
  });

  afterAll(async () => {
    // L'effacement passe ici sur des versions publiées : c'est aussi
    // l'épreuve de son ordre (voir `test/db.ts`).
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — la demande copie, elle ne référence pas
  // -------------------------------------------------------------------------

  describe('CA-1 — le contenu est copié dans la demande, qui en devient indépendante', () => {
    it('copie missions, expérience et exigences, et inscrit la provenance', async () => {
      const modele = await modelePublie();

      const creation = await creerDemande(modele.id);
      expect(creation.status).toBe(201);
      const demande = await lireDemande((creation.body as { id: string }).id);

      // La saisie l'emporte sur l'intitulé, le modèle remplit le reste.
      expect(demande.intitule).toBe('Développeur back-end — équipe paiements');
      expect(demande.missions).toBe(modele.missions);
      expect(demande.experienceMinAnnees).toBe(3);
      expect(
        demande.competences.map(({ competenceId, exigence, niveauMin }) => ({
          competenceId,
          exigence,
          niveauMin,
        })),
      ).toEqual([
        { competenceId: competenceA, exigence: 'REQUISE', niveauMin: 3 },
        { competenceId: competenceB, exigence: 'SOUHAITEE', niveauMin: 2 },
      ]);
      expect(demande.provenance).toEqual({ modeleId: modele.id, version: 1 });
    });

    it('modifier le modèle après coup ne touche pas la demande', async () => {
      const v1 = await modelePublie();
      const demandeId = ((await creerDemande(v1.id)).body as { id: string }).id;
      const avant = await lireDemande(demandeId);

      // Faire évoluer la fiche : nouvelle version, réécrite de fond en comble,
      // publiée ; puis retirer l'ancienne du catalogue.
      const v2 = (await gesteModele(v1.id, 'versions')).body as ModelePosteFiche;
      const reecriture = await modifierModele(
        v2.id,
        corpsModele({
          missions: 'Tout autre chose.',
          experienceMinAnnees: 8,
          competences: [{ competenceId: competenceB, exigence: 'REQUISE', niveauMin: 4 }],
        }),
      );
      expect(reecriture.status).toBe(200);
      expect((await gesteModele(v2.id, 'publier')).status).toBe(201);
      expect((await gesteModele(v1.id, 'archiver')).status).toBe(201);

      const apres = await lireDemande(demandeId);
      expect(apres.missions).toBe(avant.missions);
      expect(apres.experienceMinAnnees).toBe(avant.experienceMinAnnees);
      expect(apres.competences).toEqual(avant.competences);
      // La provenance reste celle de la naissance, pas la version d'aujourd'hui.
      expect(apres.provenance).toEqual({ modeleId: v1.id, version: 1 });
    });

    it('la demande porte ses propres lignes d’exigence, pas celles du modèle', async () => {
      const modele = await modelePublie();
      const demandeId = ((await creerDemande(modele.id)).body as { id: string }).id;

      const [duModele, deLaDemande] = await runWithTenant(TENANT_A, () =>
        Promise.all([
          prisma.db.jobTemplateSkill.count({ where: { templateId: modele.id } }),
          prisma.db.jobRequestSkill.count({ where: { jobRequestId: demandeId } }),
        ]),
      );
      expect(duModele).toBe(2);
      expect(deLaDemande).toBe(2);
    });

    it('la provenance est journalisée dès la création de la demande', async () => {
      const modele = await modelePublie();
      const demandeId = ((await creerDemande(modele.id)).body as { id: string }).id;

      await flushAuditEvents();
      const entree = await runWithoutTenant('lecture du journal (test)', () =>
        prisma.db.journalAudit.findFirst({
          where: { action: 'creer', resourceType: 'demande_poste', resourceId: demandeId },
        }),
      );
      expect(entree?.after).toMatchObject({ modeleId: modele.id, modeleVersion: 1 });
    });

    it('le pré-remplissage rend le contenu dans la forme du formulaire', async () => {
      const modele = await modelePublie();

      const reponse = await http()
        .get(url(`/postes/modeles/${modele.id}/pre-remplissage`))
        .set('Cookie', cookieChef);

      expect(reponse.status).toBe(200);
      const contenu = reponse.body as PreRemplissageDemandePoste;
      expect(contenu).toMatchObject({
        modeleId: modele.id,
        modeleVersion: 1,
        intitule: 'Développeur back-end',
        missions: modele.missions,
        experienceMinAnnees: 3,
      });
      expect(contenu.competences.map((c) => c.libelle)).toEqual(['TypeScript', 'PostgreSQL']);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — versionner
  // -------------------------------------------------------------------------

  describe('CA-2 — un modèle publié se versionne, les versions restent consultables', () => {
    it('un brouillon se modifie librement', async () => {
      const id = ((await creerModele(corpsModele())).body as ModelePosteFiche).id;

      const reponse = await modifierModele(id, corpsModele({ intitule: 'Développeuse back-end' }));

      expect(reponse.status).toBe(200);
      expect((reponse.body as ModelePosteFiche).intitule).toBe('Développeuse back-end');
      expect((reponse.body as ModelePosteFiche).version).toBe(1);
    });

    it('un modèle publié refuse la réécriture, et le refus nomme le statut', async () => {
      const modele = await modelePublie();

      const reponse = await modifierModele(modele.id, corpsModele({ intitule: 'Autre' }));

      expect(reponse.status).toBe(409);
      expect((reponse.body as { message: string }).message).toBe('modele-poste-fige');
      expect((await lireModele(modele.id)).body).toMatchObject({
        intitule: 'Développeur back-end',
      });
    });

    it('versionner ouvre une v2 en brouillon dans la même lignée, la v1 reste intacte', async () => {
      const v1 = await modelePublie();

      const reponse = await gesteModele(v1.id, 'versions');

      expect(reponse.status).toBe(201);
      const v2 = reponse.body as ModelePosteFiche;
      expect(v2.id).not.toBe(v1.id);
      expect(v2).toMatchObject({
        version: 2,
        ligneeId: v1.id,
        statut: 'BROUILLON',
        modifiable: true,
        intitule: v1.intitule,
        missions: v1.missions,
      });
      expect(v2.competences.map((c) => c.competenceId)).toEqual([competenceA, competenceB]);

      const relue = (await lireModele(v1.id)).body as ModelePosteFiche;
      expect(relue).toMatchObject({ version: 1, statut: 'PUBLIE' });
    });

    it('le rang suit la lignée : versionner la v1 quand la v2 existe donne la v3', async () => {
      const v1 = await modelePublie();
      await gesteModele(v1.id, 'versions');

      const reponse = await gesteModele(v1.id, 'versions');

      expect((reponse.body as ModelePosteFiche).version).toBe(3);
      expect((reponse.body as ModelePosteFiche).ligneeId).toBe(v1.id);
    });

    it('deux versionnements simultanés ne produisent pas deux fois le même rang', async () => {
      const v1 = await modelePublie();

      const reponses = await Promise.all([
        gesteModele(v1.id, 'versions'),
        gesteModele(v1.id, 'versions'),
      ]);

      const rangs = reponses
        .filter((r) => r.status === 201)
        .map((r) => (r.body as ModelePosteFiche).version);
      expect(new Set(rangs).size).toBe(rangs.length);
      const lignes = await runWithTenant(TENANT_A, () =>
        prisma.db.jobTemplate.findMany({
          where: { OR: [{ id: v1.id }, { parentId: v1.id }] },
          select: { version: true },
        }),
      );
      expect(new Set(lignes.map((l) => l.version)).size).toBe(lignes.length);
    });

    it('les versions précédentes restent consultables, la plus récente en tête', async () => {
      const v1 = await modelePublie();
      const v2 = (await gesteModele(v1.id, 'versions')).body as ModelePosteFiche;

      const reponse = await http()
        .get(url(`/postes/modeles/${v2.id}/versions`))
        .set('Cookie', cookieChef);

      expect(reponse.status).toBe(200);
      expect((reponse.body as ModelePosteLigne[]).map((l) => l.version)).toEqual([2, 1]);
    });

    it('la liste ne rend que la dernière version de chaque lignée, sauf demande expresse', async () => {
      const v1 = await modelePublie();
      const v2 = (await gesteModele(v1.id, 'versions')).body as ModelePosteFiche;

      const parDefaut = (await listerModeles()).body as ModelePosteLigne[];
      expect(parDefaut.map((l) => l.id)).toEqual([v2.id]);

      const toutes = (await listerModeles('?toutesVersions=true')).body as ModelePosteLigne[];
      expect(toutes.map((l) => l.id).sort()).toEqual([v1.id, v2.id].sort());
    });

    it('la base refuse la réécriture d’un modèle publié, service court-circuité', async () => {
      const modele = await modelePublie();

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.jobTemplate.update({ where: { id: modele.id }, data: { title: 'Autre' } }),
        ),
      ).rejects.toThrow(/se versionne/);
    });

    it('la base refuse d’ajouter une exigence sous un modèle publié', async () => {
      const modele = await modelePublie();

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.jobTemplateSkill.create({
            data: {
              tenantId: TENANT_A,
              templateId: modele.id,
              skillId: competenceArchivee,
              requirement: 'SOUHAITEE',
              minLevel: 1,
            },
          }),
        ),
      ).rejects.toThrow(/ne se réécrivent pas/);
    });

    it('la base refuse de rouvrir un modèle publié en brouillon', async () => {
      const modele = await modelePublie();

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.jobTemplate.update({ where: { id: modele.id }, data: { status: 'BROUILLON' } }),
        ),
      ).rejects.toThrow(/transition PUBLIE -> BROUILLON/);
    });

    it('publier une fiche vide est refusé', async () => {
      const id = (
        (await creerModele({ intitule: 'Fiche vide', competences: [] })).body as ModelePosteFiche
      ).id;

      const reponse = await gesteModele(id, 'publier');

      expect(reponse.status).toBe(422);
      expect(JSON.stringify(reponse.body)).toContain('modele-poste-vide');
    });

    it('publier deux fois est refusé : un modèle publié n’est plus un brouillon', async () => {
      const modele = await modelePublie();

      const reponse = await gesteModele(modele.id, 'publier');

      expect(reponse.status).toBe(409);
      expect((reponse.body as { message: string }).message).toBe('modele-poste-fige');
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — dupliquer
  // -------------------------------------------------------------------------

  describe('CA-3 — la copie est indépendante et modifiable', () => {
    it('ouvre une lignée neuve, en brouillon, que l’on peut réécrire', async () => {
      const source = await modelePublie();

      const reponse = await gesteModele(source.id, 'dupliquer', cookieRh, {
        intitule: 'Chef de projet technique',
      });

      expect(reponse.status).toBe(201);
      const copie = reponse.body as ModelePosteFiche;
      expect(copie).toMatchObject({
        intitule: 'Chef de projet technique',
        version: 1,
        statut: 'BROUILLON',
        modifiable: true,
        missions: source.missions,
      });
      expect(copie.ligneeId).toBe(copie.id);

      const reecriture = await modifierModele(
        copie.id,
        corpsModele({ intitule: 'Chef de projet technique', competences: [] }),
      );
      expect(reecriture.status).toBe(200);

      const relue = (await lireModele(source.id)).body as ModelePosteFiche;
      expect(relue.competences).toHaveLength(2);
      expect(relue.statut).toBe('PUBLIE');
    });

    it('dupliquer exige un intitulé', async () => {
      const source = await modelePublie();
      expect((await gesteModele(source.id, 'dupliquer')).status).toBe(422);
    });

    it('les demandes nées de la copie ne comptent pas dans l’usage de la source', async () => {
      const source = await modelePublie();
      const copie = (
        await gesteModele(source.id, 'dupliquer', cookieRh, { intitule: 'Chef de projet' })
      ).body as ModelePosteFiche;
      expect((await gesteModele(copie.id, 'publier')).status).toBe(201);
      expect((await creerDemande(copie.id)).status).toBe(201);

      expect(((await lireModele(source.id)).body as ModelePosteFiche).usage.demandesCount).toBe(0);
      expect(((await lireModele(copie.id)).body as ModelePosteFiche).usage.demandesCount).toBe(1);
    });

    it('versionner et dupliquer sont deux verbes au journal', async () => {
      const source = await modelePublie();
      await gesteModele(source.id, 'versions');
      await gesteModele(source.id, 'dupliquer', cookieRh, { intitule: 'Chef de projet' });

      expect(await journal('versionner')).toHaveLength(1);
      expect(await journal('dupliquer')).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — archiver
  // -------------------------------------------------------------------------

  describe('CA-4 — un modèle archivé ne se propose plus, les demandes restent inchangées', () => {
    it('n’est plus proposé à la création d’une demande', async () => {
      const modele = await modelePublie();
      const archivage = await gesteModele(modele.id, 'archiver');
      expect(archivage.status).toBe(201);
      expect((archivage.body as ModelePosteFiche).motifLectureSeule).toBe('MODELE_ARCHIVE');

      const choix = (await listerModeles('?statut=PUBLIE', cookieChef)).body as ModelePosteLigne[];
      expect(choix.map((l) => l.id)).not.toContain(modele.id);

      const preRemplissage = await http()
        .get(url(`/postes/modeles/${modele.id}/pre-remplissage`))
        .set('Cookie', cookieChef);
      expect(preRemplissage.status).toBe(409);
      expect((preRemplissage.body as { message: string }).message).toBe(
        'modele-poste-indisponible',
      );
    });

    it('le refus tient aussi par appel direct à la création d’une demande', async () => {
      const modele = await modelePublie();
      await gesteModele(modele.id, 'archiver');

      const reponse = await creerDemande(modele.id);

      expect(reponse.status).toBe(409);
      expect((reponse.body as { message: string }).message).toBe('modele-poste-indisponible');
    });

    it('un brouillon ne se propose pas non plus', async () => {
      const id = ((await creerModele(corpsModele())).body as ModelePosteFiche).id;
      expect((await creerDemande(id)).status).toBe(409);
    });

    it('les demandes déjà nées du modèle restent inchangées', async () => {
      const modele = await modelePublie();
      const demandeId = ((await creerDemande(modele.id)).body as { id: string }).id;
      const avant = await lireDemande(demandeId);

      await gesteModele(modele.id, 'archiver');

      const apres = await lireDemande(demandeId);
      expect(apres.missions).toBe(avant.missions);
      expect(apres.competences).toEqual(avant.competences);
      expect(apres.provenance).toEqual(avant.provenance);
    });

    it('l’archivage est consigné, et un brouillon s’archive aussi', async () => {
      const id = ((await creerModele(corpsModele())).body as ModelePosteFiche).id;

      expect((await gesteModele(id, 'archiver')).status).toBe(201);

      const entrees = await journal('archiver');
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.before).toEqual({ statut: 'BROUILLON' });
      expect(entrees[0]?.after).toEqual({ statut: 'ARCHIVE' });
    });

    it('il n’existe pas de suppression', async () => {
      const modele = await modelePublie();
      const reponse = await http()
        .delete(url(`/postes/modeles/${modele.id}`))
        .set('Cookie', cookieRh);
      expect(reponse.status).toBe(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — l'usage
  // -------------------------------------------------------------------------

  describe('CA-5 — le nombre de postes et leur délai moyen de recrutement', () => {
    it('un modèle jamais utilisé : zéro demande, et un délai absent plutôt que nul', async () => {
      const modele = await modelePublie();
      expect(modele.usage).toEqual({
        demandesCount: 0,
        pourvuesCount: 0,
        delaiMoyenCentiemesDeJour: null,
      });
    });

    it('compte toute la lignée, et ne fait la moyenne que sur les postes pourvus', async () => {
      const v1 = await modelePublie();
      const v2 = (await gesteModele(v1.id, 'versions')).body as ModelePosteFiche;
      await gesteModele(v2.id, 'publier');

      const depuisV1 = ((await creerDemande(v1.id)).body as { id: string }).id;
      const depuisV2 = ((await creerDemande(v2.id)).body as { id: string }).id;
      // Une troisième, jamais aboutie : elle compte dans les demandes, pas
      // dans le délai.
      expect((await creerDemande(v2.id)).status).toBe(201);

      const soumise = new Date('2026-09-01T08:00:00.000Z');
      const jours = (n: number) => new Date(soumise.getTime() + n * 24 * 60 * 60 * 1000);
      await pourvoirEnBase(depuisV1, soumise, jours(10));
      await pourvoirEnBase(depuisV2, soumise, jours(21));

      const attendu = { demandesCount: 3, pourvuesCount: 2, delaiMoyenCentiemesDeJour: 1550 };
      expect(((await lireModele(v1.id)).body as ModelePosteFiche).usage).toEqual(attendu);
      expect(((await lireModele(v2.id)).body as ModelePosteFiche).usage).toEqual(attendu);

      const ligne = ((await listerModeles()).body as ModelePosteLigne[]).find(
        (l) => l.id === v2.id,
      );
      expect(ligne?.usage).toEqual(attendu);
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — le référentiel
  // -------------------------------------------------------------------------

  describe('CA-6 — les compétences proviennent du référentiel', () => {
    it('refuse une compétence inconnue', async () => {
      const reponse = await creerModele(
        corpsModele({
          competences: [
            {
              competenceId: '01930000-0000-7000-8000-00000000dead',
              exigence: 'REQUISE',
              niveauMin: 2,
            },
          ],
        }),
      );
      expect(reponse.status).toBe(422);
      expect(JSON.stringify(reponse.body)).toContain('modele-poste-competence-inconnue');
    });

    it('refuse une compétence archivée à la saisie', async () => {
      const reponse = await creerModele(
        corpsModele({
          competences: [{ competenceId: competenceArchivee, exigence: 'REQUISE', niveauMin: 2 }],
        }),
      );
      expect(reponse.status).toBe(422);
      expect(JSON.stringify(reponse.body)).toContain('modele-poste-competence-inconnue');
    });

    it('refuse une compétence d’une autre entreprise comme inconnue', async () => {
      const deB = await runWithTenant(TENANT_B, () =>
        prisma.db.skill.create({
          data: {
            tenantId: TENANT_B,
            label: 'Compétence de B',
            labelNormalized: '',
            category: 'TECHNIQUE',
          },
          select: { id: true },
        }),
      );
      const reponse = await creerModele(
        corpsModele({ competences: [{ competenceId: deB.id, exigence: 'REQUISE', niveauMin: 2 }] }),
      );
      expect(reponse.status).toBe(422);
    });

    it('refuse un niveau au-delà de l’échelle de l’entreprise, en 422 et non en 500', async () => {
      // L'échelle par défaut est à 4 (`HRP-105`) ; le schéma, lui, borne à 10.
      const reponse = await creerModele(
        corpsModele({
          competences: [{ competenceId: competenceA, exigence: 'REQUISE', niveauMin: 5 }],
        }),
      );
      expect(reponse.status).toBe(422);
      expect(JSON.stringify(reponse.body)).toContain('modele-poste-niveau-hors-echelle');
      expect(JSON.stringify(reponse.body)).toContain('"maximum":4');
    });

    it('refuse la même compétence deux fois', async () => {
      const reponse = await creerModele(
        corpsModele({
          competences: [
            { competenceId: competenceA, exigence: 'REQUISE', niveauMin: 2 },
            { competenceId: competenceA, exigence: 'SOUHAITEE', niveauMin: 1 },
          ],
        }),
      );
      expect(reponse.status).toBe(422);
      expect(JSON.stringify(reponse.body)).toContain('modele-poste-competence-en-double');
    });

    it('une compétence archivée depuis reste affichée, marquée, jamais filtrée', async () => {
      const modele = await modelePublie();
      await runWithTenant(TENANT_A, () =>
        prisma.db.skill.update({ where: { id: competenceB }, data: { status: 'ARCHIVED' } }),
      );

      const fiche = (await lireModele(modele.id)).body as ModelePosteFiche;

      expect(fiche.competences.map((c) => [c.libelle, c.competenceArchivee])).toEqual([
        ['TypeScript', false],
        ['PostgreSQL', true],
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // CA-7 — la lecture seule
  // -------------------------------------------------------------------------

  describe('CA-7 — sans permission de configuration, l’écran est en lecture seule', () => {
    it('le manager lit, et le serveur dit pourquoi il ne peut pas écrire', async () => {
      const id = ((await creerModele(corpsModele())).body as ModelePosteFiche).id;

      const reponse = await lireModele(id, cookieChef);

      expect(reponse.status).toBe(200);
      expect(reponse.body).toMatchObject({
        modifiable: false,
        motifLectureSeule: 'DROIT_MANQUANT',
      });

      const liste = (await listerModeles('', cookieChef)).body as ModelePosteLigne[];
      expect(liste.every((l) => !l.modifiable && l.motifLectureSeule === 'DROIT_MANQUANT')).toBe(
        true,
      );
    });

    it('le responsable RH lit un brouillon comme modifiable, un publié comme à versionner', async () => {
      const brouillon = ((await creerModele(corpsModele())).body as ModelePosteFiche).id;
      const publie = await modelePublie({ intitule: 'Analyste de données' });

      expect((await lireModele(brouillon)).body).toMatchObject({
        modifiable: true,
        motifLectureSeule: null,
      });
      expect((await lireModele(publie.id)).body).toMatchObject({
        modifiable: false,
        motifLectureSeule: 'MODELE_PUBLIE',
      });
    });

    it('le manager ne peut écrire par aucun geste', async () => {
      const modele = await modelePublie();

      expect((await creerModele(corpsModele(), cookieChef)).status).toBe(403);
      expect((await modifierModele(modele.id, corpsModele(), cookieChef)).status).toBe(403);
      for (const geste of ['publier', 'archiver', 'versions']) {
        expect((await gesteModele(modele.id, geste, cookieChef)).status).toBe(403);
      }
      expect(
        (await gesteModele(modele.id, 'dupliquer', cookieChef, { intitule: 'Copie' })).status,
      ).toBe(403);
    });

    it('l’administrateur crée un modèle et lit les intitulés proposés', async () => {
      const admin = (
        await auth.createUser({ tenantId: TENANT_A, email: 'adm@a.tn', password: MOT_DE_PASSE })
      ).id;
      await runWithTenant(TENANT_A, () =>
        app.get(RoleAssignmentService).assignSystemRole(admin, ROLES.TENANT_ADMIN),
      );
      const cookie = `hrp_session=${(await auth.ouvrirSession(admin)).token}`;

      expect((await creerModele(corpsModele(), cookie)).status).toBe(201);
      const intitules = await request(app.getHttpServer())
        .get(url('/postes/modeles/referentiel'))
        .set('Cookie', cookie);
      expect(intitules.status).toBe(200);
      expect(intitules.body).toHaveProperty('roles');
    });

    it('un salarié sans rôle n’ouvre pas le catalogue', async () => {
      expect((await listerModeles('', cookieEmploye)).status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------
  // Isolation et audit
  // -------------------------------------------------------------------------

  describe('isolation et audit', () => {
    it('un modèle d’une autre entreprise répond 404', async () => {
      const deB = await runWithTenant(TENANT_B, () =>
        prisma.db.jobTemplate.create({
          data: { tenantId: TENANT_B, title: 'Fiche de B', version: 1 },
          select: { id: true },
        }),
      );

      expect((await lireModele(deB.id)).status).toBe(404);
      expect((await gesteModele(deB.id, 'versions')).status).toBe(404);
      expect((await creerDemande(deB.id)).status).toBe(404);
    });

    it('un identifiant mal formé répond 404 et non 400', async () => {
      expect((await lireModele('pas-un-uuid')).status).toBe(404);
    });

    it('création, versionnement et archivage sont consignés avec leur acteur', async () => {
      const v1 = await modelePublie();
      const v2 = (await gesteModele(v1.id, 'versions')).body as ModelePosteFiche;
      await gesteModele(v1.id, 'archiver');

      const [creations, versions, archivages] = await Promise.all([
        journal('creer'),
        journal('versionner'),
        journal('archiver'),
      ]);
      expect(creations).toHaveLength(1);
      expect(creations[0]?.actorUserId).not.toBeNull();
      expect(versions[0]?.after).toMatchObject({ id: v2.id, version: 2, ligneeId: v1.id });
      expect(archivages[0]?.resourceId).toBe(v1.id);
    });

    it('un brouillon réenregistré à l’identique ne laisse aucune trace « modifier »', async () => {
      const id = ((await creerModele(corpsModele())).body as ModelePosteFiche).id;

      await modifierModele(id, corpsModele());

      expect(await journal('modifier')).toHaveLength(0);
    });
  });
});
