import {
  PERMISSIONS,
  REFUS_CANDIDATURE,
  REFUS_POLITIQUE_MOBILITE,
  REFUS_PUBLICATION_EXTERNE,
  ROLES,
  type MaCandidature,
  type MesCandidatures,
  type PolitiqueMobiliteFiche,
  type PolitiqueMobiliteInput,
  type PostesOuvertsInternes,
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
import { InformationManagerWorker } from './information-manager.worker';

/**
 * Candidature interne (`HRP-112`) et politique « interne d'abord » (`HRP-113`).
 *
 * Les deux suites vivent ensemble parce que la seconde n'a de sens qu'à
 * travers la première : une politique se lit sur le poste qu'elle a figé, et
 * ce qu'elle produit est une porte ouverte ou fermée **à la candidature**.
 *
 * Ce que cette suite éprouve, et qu'aucun test unitaire ne peut éprouver :
 *
 *  • `HRP-112` **`CA-1`** — un poste ouvert est listé sous `/moi/postes`, un
 *    brouillon n'y existe pas (404) ;
 *  • **`CA-2`** — le score est celui du moteur des RH, figé avec sa base ;
 *  • **`CA-3`** — un score faible ne ferme rien : aucun seuil ;
 *  • **`CA-4`** — l'échéance d'information du manager est annoncée et figée ;
 *  • **`CA-5`** — la tâche informe le manager du jour, une seule fois, et ne
 *    consomme rien quand il n'y a personne à prévenir ;
 *  • **`CA-6`** — l'employé suit ses candidatures ;
 *  • **`CA-7`** — un identifiant d'employé est refusé sous `/moi/` ;
 *  • **`CA-8`** — une seconde candidature au même poste est un 409 ;
 *  • `HRP-113` **`CA-1`/`CA-2`** — enregistrer, c'est versionner, et la base
 *    refuse la réécriture d'une version ;
 *  • **`CA-3`/`CA-7`** — non éligible est un 403 qui porte sa date, le poste
 *    restant visible avec ses motifs ;
 *  • **`CA-4`** — l'activation du score minimal se confirme au serveur ;
 *  • **`CA-5`** — la politique est figée sur le poste à son ouverture ;
 *  • **`CA-6`** — l'ouverture externe pendant la fenêtre interne exige une
 *    justification, et l'exception part au journal sous un verbe propre.
 */
const MOT_DE_PASSE = 'MotDePasseAssezLong!1';
const MOTIVATION = 'Je connais bien l’équipe et je souhaite évoluer vers ce poste.';

const POLITIQUE_OUVERTE: PolitiqueMobiliteInput = {
  fenetreInterneJours: null,
  parallelismeAutorise: true,
  ancienneteMinEntrepriseMois: 0,
  ancienneteMinPosteMois: 0,
  statutsEligibles: ['ACTIVE', 'NOTICE'],
  scoreMinimalActif: false,
  scoreMinimalDixiemes: null,
  delaiInformationManagerJours: 7,
};

describe('Candidature interne et politique de mobilité — HRP-112, HRP-113', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  let cookieRh: string;
  let cookieDirecteur: string;
  let cookieChef: string;
  let cookieSalarie: string;
  let compteChef: string;
  let chefId: string;
  let salarieId: string;
  let departementId: string;
  let competenceId: string;

  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const http = () => request(app.getHttpServer());

  const jourIso = (date: Date) => date.toISOString().slice(0, 10);
  const dansJours = (jours: number) => jourIso(new Date(Date.now() + jours * 86_400_000));

  const enregistrerPolitique = (
    politique: PolitiqueMobiliteInput,
    cookie = cookieRh,
    confirmationScoreMinimal?: boolean,
  ) =>
    http()
      .put(url('/postes/politique-mobilite'))
      .set('Cookie', cookie)
      .send({
        politique,
        ...(confirmationScoreMinimal === undefined ? {} : { confirmationScoreMinimal }),
      });

  const geste = (id: string, action: string, cookie: string, corps: object = {}) =>
    http()
      .post(url(`/postes/demandes/${id}/${action}`))
      .set('Cookie', cookie)
      .send(corps);

  /** Une demande validée, prête à être ouverte. */
  const demandeValidee = async (surcharge: object = {}) => {
    const creation = await http()
      .post(url('/postes/demandes'))
      .set('Cookie', cookieChef)
      .send({
        intitule: 'Responsable d’application',
        departementId,
        managerRecruteurId: chefId,
        typeContrat: 'CDI',
        motif: 'CREATION',
        budgetMin: '30000',
        budgetMax: '45000',
        competences: [],
        ...surcharge,
      });
    expect(creation.status).toBe(201);
    const id = (creation.body as { id: string }).id;
    expect((await geste(id, 'soumettre', cookieChef)).status).toBe(204);
    expect((await geste(id, 'approuver', cookieDirecteur)).status).toBe(204);
    return id;
  };

  const posteOuvert = async (surcharge: object = {}) => {
    const id = await demandeValidee(surcharge);
    expect((await geste(id, 'ouvrir-interne', cookieRh)).status).toBe(204);
    return id;
  };

  const postuler = (posteId: string, cookie = cookieSalarie, motivation = MOTIVATION) =>
    http()
      .post(url(`/moi/postes/${posteId}/candidature`))
      .set('Cookie', cookie)
      .send({ motivation });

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
      await prisma.db.internalApplication.deleteMany({});
      await prisma.db.externalPosting.deleteMany({});
      await prisma.db.jobRequest.deleteMany({});
      await prisma.db.internalMobilityPolicy.deleteMany({});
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
    const directeur = await compte('directeur@a.tn');
    compteChef = await compte('chef@a.tn');
    const salarie = await compte('salarie@a.tn');

    let siteId = '';
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(rh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(directeur, ROLES.MANAGER);
      await attributions.assignSystemRole(compteChef, ROLES.MANAGER);
      await attributions.assignSystemRole(salarie, ROLES.EMPLOYEE);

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
      competenceId = (
        await prisma.db.skill.create({
          data: {
            tenantId: TENANT_A,
            label: 'TypeScript',
            labelNormalized: 'typescript',
            category: 'TECHNIQUE',
          },
          select: { id: true },
        })
      ).id;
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
            departmentId: departementId,
            siteId,
            status: 'ACTIVE',
            hireDate: new Date('2024-03-01T00:00:00.000Z'),
            ...surcharge,
          },
          select: { id: true },
        }),
      );

    const directeurId = (
      await creerDossier({
        employeeNumber: 'D-001',
        firstName: 'Leila',
        lastName: 'Gharbi',
        workEmail: 'leila@a.tn',
        userId: directeur,
      })
    ).id;
    chefId = (
      await creerDossier({
        employeeNumber: 'M-001',
        firstName: 'Sami',
        lastName: 'Trabelsi',
        workEmail: 'sami@a.tn',
        userId: compteChef,
        managerId: directeurId,
      })
    ).id;
    salarieId = (
      await creerDossier({
        employeeNumber: 'S-001',
        userId: salarie,
        managerId: chefId,
      })
    ).id;

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(rh);
    cookieDirecteur = await cookie(directeur);
    cookieChef = await cookie(compteChef);
    cookieSalarie = await cookie(salarie);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // HRP-113 — la politique se versionne
  // -------------------------------------------------------------------------

  describe('HRP-113 — enregistrer une politique, c’est la versionner', () => {
    it('sans politique, le défaut du produit s’applique et se dit', async () => {
      const reponse = await http().get(url('/postes/politique-mobilite')).set('Cookie', cookieRh);

      expect(reponse.status).toBe(200);
      const fiche = reponse.body as PolitiqueMobiliteFiche;
      expect(fiche.parDefaut).toBe(true);
      expect(fiche.version).toBeNull();
      expect(fiche.politique.parallelismeAutorise).toBe(true);
    });

    it('chaque enregistrement ajoute une version, la plus haute fait foi — CA-1', async () => {
      const premiere = await enregistrerPolitique(POLITIQUE_OUVERTE);
      expect(premiere.status).toBe(200);
      expect((premiere.body as PolitiqueMobiliteFiche).version).toBe(1);

      const seconde = await enregistrerPolitique({
        ...POLITIQUE_OUVERTE,
        delaiInformationManagerJours: 14,
      });
      const fiche = seconde.body as PolitiqueMobiliteFiche;
      expect(fiche.version).toBe(2);
      expect(fiche.parDefaut).toBe(false);
      expect(fiche.politique.delaiInformationManagerJours).toBe(14);

      expect(await journalDe('modifier', 'politique_mobilite')).toHaveLength(2);
    });

    it('la base refuse la réécriture d’une version — CA-2', async () => {
      await enregistrerPolitique(POLITIQUE_OUVERTE);

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.internalMobilityPolicy.updateMany({
            where: {},
            data: { managerNoticeDays: 1 },
          }),
        ),
      ).rejects.toThrow();
    });

    it('refuse une liste de statuts vide : ce serait une porte murée', async () => {
      const reponse = await enregistrerPolitique({ ...POLITIQUE_OUVERTE, statutsEligibles: [] });

      expect(reponse.status).toBe(422);
    });

    it('l’activation du score minimal se confirme au serveur, et seulement elle — CA-4', async () => {
      const avecScore = {
        ...POLITIQUE_OUVERTE,
        scoreMinimalActif: true,
        scoreMinimalDixiemes: 600,
      };

      const sansConfirmation = await enregistrerPolitique(avecScore);
      expect(sansConfirmation.status).toBe(422);
      expect(JSON.stringify(sansConfirmation.body)).toContain(
        REFUS_POLITIQUE_MOBILITE.CONFIRMATION_SCORE_REQUISE,
      );

      expect((await enregistrerPolitique(avecScore, cookieRh, true)).status).toBe(200);
      expect(await journalDe('activer', 'politique_mobilite')).toHaveLength(1);

      // Déjà actif : rien à confirmer, et aucune seconde activation consignée.
      const reglage = await enregistrerPolitique({ ...avecScore, scoreMinimalDixiemes: 700 });
      expect(reglage.status).toBe(200);
      expect(await journalDe('activer', 'politique_mobilite')).toHaveLength(1);
    });

    it('un manager ne la configure pas', async () => {
      const reponse = await enregistrerPolitique(POLITIQUE_OUVERTE, cookieChef);

      expect(reponse.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------
  // HRP-112 — postes ouverts et candidature
  // -------------------------------------------------------------------------

  describe('HRP-112 — postes ouverts et candidature', () => {
    it('liste un poste ouvert, et un brouillon n’existe pas pour cet écran — CA-1', async () => {
      const ouvert = await posteOuvert();
      const valide = await demandeValidee({ intitule: 'Pas encore ouvert' });

      const liste = await http().get(url('/moi/postes')).set('Cookie', cookieSalarie);
      expect(liste.status).toBe(200);
      const postes = (liste.body as PostesOuvertsInternes).postes;
      expect(postes.map((p) => p.demandeId)).toEqual([ouvert]);
      expect(postes[0]?.eligibilite.eligible).toBe(true);
      // Aucune exigence : rien d'exigé n'est pas zéro (`HRP-083`).
      expect(postes[0]?.correspondance).toBeNull();

      const ferme = await http()
        .get(url(`/moi/postes/${valide}`))
        .set('Cookie', cookieSalarie);
      expect(ferme.status).toBe(404);
      expect((await postuler(valide)).status).toBe(404);
    });

    it('postuler fige le score du moteur des RH avec sa base — CA-2', async () => {
      await runWithTenant(TENANT_A, () =>
        prisma.db.employeeSkill.create({
          data: {
            tenantId: TENANT_A,
            employeeId: salarieId,
            skillId: competenceId,
            level: 3,
            source: 'RH',
            assessedOn: new Date('2026-01-10T00:00:00.000Z'),
          },
        }),
      );
      const poste = await posteOuvert({
        competences: [{ competenceId, exigence: 'REQUISE', niveauMin: 3 }],
      });

      const vue = await http()
        .get(url(`/moi/postes/${poste}`))
        .set('Cookie', cookieSalarie);
      expect(vue.status).toBe(200);
      const scoreAnnonce = (vue.body as { correspondance: { scoreCentiemes: number } })
        .correspondance.scoreCentiemes;

      const reponse = await postuler(poste);

      expect(reponse.status).toBe(201);
      const candidature = reponse.body as MaCandidature;
      expect(candidature.scoreCentiemes).toBe(scoreAnnonce);
      expect(candidature.scoreBaseCentiemes).not.toBeNull();
      expect(candidature.statut).toBe('SOUMISE');
    });

    it('un score faible ne ferme rien — CA-3, RG-POS-02', async () => {
      // Le salarié n'a aucune des compétences requises.
      const poste = await posteOuvert({
        competences: [{ competenceId, exigence: 'REQUISE', niveauMin: 2 }],
      });

      const reponse = await postuler(poste);

      expect(reponse.status).toBe(201);
      expect((reponse.body as MaCandidature).scoreCentiemes).not.toBeNull();
    });

    it('annonce puis fige l’échéance d’information du manager — CA-4', async () => {
      await enregistrerPolitique({ ...POLITIQUE_OUVERTE, delaiInformationManagerJours: 10 });
      const poste = await posteOuvert();

      const candidature = (await postuler(poste)).body as MaCandidature;
      expect(candidature.managerInformeLe).toBe(dansJours(10));
      expect(candidature.managerInforme).toBe(false);

      // Une politique changée le lendemain n'avance pas une date promise.
      await enregistrerPolitique({ ...POLITIQUE_OUVERTE, delaiInformationManagerJours: 1 });
      const suivi = await http().get(url('/moi/candidatures')).set('Cookie', cookieSalarie);
      expect((suivi.body as MesCandidatures).candidatures[0]?.managerInformeLe).toBe(dansJours(10));

      const [entree] = await journalDe('creer', 'candidature_interne');
      expect((entree?.after as { managerInformeLe: string }).managerInformeLe).toBe(dansJours(10));
    });

    it('un niveau exigé hors de l’échelle de l’entreprise est un 422, pas un 500', async () => {
      const reponse = await http()
        .post(url('/postes/demandes'))
        .set('Cookie', cookieChef)
        .send({
          intitule: 'Architecte',
          departementId,
          managerRecruteurId: chefId,
          typeContrat: 'CDI',
          motif: 'CREATION',
          competences: [{ competenceId, exigence: 'REQUISE', niveauMin: 10 }],
        });

      expect(reponse.status).toBe(422);
      expect(JSON.stringify(reponse.body)).toContain('poste-niveau-hors-echelle');
    });

    it('refuse une motivation trop courte', async () => {
      const poste = await posteOuvert();

      expect((await postuler(poste, cookieSalarie, 'Trop court')).status).toBe(422);
    });

    it('refuse une seconde candidature au même poste — CA-8', async () => {
      const poste = await posteOuvert();
      expect((await postuler(poste)).status).toBe(201);

      const seconde = await postuler(poste);

      expect(seconde.status).toBe(409);
      expect((seconde.body as { message: string }).message).toBe(REFUS_CANDIDATURE.DEJA_CANDIDAT);
    });

    it('l’employé suit ses candidatures, et le poste dit qu’il a postulé — CA-6', async () => {
      const poste = await posteOuvert();
      await postuler(poste);

      const suivi = await http().get(url('/moi/candidatures')).set('Cookie', cookieSalarie);
      expect(suivi.status).toBe(200);
      const [ligne] = (suivi.body as MesCandidatures).candidatures;
      expect(ligne?.demandeId).toBe(poste);
      expect(ligne?.motivation).toBe(MOTIVATION);

      const vue = await http()
        .get(url(`/moi/postes/${poste}`))
        .set('Cookie', cookieSalarie);
      const fiche = vue.body as { maCandidature: unknown; refus: { regle: string } | null };
      expect(fiche.maCandidature).not.toBeNull();
      expect(fiche.refus?.regle).toBe(REFUS_CANDIDATURE.DEJA_CANDIDAT);
    });

    it('refuse tout identifiant d’employé sous /moi/ — CA-7', async () => {
      const poste = await posteOuvert();

      const reponse = await http()
        .post(url(`/moi/postes/${poste}/candidature`))
        .set('Cookie', cookieSalarie)
        .send({ motivation: MOTIVATION, employeId: chefId });

      expect(reponse.status).toBeGreaterThanOrEqual(400);
      expect(reponse.status).toBeLessThan(500);
      const lignes = await runWithTenant(TENANT_A, () => prisma.db.internalApplication.count({}));
      expect(lignes).toBe(0);
    });

    it('un compte sans la permission de postuler est refusé', async () => {
      // Le responsable RH ne détient pas `postes.candidature.soumettre`
      // s'il n'a pas aussi le rôle Employé : vitrine sans porte refusée.
      const reponse = await http().get(url('/moi/postes')).set('Cookie', cookieRh);

      expect([403, 404]).toContain(reponse.status);
      expect(PERMISSIONS.POSTES_CANDIDATURE_SOUMETTRE).toBe('postes.candidature.soumettre');
    });
  });

  // -------------------------------------------------------------------------
  // HRP-113 — éligibilité, politique figée, fenêtre interne
  // -------------------------------------------------------------------------

  describe('HRP-113 — éligibilité et fenêtre interne', () => {
    it('non éligible : 403 avec la date, le poste restant visible — CA-3, CA-7', async () => {
      // Embauché le 2024-03-01 : 48 mois exigés le rendent éligible le
      // 2028-03-01.
      await enregistrerPolitique({ ...POLITIQUE_OUVERTE, ancienneteMinEntrepriseMois: 48 });
      const poste = await posteOuvert();

      const liste = await http().get(url('/moi/postes')).set('Cookie', cookieSalarie);
      const [ligne] = (liste.body as PostesOuvertsInternes).postes;
      expect(ligne?.demandeId).toBe(poste);
      expect(ligne?.eligibilite.eligible).toBe(false);
      expect(ligne?.eligibilite.eligibleLe).toBe('2028-03-01');
      expect(ligne?.eligibilite.motifs.length).toBeGreaterThan(0);

      const reponse = await postuler(poste);
      expect(reponse.status).toBe(403);
      expect((reponse.body as { message: string }).message).toBe(REFUS_CANDIDATURE.NON_ELIGIBLE);
    });

    it('la politique est celle du poste à son ouverture, pas celle du jour — CA-5', async () => {
      await enregistrerPolitique(POLITIQUE_OUVERTE);
      const poste = await posteOuvert();

      // Resserrée après l'ouverture : le poste garde la version qu'il a figée.
      await enregistrerPolitique({ ...POLITIQUE_OUVERTE, ancienneteMinEntrepriseMois: 48 });

      const fige = await runWithTenant(TENANT_A, () =>
        prisma.db.jobRequest.findUniqueOrThrow({
          where: { id: poste },
          select: { mobilityPolicy: { select: { version: true } } },
        }),
      );
      expect(fige.mobilityPolicy?.version).toBe(1);
      expect((await postuler(poste)).status).toBe(201);
    });

    it('un statut non éligible ferme la porte', async () => {
      await enregistrerPolitique({ ...POLITIQUE_OUVERTE, statutsEligibles: ['ACTIVE'] });
      const poste = await posteOuvert();
      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.update({ where: { id: salarieId }, data: { status: 'NOTICE' } }),
      );

      expect((await postuler(poste)).status).toBe(403);
    });

    it('jamais évalué n’est pas insuffisant : le score minimal ne ferme rien', async () => {
      await enregistrerPolitique(
        { ...POLITIQUE_OUVERTE, scoreMinimalActif: true, scoreMinimalDixiemes: 800 },
        cookieRh,
        true,
      );
      const poste = await posteOuvert();

      expect((await postuler(poste)).status).toBe(201);
    });

    it('l’ouverture externe pendant la fenêtre exige une justification — CA-6', async () => {
      await enregistrerPolitique({
        ...POLITIQUE_OUVERTE,
        parallelismeAutorise: false,
        fenetreInterneJours: 15,
      });
      const poste = await posteOuvert();
      const publier = (corps: object) =>
        http()
          .post(url(`/postes/demandes/${poste}/publications`))
          .set('Cookie', cookieRh)
          .send({ plateforme: 'Keejob', lienOffre: 'https://www.keejob.com/offre/1', ...corps });

      const sans = await publier({});
      expect(sans.status).toBe(409);
      expect((sans.body as { message: string }).message).toBe(
        REFUS_PUBLICATION_EXTERNE.FENETRE_INTERNE_EN_COURS,
      );

      const avec = await publier({
        justification: 'Profil introuvable en interne après deux relances.',
      });
      expect(avec.status).toBe(201);

      const [exception] = await journalDe('publication_anticipee', 'demande_poste');
      expect(exception?.reason).toContain('Profil introuvable');
    });

    it('la fenêtre close, la candidature est refusée en 409', async () => {
      await enregistrerPolitique({ ...POLITIQUE_OUVERTE, fenetreInterneJours: 1 });
      const poste = await posteOuvert();
      // Ouvert il y a dix jours : la fenêtre d'un jour est close.
      await runWithTenant(
        TENANT_A,
        () =>
          prisma.db.$executeRaw`
          UPDATE demande_poste SET opened_at = now() - interval '10 days' WHERE id = ${poste}::uuid`,
      );

      const reponse = await postuler(poste);

      expect(reponse.status).toBe(409);
      expect((reponse.body as { message: string }).message).toBe(REFUS_CANDIDATURE.FENETRE_CLOSE);
    });
  });

  // -------------------------------------------------------------------------
  // HRP-112 CA-5 — la tâche d'information
  // -------------------------------------------------------------------------

  describe('HRP-112 CA-5 — information différée du manager', () => {
    it('informe le manager du jour une seule fois, à l’échéance atteinte', async () => {
      const poste = await posteOuvert();
      await postuler(poste);
      const worker = app.get(InformationManagerWorker);

      // Avant l'échéance : rien ne part.
      expect((await worker.executer(dansJours(1))).informes).toBe(0);

      const premier = await worker.executer(dansJours(7));
      expect(premier.informes).toBe(1);
      const second = await worker.executer(dansJours(8));
      expect(second.informes).toBe(0);

      const notifications = await runWithoutTenant('lecture (test)', () =>
        prisma.db.notification.findMany({
          where: { recipientUserId: compteChef, type: 'postes.candidature.equipe' },
        }),
      );
      expect(notifications).toHaveLength(1);
      expect(await journalDe('informer_manager', 'candidature_interne')).toHaveLength(1);

      const suivi = await http().get(url('/moi/candidatures')).set('Cookie', cookieSalarie);
      expect((suivi.body as MesCandidatures).candidatures[0]?.managerInforme).toBe(true);
    });

    it('sans manager, rien n’est consommé : l’information partira plus tard', async () => {
      const poste = await posteOuvert();
      await postuler(poste);
      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.update({ where: { id: salarieId }, data: { managerId: null } }),
      );
      const worker = app.get(InformationManagerWorker);

      const rapport = await worker.executer(dansJours(30));
      expect(rapport).toEqual({ informes: 0, sansManager: 1 });

      await runWithTenant(TENANT_A, () =>
        prisma.db.employee.update({ where: { id: salarieId }, data: { managerId: chefId } }),
      );
      expect((await worker.executer(dansJours(31))).informes).toBe(1);
    });
  });
});
