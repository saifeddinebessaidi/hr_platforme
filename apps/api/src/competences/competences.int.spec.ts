import {
  ROLES,
  type CompetenceDetenue,
  type CompetenceFiche,
  type CompetencesDuDossier,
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
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Référentiel de compétences (`HRP-105`, `EXI-POS-03`).
 *
 * Ce que cette suite éprouve, et qu'aucune autre ne peut éprouver :
 *
 *  • **`CA-1`** — l'unicité du libellé est tenue **par la base**, accents,
 *    casse et ligatures compris ; c'est ce point qui a fait renoncer à une
 *    normalisation écrite en TypeScript (voir `hrp_normaliser_libelle`) ;
 *  • **`CA-5`** — une compétence citée ne se supprime pas, et le refus dit
 *    combien de lignes la citent ;
 *  • **`CA-6`** — la fusion reporte les associations, et **tranche** quand
 *    un employé détient les deux ;
 *  • **`CA-7`** — l'employé déclare, mais ne retouche pas ce que son manager
 *    a validé, et c'est le **serveur** qui le refuse.
 */
const MOT_DE_PASSE = 'MotDePasseAssezLong!1';

describe('Compétences — HRP-105', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  let cookieRh: string;
  let cookieManager: string;
  let cookieEmploye: string;
  let employeId: string;
  let chefId: string;

  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  const creerCompetence = (corps: object, cookie: string) =>
    request(app.getHttpServer()).post(url('/competences')).set('Cookie', cookie).send(corps);

  const enregistrer = (dossier: string, corps: object, cookie: string) =>
    request(app.getHttpServer())
      .post(url(`/employes/${dossier}/competences`))
      .set('Cookie', cookie)
      .send(corps);

  /** Une ligne déclarée par l'employé avant décembre 2026 : il ne peut plus en créer. */
  const ancienneDeclaration = (competenceId: string, niveau: number) =>
    runWithTenant(TENANT_A, async () => {
      await prisma.db.employeeSkill.create({
        data: {
          tenantId: TENANT_A,
          employeeId: employeId,
          skillId: competenceId,
          level: niveau,
          source: 'EMPLOYE',
          assessedOn: new Date('2026-06-01T00:00:00.000Z'),
        },
      });
    });

  const lire = (dossier: string, cookie: string) =>
    request(app.getHttpServer())
      .get(url(`/employes/${dossier}/competences`))
      .set('Cookie', cookie);

  const journalDe = async (action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { action, resourceType: { startsWith: 'competence' } },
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
    attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employeeSkill.deleteMany({});
      await prisma.db.skill.updateMany({
        where: {},
        data: { mergedIntoId: null, status: 'ACTIVE' },
      });
      await prisma.db.skill.deleteMany({});
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.user.deleteMany({});
    });
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
    const rh = await compte('rh@a.tn');
    const manager = await compte('manager@a.tn');
    const employe = await compte('employe@a.tn');

    let socle: { siteId: string; departementId: string } = { siteId: '', departementId: '' };
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(manager, ROLES.MANAGER);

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
      const dep = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });
      socle = { siteId: site.id, departementId: dep.id };
    });

    const creerDossier = (surcharge: Record<string, unknown>) =>
      runWithTenant(TENANT_A, () =>
        prisma.db.employee.create({
          data: {
            tenantId: TENANT_A,
            employeeNumber: 'E-000',
            firstName: 'Amina',
            lastName: 'Ben Salah',
            workEmail: 'amina@a.tn',
            jobTitle: 'Développeuse',
            departmentId: socle.departementId,
            siteId: socle.siteId,
            status: 'ACTIVE',
            hireDate: new Date('2026-03-01T00:00:00.000Z'),
            ...surcharge,
          },
          select: { id: true },
        }),
      );

    chefId = (
      await creerDossier({
        employeeNumber: 'M-001',
        firstName: 'Sami',
        lastName: 'Trabelsi',
        workEmail: 'sami@a.tn',
        userId: manager,
      })
    ).id;
    employeId = (
      await creerDossier({ employeeNumber: 'E-001', userId: employe, managerId: chefId })
    ).id;

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieManager = await cookie(manager);
    cookieEmploye = await cookie(employe);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — le référentiel
  // -------------------------------------------------------------------------

  describe('CA-1 — un libellé unique dans l’entreprise', () => {
    it('crée une compétence avec libellé, catégorie et description', async () => {
      const reponse = await creerCompetence(
        { libelle: 'JavaScript', categorie: 'TECHNIQUE', description: 'Langage du web' },
        cookieRh,
      ).expect(201);

      const fiche = reponse.body as CompetenceFiche;
      expect(fiche).toMatchObject({
        libelle: 'JavaScript',
        categorie: 'TECHNIQUE',
        archivee: false,
        employesCount: 0,
      });
    });

    it('refuse un doublon à la casse et aux accents près, en nommant celle qui existe', async () => {
      await creerCompetence({ libelle: 'Électricité', categorie: 'TECHNIQUE' }, cookieRh).expect(
        201,
      );

      const refus = await creerCompetence(
        { libelle: '  ELECTRICITE  ', categorie: 'METIER' },
        cookieRh,
      ).expect(409);

      // Le refus **nomme** la compétence déjà là : on venait créer « JS », on
      // apprend que « JavaScript » existe (`HRP-061`).
      expect(refus.body.details?.[0]).toMatchObject({
        field: 'libelle',
        rule: 'libelle-deja-pris',
      });
      expect(refus.body.details?.[0]?.params?.libelle).toBe('Électricité');
    });

    it('refuse aussi un doublon de ligature — le cas qui a décidé l’implantation', async () => {
      // `unaccent` déplie `œ` en `oe`, pas `NFD`. Une normalisation écrite en
      // TypeScript aurait laissé passer la création **puis** reçu une
      // violation d'unicité brute de la base. C'est pourquoi la seule
      // définition est `hrp_normaliser_libelle`.
      await creerCompetence({ libelle: 'Maîtrise d’œuvre', categorie: 'METIER' }, cookieRh).expect(
        201,
      );
      await creerCompetence({ libelle: "Maitrise d'oeuvre", categorie: 'METIER' }, cookieRh).expect(
        409,
      );
    });

    it('réserve la tenue du référentiel : un manager ne crée pas', async () => {
      await creerCompetence({ libelle: 'Rust', categorie: 'TECHNIQUE' }, cookieManager).expect(403);
      await creerCompetence({ libelle: 'Rust', categorie: 'TECHNIQUE' }, cookieEmploye).expect(403);
    });

    it('consigne la création', async () => {
      await creerCompetence({ libelle: 'Go', categorie: 'TECHNIQUE' }, cookieRh).expect(201);
      const journal = await journalDe('creer');
      expect(journal).toHaveLength(1);
      expect(journal[0]?.after).toMatchObject({ libelle: 'Go' });
    });
  });

  // -------------------------------------------------------------------------
  // CA-2, CA-3, CA-7 — les compétences d'un dossier
  // -------------------------------------------------------------------------

  describe('CA-2 / CA-3 — niveau, source et confirmation', () => {
    let competenceId: string;

    beforeEach(async () => {
      const fiche = await creerCompetence({ libelle: 'SQL', categorie: 'TECHNIQUE' }, cookieRh);
      competenceId = (fiche.body as CompetenceFiche).id;
    });

    it('inscrit « MANAGER » et confirme quand le manager renseigne', async () => {
      const reponse = await enregistrer(employeId, { competenceId, niveau: 3 }, cookieManager);
      expect(reponse.status).toBe(201);

      const detenue = reponse.body as CompetenceDetenue;
      expect(detenue.source).toBe('MANAGER');
      // `CA-3` — la confirmation se **lit** : par qui, et quand.
      expect(detenue.confirmeeParNom).toBe('Sami Trabelsi');
      expect(detenue.confirmeeLe).not.toBeNull();
    });

    it('n’accepte jamais la source du client', async () => {
      // Le schéma est `.strict()` : s'annoncer « MANAGER » n'est pas ignoré,
      // c'est refusé — le client qui l'envoie croit que ça sert.
      await enregistrer(employeId, { competenceId, niveau: 2, source: 'RH' }, cookieManager).expect(
        422,
      );
    });

    it('refuse un niveau hors de l’échelle de l’entreprise', async () => {
      const refus = await enregistrer(employeId, { competenceId, niveau: 9 }, cookieRh);
      expect(refus.status).toBe(422);
      expect(refus.body.details?.[0]).toMatchObject({ rule: 'niveau-hors-echelle' });
    });

    it('rend l’échelle avec les compétences, pour que l’écran sache la dessiner', async () => {
      const reponse = await lire(employeId, cookieRh).expect(200);
      expect((reponse.body as CompetencesDuDossier).niveauMax).toBe(4);
    });
  });

  describe('L’employé consulte ses compétences, il ne les écrit pas', () => {
    let competenceId: string;

    beforeEach(async () => {
      const fiche = await creerCompetence({ libelle: 'Docker', categorie: 'TECHNIQUE' }, cookieRh);
      competenceId = (fiche.body as CompetenceFiche).id;
    });

    it('n’a plus de porte pour déclarer, et reçoit 403 par celle des dossiers', async () => {
      await request(app.getHttpServer())
        .post(url('/moi/competences'))
        .set('Cookie', cookieEmploye)
        .send({ competenceId, niveau: 2 })
        .expect(404);
      await enregistrer(employeId, { competenceId, niveau: 2 }, cookieEmploye).expect(403);
      expect((await lire(employeId, cookieRh).expect(200)).body.competences).toEqual([]);
    });

    it('refuse aussi au manager d’écrire sur son propre dossier', async () => {
      const refus = await enregistrer(chefId, { competenceId, niveau: 4 }, cookieManager);
      expect(refus.status).toBe(403);
      expect(refus.body.details?.[0]).toMatchObject({ rule: 'competence-lecture-seule' });
    });

    it('lit ses compétences en lecture seule', async () => {
      await enregistrer(employeId, { competenceId, niveau: 3 }, cookieManager).expect(201);

      const reponse = await request(app.getHttpServer())
        .get(url('/moi/competences'))
        .set('Cookie', cookieEmploye)
        .expect(200);

      const dossier = reponse.body as CompetencesDuDossier;
      expect(dossier.modifiable).toBe(false);
      expect(dossier.competences[0]).toMatchObject({
        niveau: 3,
        modifiable: false,
        motifLectureSeule: 'DROIT_MANQUANT',
      });
      expect((await lire(employeId, cookieManager).expect(200)).body.modifiable).toBe(true);
    });

    it('laisse le manager défaire sa propre validation', async () => {
      await enregistrer(employeId, { competenceId, niveau: 3 }, cookieManager).expect(201);
      const reponse = await enregistrer(employeId, { competenceId, niveau: 1 }, cookieManager);
      expect(reponse.status).toBe(201);
      expect((reponse.body as CompetenceDetenue).niveau).toBe(1);
    });

    it('répond 404 — jamais 403 — sur le dossier d’un collègue', async () => {
      // Hors relation, le dossier n'existe pas pour l'appelant (`HRP-011`).
      await lire(chefId, cookieEmploye).expect(404);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 / CA-6 — citation et fusion
  // -------------------------------------------------------------------------

  describe('CA-5 — une compétence citée ne se supprime pas', () => {
    it('refuse la suppression en disant combien de lignes la citent', async () => {
      const fiche = await creerCompetence({ libelle: 'Python', categorie: 'TECHNIQUE' }, cookieRh);
      const competenceId = (fiche.body as CompetenceFiche).id;
      await enregistrer(employeId, { competenceId, niveau: 2 }, cookieRh).expect(201);

      const refus = await request(app.getHttpServer())
        .delete(url(`/competences/${competenceId}`))
        .set('Cookie', cookieRh)
        .expect(409);

      expect(refus.body.details?.[0]).toMatchObject({
        rule: 'competence-citee',
        params: { citations: 1 },
      });
    });

    it('laisse supprimer une compétence que personne ne cite', async () => {
      const fiche = await creerCompetence({ libelle: 'COBOL', categorie: 'TECHNIQUE' }, cookieRh);
      await request(app.getHttpServer())
        .delete(url(`/competences/${(fiche.body as CompetenceFiche).id}`))
        .set('Cookie', cookieRh)
        .expect(204);
    });

    it('archive au lieu de supprimer, et une archivée ne s’associe plus', async () => {
      const fiche = await creerCompetence({ libelle: 'Perl', categorie: 'TECHNIQUE' }, cookieRh);
      const competenceId = (fiche.body as CompetenceFiche).id;

      await request(app.getHttpServer())
        .post(url(`/competences/${competenceId}/archiver`))
        .set('Cookie', cookieRh)
        .expect(201);

      const refus = await enregistrer(employeId, { competenceId, niveau: 2 }, cookieRh);
      expect(refus.status).toBe(409);
      expect(refus.body.details?.[0]).toMatchObject({ rule: 'competence-archivee' });
    });
  });

  describe('CA-6 — la fusion reporte les associations', () => {
    let js: string;
    let javascript: string;

    beforeEach(async () => {
      js = (
        (await creerCompetence({ libelle: 'JS', categorie: 'TECHNIQUE' }, cookieRh))
          .body as CompetenceFiche
      ).id;
      javascript = (
        (await creerCompetence({ libelle: 'JavaScript', categorie: 'TECHNIQUE' }, cookieRh))
          .body as CompetenceFiche
      ).id;
    });

    const fusionner = (conservee: string, absorbee: string) =>
      request(app.getHttpServer())
        .post(url(`/competences/${conservee}/fusionner`))
        .set('Cookie', cookieRh)
        .send({ absorbeeId: absorbee });

    it('déplace l’association quand l’employé ne détient que l’absorbée', async () => {
      await enregistrer(employeId, { competenceId: js, niveau: 3 }, cookieRh).expect(201);

      await fusionner(javascript, js).expect(201);

      const reponse = await lire(employeId, cookieRh).expect(200);
      const competences = (reponse.body as CompetencesDuDossier).competences;
      expect(competences).toHaveLength(1);
      expect(competences[0]).toMatchObject({ competenceId: javascript, niveau: 3 });
    });

    it('tranche quand l’employé détient les deux, et garde la mieux sourcée', async () => {
      // L'employé s'attribue 4 sur l'absorbée, son manager lui reconnaît 2 sur
      // la conservée. C'est **la source** qui l'emporte, pas le niveau : un
      // niveau auto-déclaré n'efface pas une observation du manager.
      await ancienneDeclaration(js, 4);
      await enregistrer(employeId, { competenceId: javascript, niveau: 2 }, cookieManager).expect(
        201,
      );

      await fusionner(javascript, js).expect(201);

      const reponse = await lire(employeId, cookieRh).expect(200);
      const competences = (reponse.body as CompetencesDuDossier).competences;
      expect(competences).toHaveLength(1);
      expect(competences[0]).toMatchObject({ niveau: 2, source: 'MANAGER' });
    });

    it('archive l’absorbée et dit où elle est partie', async () => {
      await fusionner(javascript, js).expect(201);

      const liste = await request(app.getHttpServer())
        .get(url('/competences?inclureArchivees=true'))
        .set('Cookie', cookieRh)
        .expect(200);

      const absorbee = (liste.body as CompetenceFiche[]).find((c) => c.id === js);
      expect(absorbee).toMatchObject({ archivee: true, fusionneeDansId: javascript });
    });

    it('n’expose plus l’absorbée dans la liste courante', async () => {
      await fusionner(javascript, js).expect(201);

      const liste = await request(app.getHttpServer())
        .get(url('/competences'))
        .set('Cookie', cookieRh)
        .expect(200);

      expect((liste.body as CompetenceFiche[]).map((c) => c.id)).not.toContain(js);
    });

    it('refuse de fusionner une compétence avec elle-même', async () => {
      await fusionner(js, js).expect(422);
    });

    it('refuse de fusionner vers une compétence archivée', async () => {
      await request(app.getHttpServer())
        .post(url(`/competences/${javascript}/archiver`))
        .set('Cookie', cookieRh)
        .expect(201);

      await fusionner(javascript, js).expect(409);
    });

    it('consigne la fusion sous un verbe propre, avec le nombre reporté', async () => {
      await enregistrer(employeId, { competenceId: js, niveau: 3 }, cookieRh).expect(201);
      await viderLeJournalDAudit(prisma);

      await fusionner(javascript, js).expect(201);

      const journal = await journalDe('fusionner');
      expect(journal).toHaveLength(1);
      expect(journal[0]?.after).toMatchObject({
        absorbeeId: js,
        absorbeeLibelle: 'JS',
        associationsReportees: 1,
      });
    });

    it('réserve la fusion au référentiel : un manager ne fusionne pas', async () => {
      await request(app.getHttpServer())
        .post(url(`/competences/${javascript}/fusionner`))
        .set('Cookie', cookieManager)
        .send({ absorbeeId: js })
        .expect(403);
    });
  });

  // -------------------------------------------------------------------------
  // Modification d'une compétence, retrait d'une ligne, fusion qui absorbe
  // -------------------------------------------------------------------------

  describe('CA-1 — modifier une compétence du référentiel', () => {
    const modifier = (id: string, corps: object, cookie = cookieRh) =>
      request(app.getHttpServer())
        .patch(url(`/competences/${id}`))
        .set('Cookie', cookie)
        .send(corps);

    let competenceId: string;

    beforeEach(async () => {
      competenceId = (
        (
          await creerCompetence(
            { libelle: 'Kotlin', categorie: 'TECHNIQUE', description: 'Langage JVM' },
            cookieRh,
          )
        ).body as CompetenceFiche
      ).id;
    });

    it('renomme, recatégorise et décrit, et ne consigne que ce qui a changé', async () => {
      const fiche = (
        await modifier(competenceId, {
          libelle: 'Kotlin (JVM)',
          categorie: 'METIER',
          description: 'Langage de la JVM',
        }).expect(200)
      ).body as CompetenceFiche;
      expect(fiche).toMatchObject({
        libelle: 'Kotlin (JVM)',
        categorie: 'METIER',
        description: 'Langage de la JVM',
      });

      const [entree] = await journalDe('modifier');
      expect(entree).toMatchObject({
        resourceType: 'competence',
        before: { libelle: 'Kotlin', categorie: 'TECHNIQUE', description: 'Langage JVM' },
        after: { libelle: 'Kotlin (JVM)', categorie: 'METIER', description: 'Langage de la JVM' },
      });
    });

    it('rend au journal une description absente comme une chaîne vide, jamais nulle', async () => {
      const sansDescription = (
        (await creerCompetence({ libelle: 'Elixir', categorie: 'TECHNIQUE' }, cookieRh))
          .body as CompetenceFiche
      ).id;
      await modifier(sansDescription, { description: 'Langage BEAM' }).expect(200);
      const [entree] = await journalDe('modifier');
      expect(entree).toMatchObject({
        before: { description: '' },
        after: { description: 'Langage BEAM' },
      });
    });

    it('ne consigne rien quand rien n’a changé (HRP-039)', async () => {
      await modifier(competenceId, { libelle: 'Kotlin' }).expect(200);
      await modifier(competenceId, {}).expect(200);
      expect(await journalDe('modifier')).toEqual([]);
    });

    it('refuse un libellé déjà pris par une autre compétence', async () => {
      await creerCompetence({ libelle: 'Scala', categorie: 'TECHNIQUE' }, cookieRh).expect(201);
      const refus = await modifier(competenceId, { libelle: 'SCALA' }).expect(409);
      expect(refus.body.details?.[0]).toMatchObject({
        rule: 'libelle-deja-pris',
        params: { libelle: 'Scala' },
      });
    });

    it('répond 404 sur une compétence inconnue, et 403 à un manager', async () => {
      await modifier('01930000-0000-7000-8000-00000000cafe', { libelle: 'X y' }).expect(404);
      await modifier(competenceId, { libelle: 'Kotlin 2' }, cookieManager).expect(403);
    });
  });

  describe('CA-7 — retirer une ligne de compétence', () => {
    const retirer = (dossier: string, ligneId: string, cookie: string) =>
      request(app.getHttpServer())
        .delete(url(`/employes/${dossier}/competences/${ligneId}`))
        .set('Cookie', cookie);

    let competenceId: string;

    beforeEach(async () => {
      competenceId = (
        (await creerCompetence({ libelle: 'Rust', categorie: 'TECHNIQUE' }, cookieRh))
          .body as CompetenceFiche
      ).id;
    });

    it('retire la ligne, répond 204 sans corps et consigne ce qui a été retiré', async () => {
      const ligne = (
        await enregistrer(employeId, { competenceId, niveau: 2 }, cookieRh).expect(201)
      ).body as CompetenceDetenue;
      const reponse = await retirer(employeId, ligne.id, cookieRh).expect(204);
      expect(reponse.text).toBe('');
      expect((await lire(employeId, cookieRh).expect(200)).body.competences).toEqual([]);

      const [entree] = await journalDe('supprimer');
      expect(entree).toMatchObject({
        resourceId: employeId,
        before: { ligneId: ligne.id, competenceId, niveau: 2 },
      });
    });

    it('refuse à l’employé de retirer une compétence', async () => {
      const ligne = (
        await enregistrer(employeId, { competenceId, niveau: 3 }, cookieManager).expect(201)
      ).body as CompetenceDetenue;
      await retirer(employeId, ligne.id, cookieEmploye).expect(403);
    });

    it('répond 404 sur une ligne inconnue ou portée par un autre dossier', async () => {
      const ligne = (await enregistrer(chefId, { competenceId, niveau: 2 }, cookieRh).expect(201))
        .body as CompetenceDetenue;
      await retirer(employeId, ligne.id, cookieRh).expect(404);
      await retirer(employeId, '01930000-0000-7000-8000-00000000cafe', cookieRh).expect(404);
    });

    it('refuse au salarié la ligne d’un collègue', async () => {
      const ligne = (await enregistrer(chefId, { competenceId, niveau: 2 }, cookieRh).expect(201))
        .body as CompetenceDetenue;
      await retirer(chefId, ligne.id, cookieEmploye).expect(403);
    });
  });

  describe('CA-6 — la fusion retient l’absorbée quand elle est la mieux sourcée', () => {
    it('reporte le niveau et la source de l’absorbée sur la ligne conservée', async () => {
      const conservee = (
        (await creerCompetence({ libelle: 'Go', categorie: 'TECHNIQUE' }, cookieRh))
          .body as CompetenceFiche
      ).id;
      const absorbee = (
        (await creerCompetence({ libelle: 'Golang', categorie: 'TECHNIQUE' }, cookieRh))
          .body as CompetenceFiche
      ).id;
      // L'employé déclare 4 sur la conservée ; son manager observe 2 sur
      // l'absorbée. La source l'emporte : c'est l'absorbée qui est retenue.
      await ancienneDeclaration(conservee, 4);
      await enregistrer(employeId, { competenceId: absorbee, niveau: 2 }, cookieManager).expect(
        201,
      );

      await request(app.getHttpServer())
        .post(url(`/competences/${conservee}/fusionner`))
        .set('Cookie', cookieRh)
        .send({ absorbeeId: absorbee })
        .expect(201);

      const competences = (
        (await lire(employeId, cookieRh).expect(200)).body as CompetencesDuDossier
      ).competences;
      expect(competences).toHaveLength(1);
      expect(competences[0]).toMatchObject({
        competenceId: conservee,
        niveau: 2,
        source: 'MANAGER',
      });
    });
  });

  // -------------------------------------------------------------------------
  // Autorisation — la portée fait le partage
  // -------------------------------------------------------------------------

  describe('La portée fait le partage, la relation décide du geste', () => {
    it('laisse le manager lire le dossier de son collaborateur', async () => {
      await lire(employeId, cookieManager).expect(200);
    });

    it('laisse les RH lire tout dossier de l’entreprise', async () => {
      await lire(chefId, cookieRh).expect(200);
    });
  });
});
