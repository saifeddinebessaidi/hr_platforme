import {
  PONDERATIONS_CORRESPONDANCE_PAR_DEFAUT,
  ROLES,
  type ApercuCandidatsInterne,
  type CorrespondancePoste,
  type PonderationsCorrespondanceFiche,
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
 * Correspondance interne — aperçu (`HRP-107`), moteur (`HRP-110`) et liste
 * classée (`HRP-111`).
 *
 * Trois tickets, une seule question — « qui, dans la maison, correspond à ce
 * poste ? » —, et un seul moteur : c'est pourquoi ils s'éprouvent ensemble.
 *
 *  • `HRP-107` **`CA-3`** — l'aperçu est un compte, jamais une liste ; sans
 *    compétence requise il vaut `null` ; il ne prend **aucun** sélecteur de
 *    population, et la portée du manager ne le réduit pas ;
 *  • `HRP-110` **`CA-1`** — le score n'est jamais seul : contributions,
 *    présentes, manquantes et écarts voyagent avec lui ;
 *  • **`CA-2`** — une composante sans objet change le dénominateur ;
 *  • **`CA-3`** — les pondérations se configurent, leur somme est tenue au
 *    schéma, au service et en base, et le changement est audité ;
 *  • **`CA-4`** — aucune exclusion : un dossier sans aucune compétence figure,
 *    classé en dernier ;
 *  • **`CA-7`** — les partis ne sont pas classés ;
 *  • `HRP-111` — la liste exige sa propre permission, sa consultation est
 *    tracée **sans recopier la liste**, le filtre resserre sans toucher aux
 *    scores, aucun seuil n'est accepté, et l'invitation ne crée rien.
 */
const MOT_DE_PASSE = 'MotDePasseAssezLong!1';

describe('Correspondance interne — HRP-107, HRP-110, HRP-111', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  let cookieRh: string;
  let cookieChef: string;
  let compteSalarie: string;
  let cookieSalarie: string;
  let chefId: string;
  let salarieId: string;
  let prochesId: string;
  let novicesId: string;
  let partiId: string;
  let departementId: string;
  let autreDepartementId: string;
  let competenceId: string;
  let competenceSouhaiteeId: string;

  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const http = () => request(app.getHttpServer());

  /** Une demande portant ces exigences, créée par le manager. */
  const demande = async (competences: object[]) => {
    const creation = await http().post(url('/postes/demandes')).set('Cookie', cookieChef).send({
      intitule: 'Tech lead',
      departementId,
      managerRecruteurId: chefId,
      typeContrat: 'CDI',
      motif: 'CREATION',
      competences,
    });
    expect(creation.status).toBe(201);
    return (creation.body as { id: string }).id;
  };

  const requise = (niveauMin = 3) => ({ competenceId, exigence: 'REQUISE', niveauMin });

  const correspondance = (id: string, cookie = cookieRh, query = '') =>
    http()
      .get(url(`/postes/demandes/${id}/correspondance${query}`))
      .set('Cookie', cookie);

  const ponderations = (corps: object, cookie = cookieRh) =>
    http().put(url('/postes/correspondance/ponderations')).set('Cookie', cookie).send(corps);

  const journalDe = async (action: string, resourceType: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { action, resourceType },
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
      await prisma.db.notification.deleteMany({});
      await prisma.db.jobMatchWeighting.deleteMany({});
      await prisma.db.jobRequest.deleteMany({});
      await prisma.db.workflow.deleteMany({});
      await prisma.db.employeeSkill.deleteMany({});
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
    const compteChef = await compte('chef@a.tn');
    compteSalarie = await compte('salarie@a.tn');

    let siteId = '';
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(compteChef, ROLES.MANAGER);
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);

      siteId = (
        await prisma.db.site.create({
          data: {
            tenantId: TENANT_A,
            code: 'TUNIS',
            name: 'Siège',
            country: 'TN',
            city: 'Tunis',
            timeZone: 'Africa/Tunis',
          },
          select: { id: true },
        })
      ).id;
      departementId = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
          select: { id: true },
        })
      ).id;
      autreDepartementId = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'FIN', name: 'Finance' },
          select: { id: true },
        })
      ).id;
      const competence = (label: string) =>
        prisma.db.skill.create({
          data: {
            tenantId: TENANT_A,
            label,
            labelNormalized: label.toLowerCase(),
            category: 'TECHNIQUE',
          },
          select: { id: true },
        });
      competenceId = (await competence('TypeScript')).id;
      competenceSouhaiteeId = (await competence('PostgreSQL')).id;
    });

    let numero = 0;
    const dossier = (surcharge: Record<string, unknown>) =>
      runWithTenant(TENANT_A, async () => {
        numero += 1;
        return (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: `E-${String(numero).padStart(3, '0')}`,
              firstName: 'Prénom',
              lastName: `Nom${numero}`,
              workEmail: `e${numero}@a.tn`,
              jobTitle: 'Développeur',
              departmentId: departementId,
              siteId,
              status: 'ACTIVE',
              hireDate: new Date('2023-01-01T00:00:00.000Z'),
              ...surcharge,
            },
            select: { id: true },
          })
        ).id;
      });

    chefId = await dossier({ firstName: 'Sami', userId: compteChef });
    // Le meilleur : la compétence au niveau, dans le département du poste.
    salarieId = await dossier({ firstName: 'Amina', userId: compteSalarie, managerId: chefId });
    // Au tiers du niveau, et ailleurs dans l'entreprise.
    prochesId = await dossier({ firstName: 'Karim', departmentId: autreDepartementId });
    // Rien de ce qui est exigé, et sans compte.
    novicesId = await dossier({ firstName: 'Nour', departmentId: autreDepartementId });
    // Parti : jamais classé (`CA-7`).
    partiId = await dossier({
      firstName: 'Omar',
      status: 'LEFT',
      departureDate: new Date('2026-06-30T00:00:00.000Z'),
    });

    await runWithTenant(TENANT_A, () =>
      prisma.db.employeeSkill.createMany({
        data: [
          { employeeId: salarieId, level: 3 },
          { employeeId: prochesId, level: 1 },
          { employeeId: partiId, level: 4 },
        ].map((ligne) => ({
          ...ligne,
          tenantId: TENANT_A,
          skillId: competenceId,
          source: 'RH' as const,
          assessedOn: new Date('2026-01-10T00:00:00.000Z'),
        })),
      }),
    );

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieChef = await cookie(compteChef);
    cookieSalarie = await cookie(compteSalarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // HRP-107 — l'aperçu de candidats internes
  // -------------------------------------------------------------------------

  describe('HRP-107 — aperçu de candidats internes', () => {
    const apercu = (corps: object) =>
      http()
        .post(url('/postes/demandes/previsualiser-candidats'))
        .set('Cookie', cookieChef)
        .send(corps);

    it('rend un compte et l’effectif regardé, jamais une liste — CA-3', async () => {
      const reponse = await apercu({ competences: [requise(3)] });

      expect(reponse.status).toBe(200);
      const corps = reponse.body as ApercuCandidatsInterne;
      // Seule Amina couvre la compétence au niveau : Karim est au tiers.
      expect(corps.candidatsCount).toBe(1);
      // Le manager compte toute l'entreprise, partis exclus : sa portée
      // d'équipe ne réduit pas l'aperçu (`HRP-041`, portée levée).
      expect(corps.effectifConsidere).toBe(4);
      expect(JSON.stringify(corps)).not.toContain(salarieId);
    });

    it('sans compétence requise, rien d’exigé n’est pas zéro candidat', async () => {
      const reponse = await apercu({
        competences: [{ competenceId, exigence: 'SOUHAITEE', niveauMin: 1 }],
      });

      expect((reponse.body as ApercuCandidatsInterne).candidatsCount).toBeNull();
    });

    it('refuse tout sélecteur de population plutôt que de l’ignorer', async () => {
      const reponse = await apercu({ competences: [requise(3)], departementId });

      expect(reponse.status).toBe(422);
    });
  });

  // -------------------------------------------------------------------------
  // HRP-110 — pondérations
  // -------------------------------------------------------------------------

  describe('HRP-110 — pondérations configurables', () => {
    it('sans configuration, le défaut du produit et son drapeau', async () => {
      const reponse = await http()
        .get(url('/postes/correspondance/ponderations'))
        .set('Cookie', cookieRh);

      expect(reponse.status).toBe(200);
      const fiche = reponse.body as PonderationsCorrespondanceFiche;
      expect(fiche.parDefaut).toBe(true);
      expect(fiche.ponderations).toEqual(PONDERATIONS_CORRESPONDANCE_PAR_DEFAUT);
    });

    it('enregistre un jeu complet et l’audite avec son avant — CA-3', async () => {
      const jeu = {
        COMPETENCES_REQUISES: 6_000,
        COMPETENCES_SOUHAITEES: 1_000,
        EXPERIENCE_DOMAINE: 2_000,
        ANCIENNETE_POSTE: 1_000,
      };

      const reponse = await ponderations(jeu);

      expect(reponse.status).toBe(200);
      const fiche = reponse.body as PonderationsCorrespondanceFiche;
      expect(fiche.parDefaut).toBe(false);
      expect(fiche.ponderations).toEqual(jeu);

      const [entree] = await journalDe('modifier', 'ponderation_correspondance');
      expect(entree?.before).toMatchObject({ COMPETENCES_REQUISES: 5_000 });
      expect(entree?.after).toMatchObject({ COMPETENCES_REQUISES: 6_000 });
    });

    it('refuse une somme différente de 100 %, et une clé inconnue', async () => {
      const trop = await ponderations({
        COMPETENCES_REQUISES: 6_000,
        COMPETENCES_SOUHAITEES: 2_000,
        EXPERIENCE_DOMAINE: 2_000,
        ANCIENNETE_POSTE: 1_000,
      });
      expect(trop.status).toBe(422);

      const inconnue = await ponderations({
        ...PONDERATIONS_CORRESPONDANCE_PAR_DEFAUT,
        PERFORMANCE: 0,
      });
      expect(inconnue.status).toBe(422);
    });

    it('la base refuse une somme fausse quand on court-circuite le service', async () => {
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.jobMatchWeighting.create({
            data: {
              tenantId: TENANT_A,
              requiredSkills: 9_000,
              desiredSkills: 2_000,
              domainExperience: 0,
              currentRoleSeniority: 0,
            },
          }),
        ),
      ).rejects.toThrow();
    });

    it('un manager ne les règle pas', async () => {
      const reponse = await ponderations(PONDERATIONS_CORRESPONDANCE_PAR_DEFAUT, cookieChef);

      expect(reponse.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------
  // HRP-110 / HRP-111 — la liste classée
  // -------------------------------------------------------------------------

  describe('HRP-110, HRP-111 — liste classée et explicable', () => {
    it('classe tout le monde sans exclure, partis mis à part — CA-4, CA-7', async () => {
      const id = await demande([requise(3)]);

      const reponse = await correspondance(id);

      expect(reponse.status).toBe(200);
      const liste = reponse.body as CorrespondancePoste;
      const ordre = liste.lignes.map((ligne) => ligne.employeId);
      expect(ordre).not.toContain(partiId);
      expect(ordre.indexOf(salarieId)).toBeLessThan(ordre.indexOf(prochesId));
      expect(ordre.indexOf(prochesId)).toBeLessThan(ordre.indexOf(novicesId));
      expect(liste.effectifConsidere).toBe(ordre.length);
    });

    it('TST-022 — le score n’est jamais seul — CA-1, RG-POS-02', async () => {
      const id = await demande([requise(3)]);

      const liste = (await correspondance(id)).body as CorrespondancePoste;
      const novice = liste.lignes.find((ligne) => ligne.employeId === novicesId);
      const proche = liste.lignes.find((ligne) => ligne.employeId === prochesId);

      expect(novice?.competencesManquantes.map((c) => c.libelle)).toEqual(['TypeScript']);
      expect(novice?.contributions.length).toBeGreaterThan(0);
      expect(proche?.ecartsNiveau).toEqual([
        expect.objectContaining({ libelle: 'TypeScript', niveauRequis: 3, niveauDetenu: 1 }),
      ]);
    });

    it('sans compétence souhaitée, la base change au lieu de plafonner — CA-2', async () => {
      const sansSouhaitee = await demande([requise(3)]);
      const avecSouhaitee = await demande([
        requise(3),
        { competenceId: competenceSouhaiteeId, exigence: 'SOUHAITEE', niveauMin: 1 },
      ]);

      const [a] = ((await correspondance(sansSouhaitee)).body as CorrespondancePoste).lignes;
      const [b] = ((await correspondance(avecSouhaitee)).body as CorrespondancePoste).lignes;

      expect(a?.redistribue).toBe(true);
      expect(a?.baseCentiemes).toBe(8_000);
      expect(b?.redistribue).toBe(false);
      expect(b?.baseCentiemes).toBe(10_000);
    });

    it('les pondérations enregistrées reclassent la liste', async () => {
      const id = await demande([requise(3)]);
      const avant = ((await correspondance(id)).body as CorrespondancePoste).lignes;

      await ponderations({
        COMPETENCES_REQUISES: 1_000,
        COMPETENCES_SOUHAITEES: 0,
        EXPERIENCE_DOMAINE: 0,
        ANCIENNETE_POSTE: 9_000,
      });
      const apres = ((await correspondance(id)).body as CorrespondancePoste).lignes;

      const scoreDe = (lignes: typeof avant, employeId: string) =>
        lignes.find((ligne) => ligne.employeId === employeId)?.scoreCentiemes;
      expect(scoreDe(apres, novicesId)).toBeGreaterThan(scoreDe(avant, novicesId) ?? 0);
    });

    it('le filtre resserre la liste sans toucher aux scores — CA-7 de HRP-111', async () => {
      const id = await demande([requise(3)]);
      const toute = ((await correspondance(id)).body as CorrespondancePoste).lignes;

      const reponse = await correspondance(id, cookieRh, `?departementId=${autreDepartementId}`);
      const filtree = (reponse.body as CorrespondancePoste).lignes;

      expect(filtree.map((ligne) => ligne.employeId).sort()).toEqual([prochesId, novicesId].sort());
      for (const ligne of filtree) {
        expect(ligne.scoreCentiemes).toBe(
          toute.find((autre) => autre.employeId === ligne.employeId)?.scoreCentiemes,
        );
      }
    });

    it('refuse un seuil : l’exclusion automatique n’existe pas — CA-4', async () => {
      const id = await demande([requise(3)]);

      expect((await correspondance(id, cookieRh, '?seuil=5000')).status).toBe(422);
    });

    it('la consultation est tracée sans recopier la liste', async () => {
      const id = await demande([requise(3)]);
      await correspondance(id, cookieRh, `?departementId=${autreDepartementId}`);

      const [entree] = await journalDe('consulter', 'correspondance_poste');
      expect(entree?.after).toMatchObject({
        intitule: 'Tech lead',
        dossiersClasses: 2,
        departementId: autreDepartementId,
      });
      const trace = JSON.stringify(entree);
      expect(trace).not.toContain(prochesId);
      expect(trace).not.toContain('scoreCentiemes');
    });

    it('le manager y accède (CA-5), un salarié non : la permission est à part', async () => {
      const id = await demande([requise(3)]);

      expect((await correspondance(id, cookieChef)).status).toBe(200);
      expect((await correspondance(id, cookieSalarie)).status).toBe(403);
    });

    it('une demande inconnue répond 404, et non une liste vide', async () => {
      expect((await correspondance('01930000-0000-7000-8000-00000000dead')).status).toBe(404);
    });
  });

  // -------------------------------------------------------------------------
  // HRP-111 — inviter à postuler
  // -------------------------------------------------------------------------

  describe('HRP-111 — l’invitation ne crée rien', () => {
    const inviter = (id: string, employeId: string, cookie = cookieRh) =>
      http()
        .post(url(`/postes/demandes/${id}/inviter/${employeId}`))
        .set('Cookie', cookie);

    it('notifie l’employé, 204 sans corps, sous un verbe propre', async () => {
      const id = await demande([requise(3)]);

      const reponse = await inviter(id, salarieId);

      expect(reponse.status).toBe(204);
      expect(reponse.text).toBe('');
      const notifications = await runWithoutTenant('lecture (test)', () =>
        prisma.db.notification.findMany({
          where: { recipientUserId: compteSalarie, type: 'postes.poste.propose' },
        }),
      );
      expect(notifications).toHaveLength(1);
      const [entree] = await journalDe('inviter', 'correspondance_poste');
      expect(entree?.after).toMatchObject({ employeId: salarieId });
      expect(await journalDe('creer', 'candidature_interne')).toHaveLength(0);
    });

    it('un dossier sans compte ne reçoit rien, mais la trace dit qu’on l’a voulu', async () => {
      const id = await demande([requise(3)]);

      expect((await inviter(id, novicesId)).status).toBe(204);

      expect(await journalDe('inviter', 'correspondance_poste')).toHaveLength(1);
    });

    it('un dossier inconnu répond 404', async () => {
      const id = await demande([requise(3)]);

      expect((await inviter(id, '01930000-0000-7000-8000-00000000dead')).status).toBe(404);
    });
  });
});
