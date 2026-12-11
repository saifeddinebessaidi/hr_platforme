import {
  ROLES,
  type CompetencesDuDossier,
  type ExtractionCompetences,
  type ExtractionsDuDossier,
  type PolitiqueExtraction,
  type PropositionCompetence,
} from '@hrp/shared';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { AuthService } from '../../auth/auth.service';
import { PermissionCatalogService } from '../../authz/permission-catalog.service';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { RolesService } from '../../authz/roles.service';
import { API_PREFIX } from '../../common/api.constants';
import { flushAuditEvents } from '../../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../../common/tenant/tenant-context';
import { NotificationService } from '../../notifications/notification.service';
import { PrismaService } from '../../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../../test/db';
import { pdf, zip } from '../../../test/fabriques-documents';
import { CompetencesService } from '../competences.service';
import { ExtractionCompetencesService } from './extraction.service';
import { ExtractionCompetencesWorker } from './extraction.worker';
import { FOURNISSEUR_EXTRACTION, type FournisseurExtraction } from './fournisseur';

/**
 * Extraction de compétences assistée, avec vérification humaine (`HRP-130`).
 *
 * Ce que cette suite éprouve par l'API, et qu'aucun test pur ne peut dire :
 *
 *  • **`CA-1`** — l'extraction rend des **propositions** et n'écrit rien sur
 *    le dossier ; seule une décision par proposition passe par la porte de
 *    `HRP-105`, et il n'existe aucune route de validation en bloc ;
 *  • **`CA-2`** — le rapprochement au référentiel est mesuré par la base
 *    (trigramme sur le libellé normalisé) ; créer exige le droit d'enrichir
 *    le référentiel ;
 *  • **`CA-3`** — la ligne validée porte « extraction assistée » et son
 *    acteur, et le drapeau retombe à la première réécriture manuelle ;
 *  • **`CA-4`** — l'employé est informé, échec compris, et le journal ne
 *    recopie jamais le texte du document ;
 *  • **`CA-5` / `CA-6`** — désactivée par défaut, l'acceptation est liée au
 *    code du fournisseur et un autre fournisseur suspend la fonction ;
 *  • **`CA-8`** — la minimisation se compte par catégorie avant l'envoi ;
 *  • on n'analyse pas son propre dossier (403), et seuls les documents
 *    d'une liste déclarée s'analysent.
 */
const MOT_DE_PASSE = 'MotDePasseAssezLong!1';

/** Un CV interne : identité, contacts, puis des compétences. */
const CV_TEXTE = [
  'Amina Ben Salah',
  'amina.perso@exemple.tn',
  'Tel +216 98 765 432',
  'Competences',
  'SQL, Python, Docker, gestion de projet',
  'Anglais courant',
];

function pdfDuTexte(lignes: readonly string[]): Buffer {
  const contenu = `BT ${lignes.map((l) => `(${l}) Tj T*`).join(' ')} ET`;
  return pdf({ contenu });
}

const base64 = (octets: Buffer) => octets.toString('base64');

describe('Extraction de compétences assistée — HRP-130', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  let compteRh: string;
  let compteAdmin: string;
  let compteEmploye: string;
  let cookieRh: string;
  let cookieAdmin: string;
  let cookieManager: string;
  let cookieEmploye: string;
  let employeId: string;
  let sansCompteId: string;
  let rhDossierId: string;

  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const http = () => request(app.getHttpServer());

  const politique = (cookie = cookieAdmin) =>
    http().get(url('/competences/extraction/politique')).set('Cookie', cookie);

  const definir = (corps: object, cookie = cookieAdmin) =>
    http().put(url('/competences/extraction/politique')).set('Cookie', cookie).send(corps);

  const activer = () =>
    definir({ active: true, fournisseur: 'LOCAL_LEXICAL', conditionsAcceptees: true }).expect(200);

  const deposer = async (
    dossier: string,
    octets: Buffer,
    surcharge: Record<string, unknown> = {},
  ): Promise<string> => {
    const reponse = await http()
      .post(url('/documents'))
      .set('Cookie', cookieRh)
      .send({
        employeId: dossier,
        categorie: 'DIPLOME',
        titre: 'CV interne',
        nomFichier: 'cv.pdf',
        contenuBase64: base64(octets),
        ...surcharge,
      })
      .expect(201);
    return (reponse.body as { id: string }).id;
  };

  const lancer = (dossier: string, documentId: string, cookie = cookieRh) =>
    http()
      .post(url(`/employes/${dossier}/competences/extractions`))
      .set('Cookie', cookie)
      .send({ documentId });

  const decider = (propositionId: string, corps: object, cookie = cookieRh) =>
    http()
      .post(url(`/competences/propositions/${propositionId}/decider`))
      .set('Cookie', cookie)
      .send(corps);

  const competencesDu = async (dossier: string): Promise<CompetencesDuDossier> =>
    (
      await http()
        .get(url(`/employes/${dossier}/competences`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as CompetencesDuDossier;

  const creerCompetence = async (libelle: string): Promise<string> =>
    (
      (
        await http()
          .post(url('/competences'))
          .set('Cookie', cookieRh)
          .send({ libelle, categorie: 'TECHNIQUE' })
          .expect(201)
      ).body as { id: string }
    ).id;

  const journal = async (action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({ where: { action }, orderBy: { occurredAt: 'asc' } }),
    );
  };

  const notificationsDe = (userId: string) =>
    runWithoutTenant('lecture des notifications (test)', () =>
      prisma.db.notification.findMany({
        where: { recipientUserId: userId, type: 'competences.extraction.employe' },
      }),
    );

  /** Une extraction réussie sur le CV d'Amina, avec deux compétences au référentiel. */
  const extractionReussie = async (): Promise<ExtractionCompetences> => {
    await activer();
    await creerCompetence('Python');
    await creerCompetence('Gestion de projets');
    const documentId = await deposer(employeId, pdfDuTexte(CV_TEXTE));
    return (await lancer(employeId, documentId).expect(201)).body as ExtractionCompetences;
  };

  const proposition = (extraction: ExtractionCompetences, libelle: string) => {
    const trouvee = extraction.propositions.find((p) => p.libelleDetecte === libelle);
    if (trouvee === undefined) throw new Error(`proposition « ${libelle} » absente`);
    return trouvee;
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
    jest.restoreAllMocks();
    await resetDatabase(prisma);
    await seedTenants(prisma);
    await runWithTenant(TENANT_A, () => app.get(RolesService).provisionSystemRoles());

    const compte = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
    compteRh = await compte('rh@a.tn');
    compteAdmin = await compte('admin@a.tn');
    const compteManager = await compte('manager@a.tn');
    compteEmploye = await compte('employe@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteRh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(compteAdmin, ROLES.TENANT_ADMIN);
      await attributions.assignSystemRole(compteManager, ROLES.MANAGER);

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
      const dossier = async (surcharge: Record<string, unknown>) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: 'E-000',
              firstName: 'Amina',
              lastName: 'Ben Salah',
              workEmail: 'amina@a.tn',
              jobTitle: 'Développeuse',
              departmentId: dep.id,
              siteId: site.id,
              status: 'ACTIVE',
              hireDate: new Date('2026-03-01T00:00:00.000Z'),
              ...surcharge,
            },
            select: { id: true },
          })
        ).id;

      rhDossierId = await dossier({
        employeeNumber: 'R-001',
        firstName: 'Rania',
        lastName: 'Haddad',
        workEmail: 'rania@a.tn',
        userId: compteRh,
      });
      const chefId = await dossier({
        employeeNumber: 'M-001',
        firstName: 'Sami',
        lastName: 'Trabelsi',
        workEmail: 'sami@a.tn',
        userId: compteManager,
      });
      employeId = await dossier({
        employeeNumber: 'E-001',
        userId: compteEmploye,
        managerId: chefId,
        city: 'Sfax',
      });
      sansCompteId = await dossier({
        employeeNumber: 'E-002',
        firstName: 'Karim',
        lastName: 'Jlassi',
        workEmail: 'karim@a.tn',
        managerId: chefId,
      });
    });

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(compteRh);
    cookieAdmin = await cookie(compteAdmin);
    cookieManager = await cookie(compteManager);
    cookieEmploye = await cookie(compteEmploye);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-5, CA-6 — la politique
  // -------------------------------------------------------------------------

  describe('CA-5 / CA-6 — activation sous conditions, désactivée par défaut', () => {
    it('CA-6 — désactivée par défaut, et le descripteur du fournisseur est affiché (CA-5)', async () => {
      const lue = (await politique().expect(200)).body as PolitiqueExtraction;
      expect(lue).toMatchObject({
        active: false,
        conditionsARenouveler: false,
        activeeLe: null,
        activeeParNom: null,
        fournisseur: { code: 'LOCAL_LEXICAL', transmissionExterne: false },
      });
      expect(lue.fournisseur.region).not.toBe('');
      expect(lue.fournisseur.conservation).toMatch(/30 jours/);
    });

    it('CA-6 — une extraction est refusée tant que la fonction n’est pas activée', async () => {
      const documentId = await deposer(employeId, pdfDuTexte(CV_TEXTE));
      const refus = await lancer(employeId, documentId).expect(409);
      expect(refus.body.details?.[0]).toMatchObject({ rule: 'extraction-desactivee' });
    });

    it('refuse l’activation sans acceptation explicite des conditions, au serveur', async () => {
      const refus = await definir({ active: true }).expect(422);
      const regles = (refus.body.details as { rule: string }[]).map((d) => d.rule).sort();
      expect(regles).toEqual([
        'extraction-conditions-non-acceptees',
        'extraction-fournisseur-requis',
      ]);
    });

    it('refuse des conditions acceptées pour un autre fournisseur que celui en service', async () => {
      const refus = await definir({
        active: true,
        fournisseur: 'MODELE_HEBERGE',
        conditionsAcceptees: true,
      }).expect(422);
      expect(refus.body.details?.[0]).toMatchObject({
        rule: 'extraction-fournisseur-inconnu',
        params: { attendu: 'LOCAL_LEXICAL' },
      });
    });

    it('active, nomme l’acteur et consigne le fournisseur et sa région au journal', async () => {
      const activee = (await activer()).body as PolitiqueExtraction;
      expect(activee).toMatchObject({ active: true, activeeParNom: 'admin@a.tn' });
      expect(activee.activeeLe).not.toBeNull();

      const [entree] = await journal('modifier');
      expect(entree).toMatchObject({
        resourceType: 'entreprise',
        actorUserId: compteAdmin,
        before: { extractionCompetences: false },
        after: {
          extractionCompetences: true,
          fournisseur: 'LOCAL_LEXICAL',
          transmissionExterne: false,
        },
      });
    });

    it('nomme l’acteur par son dossier quand il en a un', async () => {
      await definir(
        { active: true, fournisseur: 'LOCAL_LEXICAL', conditionsAcceptees: true },
        cookieRh,
      ).expect(200);
      expect(((await politique(cookieRh)).body as PolitiqueExtraction).activeeParNom).toBe(
        'Rania Haddad',
      );
    });

    it('n’écrit rien quand l’état demandé est déjà l’état en vigueur', async () => {
      await definir({ active: false }).expect(200);
      await activer();
      await activer();
      expect(await journal('modifier')).toHaveLength(1);
    });

    it('désactive, et la désactivation est consignée', async () => {
      await activer();
      const lue = (await definir({ active: false }).expect(200)).body as PolitiqueExtraction;
      expect(lue).toMatchObject({ active: false, activeeLe: null });
      const entrees = await journal('modifier');
      expect(entrees[1]).toMatchObject({
        before: { extractionCompetences: true },
        after: { extractionCompetences: false },
      });
    });

    it('CA-5 — un autre fournisseur suspend la fonction : les conditions sont à relire', async () => {
      await activer();
      await runWithoutTenant('changement de fournisseur (test)', () =>
        prisma.db.tenant.update({
          where: { id: TENANT_A },
          data: { skillExtractionProvider: 'MODELE_HEBERGE' },
        }),
      );
      expect(((await politique()).body as PolitiqueExtraction).conditionsARenouveler).toBe(true);
      expect(((await politique()).body as PolitiqueExtraction).active).toBe(false);

      const documentId = await deposer(employeId, pdfDuTexte(CV_TEXTE));
      const refus = await lancer(employeId, documentId).expect(409);
      expect(refus.body.details?.[0]).toMatchObject({ rule: 'extraction-conditions-a-renouveler' });
    });

    it('le réglage est rangé sous la confidentialité : un manager ne le lit ni ne le règle', async () => {
      await politique(cookieManager).expect(403);
      await definir({ active: false }, cookieManager).expect(403);
    });
  });

  // -------------------------------------------------------------------------
  // CA-1, CA-2, CA-4, CA-8 — le lancement
  // -------------------------------------------------------------------------

  describe('CA-1 / CA-2 / CA-8 — une analyse rend des propositions, rien de plus', () => {
    it('CA-1 — rend des propositions et n’écrit aucune compétence sur le dossier', async () => {
      const extraction = await extractionReussie();

      expect(extraction).toMatchObject({
        statut: 'TERMINEE',
        motifEchec: null,
        fournisseur: 'LOCAL_LEXICAL',
        documentTitre: 'CV interne',
        lanceeParNom: 'Rania Haddad',
        tronque: false,
      });
      const libelles = extraction.propositions.map((p) => p.libelleDetecte).sort();
      expect(libelles).toEqual(['Anglais', 'Docker', 'Gestion de projet', 'Python', 'SQL'].sort());
      for (const p of extraction.propositions) {
        expect(p).toMatchObject({ statut: 'PROPOSEE', decideeParNom: null, decideeLe: null });
        expect(p.extrait).not.toBeNull();
      }
      expect((await competencesDu(employeId)).competences).toEqual([]);
    });

    it('CA-2 — rapproche du référentiel : égalité exacte, suggestion proche, ou rien', async () => {
      const extraction = await extractionReussie();

      expect(proposition(extraction, 'Python').rapprochement).toMatchObject({
        libelle: 'Python',
        similarite: 100,
        exact: true,
      });
      const proche = proposition(extraction, 'Gestion de projet').rapprochement;
      expect(proche).toMatchObject({ libelle: 'Gestion de projets', exact: false });
      expect(proche?.similarite).toBeGreaterThanOrEqual(45);
      expect(proposition(extraction, 'Docker').rapprochement).toBeNull();
      expect(proposition(extraction, 'Docker').dejaDetenue).toBeNull();
    });

    it('CA-8 — l’identité et les contacts sont effacés avant l’envoi, et comptés', async () => {
      const extraction = await extractionReussie();
      expect(extraction.effacements).toMatchObject({ IDENTITE: 1, COURRIEL: 1, TELEPHONE: 1 });
      // Seules les catégories effectivement rencontrées voyagent.
      expect(extraction.effacements).not.toHaveProperty('IBAN');
      expect(extraction.caracteresTransmis).toBeGreaterThan(20);
      for (const p of extraction.propositions) {
        expect(p.extrait).not.toMatch(/Amina|exemple\.tn|98 765/);
      }
    });

    it('CA-4 — l’employé est informé, sans contenu, et l’audit ne recopie pas le texte', async () => {
      const extraction = await extractionReussie();

      const [notification, ...autres] = await notificationsDe(compteEmploye);
      expect(autres).toEqual([]);
      expect(notification).toMatchObject({ resourceId: extraction.id });
      expect(notification?.variables).toEqual({ document: 'CV interne' });

      const [entree] = await journal('extraire');
      expect(entree).toMatchObject({
        resourceType: 'extraction_competences',
        resourceId: employeId,
        actorUserId: compteRh,
        after: {
          extractionId: extraction.id,
          fournisseur: 'LOCAL_LEXICAL',
          statut: 'TERMINEE',
          propositions: 5,
        },
      });
      const brut = JSON.stringify(entree);
      for (const fragment of ['Docker', 'SQL', 'Amina', 'exemple.tn', 'Competences']) {
        expect(brut).not.toContain(fragment);
      }
    });

    it('CA-4 — l’employé lit sous /moi les analyses faites sur ses documents, en compte', async () => {
      const extraction = await extractionReussie();
      await decider(proposition(extraction, 'Docker').id, { decision: 'REJETER' }).expect(201);

      const analyses = (
        await http().get(url('/moi/competences/analyses')).set('Cookie', cookieEmploye).expect(200)
      ).body as unknown[];
      expect(analyses).toEqual([
        expect.objectContaining({
          id: extraction.id,
          documentTitre: 'CV interne',
          statut: 'TERMINEE',
          propositionsValidees: 0,
          propositionsRejetees: 1,
        }),
      ]);
      expect(JSON.stringify(analyses)).not.toContain('Docker');
    });

    it('/moi/competences/analyses répond 404 à un compte sans dossier', async () => {
      await http().get(url('/moi/competences/analyses')).set('Cookie', cookieAdmin).expect(404);
    });

    it('lit les analyses d’un dossier, la politique et le lancement possible', async () => {
      const extraction = await extractionReussie();
      const lues = (
        await http()
          .get(url(`/employes/${employeId}/competences/extractions`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as ExtractionsDuDossier;
      expect(lues.politique.active).toBe(true);
      expect(lues.lancementPossible).toBe(true);
      expect(lues.niveauMax).toBeGreaterThan(1);
      expect(lues.extractions.map((e) => e.id)).toEqual([extraction.id]);

      // Son propre dossier ne s'analyse pas par soi : l'écran le sait d'avance.
      const miennes = (
        await http()
          .get(url(`/employes/${rhDossierId}/competences/extractions`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as ExtractionsDuDossier;
      expect(miennes.lancementPossible).toBe(false);
    });

    it('un dossier sans compte s’analyse, sans personne à informer', async () => {
      await activer();
      const documentId = await deposer(sansCompteId, pdfDuTexte(['Karim Jlassi', ...CV_TEXTE]));
      const extraction = (await lancer(sansCompteId, documentId).expect(201))
        .body as ExtractionCompetences;
      expect(extraction.statut).toBe('TERMINEE');
      expect(
        await runWithoutTenant('lecture (test)', () =>
          prisma.db.notification.count({ where: { type: 'competences.extraction.employe' } }),
        ),
      ).toBe(0);

      const lues = (
        await http()
          .get(url(`/employes/${sansCompteId}/competences/extractions`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as ExtractionsDuDossier;
      expect(lues.lancementPossible).toBe(true);
    });

    it('une panne de notification ne fait pas perdre l’analyse', async () => {
      jest
        .spyOn(app.get(NotificationService), 'envoyer')
        .mockRejectedValueOnce(new Error('courrier en panne'));
      const extraction = await extractionReussie();
      expect(extraction.statut).toBe('TERMINEE');
      expect(await journal('extraire')).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-7 — échecs
  // -------------------------------------------------------------------------

  describe('CA-7 — une analyse en échec est une réponse, et l’employé en est informé', () => {
    beforeEach(async () => {
      await activer();
    });

    it('TEXTE_ILLISIBLE — un PDF numérisé n’a pas de texte', async () => {
      const documentId = await deposer(employeId, pdf({ contenu: 'q 1 0 0 1 0 0 cm /Im1 Do Q' }));
      const extraction = (await lancer(employeId, documentId).expect(201))
        .body as ExtractionCompetences;
      expect(extraction).toMatchObject({
        statut: 'ECHEC',
        motifEchec: 'TEXTE_ILLISIBLE',
        caracteresTransmis: 0,
        propositions: [],
      });
      // CA-4 — informé même d'un échec : le document a été lu.
      expect(await notificationsDe(compteEmploye)).toHaveLength(1);
      const [entree] = await journal('extraire');
      expect(entree?.after).toMatchObject({ statut: 'ECHEC', motifEchec: 'TEXTE_ILLISIBLE' });
    });

    it('FORMAT_NON_LISIBLE — une archive DOCX sans corps de document', async () => {
      const docx = zip([{ nom: 'word/styles.xml', contenu: Buffer.from('<w:styles/>') }]);
      const documentId = await deposer(employeId, docx, { nomFichier: 'cv.docx' });
      const extraction = (await lancer(employeId, documentId).expect(201))
        .body as ExtractionCompetences;
      expect(extraction).toMatchObject({ statut: 'ECHEC', motifEchec: 'FORMAT_NON_LISIBLE' });
    });

    it('FOURNISSEUR_INDISPONIBLE — une panne du fournisseur ne fait pas un 500', async () => {
      jest
        .spyOn(app.get<FournisseurExtraction>(FOURNISSEUR_EXTRACTION), 'extraire')
        .mockRejectedValueOnce(new Error('fournisseur injoignable'));
      const documentId = await deposer(employeId, pdfDuTexte(CV_TEXTE));
      const extraction = (await lancer(employeId, documentId).expect(201))
        .body as ExtractionCompetences;
      expect(extraction).toMatchObject({
        statut: 'ECHEC',
        motifEchec: 'FOURNISSEUR_INDISPONIBLE',
        caracteresTransmis: 0,
      });
    });

    it('lit un CSV et un DOCX, et retient l’extraction (formats de la liste déclarée)', async () => {
      const csv = Buffer.from('competence;niveau\nKubernetes;3\nExcel;2\nAnglais;4\n', 'utf8');
      const idCsv = await deposer(employeId, csv, { nomFichier: 'competences.csv' });
      const parCsv = (await lancer(employeId, idCsv).expect(201)).body as ExtractionCompetences;
      expect(parCsv.propositions.map((p) => p.libelleDetecte).sort()).toEqual([
        'Anglais',
        'Excel',
        'Kubernetes',
      ]);

      const docx = zip([
        {
          nom: 'word/document.xml',
          contenu: Buffer.from(
            '<w:document><w:body><w:p><w:t>Compétences : Figma, Photoshop et UX design</w:t></w:p></w:body></w:document>',
          ),
        },
      ]);
      const idDocx = await deposer(employeId, docx, { nomFichier: 'cv.docx' });
      const parDocx = (await lancer(employeId, idDocx).expect(201)).body as ExtractionCompetences;
      expect(parDocx.propositions.map((p) => p.libelleDetecte).sort()).toEqual([
        'Figma',
        'Photoshop',
        'UX design',
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // Périmètre — ce qui s'analyse, et par qui
  // -------------------------------------------------------------------------

  describe('Périmètre — documents d’une liste déclarée, jamais son propre dossier', () => {
    beforeEach(async () => {
      await activer();
    });

    it('refuse un contrat par sa catégorie, avant d’en lire le contenu', async () => {
      const documentId = await deposer(employeId, pdfDuTexte(CV_TEXTE), { categorie: 'CONTRAT' });
      const refus = await lancer(employeId, documentId).expect(422);
      expect(refus.body.details?.[0]).toMatchObject({
        rule: 'extraction-document-non-analysable',
        params: { motif: 'CATEGORIE' },
      });
    });

    it('refuse un document CONFIDENTIEL_RH', async () => {
      const documentId = await deposer(employeId, pdfDuTexte(CV_TEXTE), {
        sensibilite: 'CONFIDENTIEL_RH',
      });
      const refus = await lancer(employeId, documentId).expect(422);
      expect(refus.body.details?.[0]?.params).toEqual({ motif: 'SENSIBILITE' });
    });

    it('refuse un format dont le texte ne se lit pas (image)', async () => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
      const documentId = await deposer(employeId, png, { nomFichier: 'diplome.png' });
      const refus = await lancer(employeId, documentId).expect(422);
      expect(refus.body.details?.[0]?.params).toEqual({ motif: 'FORMAT' });
    });

    it('trace la lecture d’un document sensible comme une consultation (HRP-045)', async () => {
      const documentId = await deposer(employeId, pdfDuTexte(CV_TEXTE), {
        sensibilite: 'SENSIBLE',
      });
      await lancer(employeId, documentId).expect(201);
      const consultations = await runWithoutTenant('lecture (test)', () =>
        prisma.db.documentAccessLog.findMany({ where: { documentId } }),
      );
      expect(consultations).toHaveLength(1);
    });

    it('répond 404 quand le document est celui d’un autre dossier', async () => {
      const documentId = await deposer(sansCompteId, pdfDuTexte(CV_TEXTE));
      await lancer(employeId, documentId).expect(404);
    });

    it('répond 404 sur un dossier inconnu', async () => {
      const documentId = await deposer(employeId, pdfDuTexte(CV_TEXTE));
      await lancer('01930000-0000-7000-8000-00000000dead', documentId).expect(404);
    });

    it('on n’analyse pas son propre dossier : 403 nommé', async () => {
      const documentId = await deposer(rhDossierId, pdfDuTexte(CV_TEXTE));
      const refus = await lancer(rhDossierId, documentId).expect(403);
      expect(refus.body.details?.[0]).toMatchObject({ rule: 'extraction-propre-dossier' });
    });

    it('permission sensible employes.competence.extraire : le manager et l’employé n’y ont pas droit', async () => {
      const documentId = await deposer(employeId, pdfDuTexte(CV_TEXTE));
      await lancer(employeId, documentId, cookieManager).expect(403);
      await lancer(employeId, documentId, cookieEmploye).expect(403);
      await http()
        .get(url(`/employes/${employeId}/competences/extractions`))
        .set('Cookie', cookieManager)
        .expect(403);
    });
  });

  // -------------------------------------------------------------------------
  // CA-1, CA-2, CA-3 — la décision
  // -------------------------------------------------------------------------

  describe('CA-1 / CA-3 — une décision par proposition, par la porte de HRP-105', () => {
    it('CA-3 — valider écrit la ligne « extraction assistée, validée par » l’acteur', async () => {
      const extraction = await extractionReussie();
      const python = proposition(extraction, 'Python');
      const validee = (
        await decider(python.id, {
          decision: 'VALIDER',
          competenceId: python.rapprochement?.competenceId,
          niveau: 3,
        }).expect(201)
      ).body as PropositionCompetence;

      expect(validee).toMatchObject({
        statut: 'VALIDEE',
        decideeParNom: 'Rania Haddad',
        // L'extrait est un morceau du document : il ne survit pas à la décision.
        extrait: null,
        dejaDetenue: { niveau: 3 },
      });
      expect(validee.decideeLe).not.toBeNull();

      const [ligne, ...autres] = (await competencesDu(employeId)).competences;
      expect(autres).toEqual([]);
      expect(ligne).toMatchObject({
        libelle: 'Python',
        niveau: 3,
        extractionAssistee: true,
        confirmeeParNom: 'Rania Haddad',
      });

      const [entree] = await journal('valider_proposition');
      expect(entree?.after).toMatchObject({
        propositionId: python.id,
        niveau: 3,
        rapprochementSuivi: true,
        creee: false,
      });

      // CA-1 — les autres propositions n'ont pas bougé.
      const relues = (
        await http()
          .get(url(`/employes/${employeId}/competences/extractions`))
          .set('Cookie', cookieRh)
          .expect(200)
      ).body as ExtractionsDuDossier;
      const restantes = relues.extractions[0]?.propositions.filter((p) => p.statut === 'PROPOSEE');
      expect(restantes).toHaveLength(4);
    });

    it('CA-3 — une réécriture manuelle rabat le drapeau à faux', async () => {
      const extraction = await extractionReussie();
      const python = proposition(extraction, 'Python');
      await decider(python.id, {
        decision: 'VALIDER',
        competenceId: python.rapprochement?.competenceId,
        niveau: 3,
      }).expect(201);

      await http()
        .post(url(`/employes/${employeId}/competences`))
        .set('Cookie', cookieRh)
        .send({ competenceId: python.rapprochement?.competenceId, niveau: 2 })
        .expect(201);
      const [ligne] = (await competencesDu(employeId)).competences;
      expect(ligne).toMatchObject({ niveau: 2, extractionAssistee: false });
    });

    it('CA-2 — le rapprochement est une suggestion : valider une autre compétence est permis', async () => {
      const extraction = await extractionReussie();
      const gestion = proposition(extraction, 'Gestion de projet');
      const autre = await creerCompetence('Pilotage de projet');
      await decider(gestion.id, { decision: 'VALIDER', competenceId: autre, niveau: 2 }).expect(
        201,
      );
      const [entree] = await journal('valider_proposition');
      expect(entree?.after).toMatchObject({ rapprochementSuivi: false, creee: false });
    });

    it('CA-2 — créer ajoute au référentiel, puis valide sur le dossier', async () => {
      const extraction = await extractionReussie();
      const docker = proposition(extraction, 'Docker');
      const validee = (
        await decider(docker.id, {
          decision: 'CREER',
          libelle: 'Docker',
          categorie: 'TECHNIQUE',
          niveau: 2,
        }).expect(201)
      ).body as PropositionCompetence;
      expect(validee.statut).toBe('VALIDEE');
      const [ligne] = (await competencesDu(employeId)).competences;
      expect(ligne).toMatchObject({ libelle: 'Docker', extractionAssistee: true });
      const [entree] = await journal('valider_proposition');
      expect(entree?.after).toMatchObject({ creee: true });
    });

    it('CA-2 — la création ne contourne pas le rapprochement : un libellé déjà pris est refusé', async () => {
      const extraction = await extractionReussie();
      const python = proposition(extraction, 'Python');
      await decider(python.id, {
        decision: 'CREER',
        libelle: 'python',
        categorie: 'TECHNIQUE',
        niveau: 2,
      }).expect(409);
      expect((await competencesDu(employeId)).competences).toEqual([]);
    });

    it('CA-2 — créer exige le droit d’enrichir le référentiel', async () => {
      const extraction = await extractionReussie();
      const docker = proposition(extraction, 'Docker');
      // Aucun rôle système ne détient l'extraction sans la configuration du
      // référentiel : le contexte est donc posé au service, tel que le
      // contrôleur le calculerait pour un rôle personnalisé qui n'a que
      // `employes.competence.extraire`.
      const service = app.get(ExtractionCompetencesService);
      await expect(
        runWithTenant(TENANT_A, () =>
          service.decider(
            docker.id,
            { decision: 'CREER', libelle: 'Docker', categorie: 'TECHNIQUE', niveau: 2 },
            {
              acteurUserId: compteRh,
              documents: { tous: true, equipe: false, userId: compteRh },
              relation: 'tous',
              peutCreerUneCompetence: false,
              adresseIp: null,
            },
          ),
        ),
      ).rejects.toMatchObject({
        details: [expect.objectContaining({ rule: 'extraction-creation-non-autorisee' })],
      });
    });

    it('rejeter efface l’extrait, n’écrit rien sur le dossier et se consigne', async () => {
      const extraction = await extractionReussie();
      const docker = proposition(extraction, 'Docker');
      const rejetee = (await decider(docker.id, { decision: 'REJETER' }).expect(201))
        .body as PropositionCompetence;
      expect(rejetee).toMatchObject({ statut: 'REJETEE', extrait: null });
      expect((await competencesDu(employeId)).competences).toEqual([]);
      const [entree] = await journal('rejeter_proposition');
      expect(entree).toMatchObject({
        resourceId: employeId,
        after: { propositionId: docker.id, libelleDetecte: 'Docker' },
      });
    });

    it('une proposition déjà tranchée répond 409 et nomme qui l’a tranchée', async () => {
      const extraction = await extractionReussie();
      const docker = proposition(extraction, 'Docker');
      await decider(docker.id, { decision: 'REJETER' }).expect(201);
      const refus = await decider(docker.id, { decision: 'REJETER' }).expect(409);
      expect(refus.body.details?.[0]).toMatchObject({
        rule: 'proposition-deja-tranchee',
        params: { par: 'Rania Haddad' },
      });
      expect(refus.body.details?.[0]?.params?.le).not.toBe('');
    });

    it('deux validations simultanées n’en font qu’une : la seconde répond 409', async () => {
      const extraction = await extractionReussie();
      const python = proposition(extraction, 'Python');
      const competences = app.get(CompetencesService);
      const original = competences.enregistrer.bind(competences);
      // Pendant que la porte de HRP-105 écrit, une autre décision tranche la
      // proposition : la mise à jour conditionnée au statut ne trouve rien.
      jest.spyOn(competences, 'enregistrer').mockImplementationOnce(async (...args) => {
        const ligne = await original(...args);
        await runWithoutTenant('décision concurrente (test)', () =>
          prisma.db.skillExtractionProposal.update({
            where: { id: python.id },
            data: {
              status: 'REJETEE',
              decidedAt: new Date(),
              decidedByUserId: compteRh,
              excerpt: null,
            },
          }),
        );
        return ligne;
      });
      const refus = await decider(python.id, {
        decision: 'VALIDER',
        competenceId: python.rapprochement?.competenceId,
        niveau: 3,
      }).expect(409);
      expect(refus.body.details?.[0]).toMatchObject({
        rule: 'proposition-deja-tranchee',
        params: { par: '', le: '' },
      });
    });

    it('répond 404 sur une proposition inconnue', async () => {
      await decider('01930000-0000-7000-8000-00000000beef', { decision: 'REJETER' }).expect(404);
    });

    it('ni le manager ni l’employé ne tranchent une proposition', async () => {
      const extraction = await extractionReussie();
      const docker = proposition(extraction, 'Docker');
      await decider(docker.id, { decision: 'REJETER' }, cookieManager).expect(403);
      await decider(docker.id, { decision: 'REJETER' }, cookieEmploye).expect(403);
    });

    it('CA-1 — aucune validation en bloc : une décision sans proposition n’existe pas', async () => {
      const extraction = await extractionReussie();
      await http()
        .post(url(`/competences/extractions/${extraction.id}/valider`))
        .set('Cookie', cookieRh)
        .send({})
        .expect(404);
      await decider(proposition(extraction, 'Docker').id, { decision: 'TOUT_VALIDER' }).expect(422);
    });

    it('on ne tranche pas une proposition sur son propre dossier', async () => {
      // L'analyse est lancée par un autre responsable RH sur le dossier de Rania.
      const autreRh = (
        await auth.createUser({ tenantId: TENANT_A, email: 'rh2@a.tn', password: MOT_DE_PASSE })
      ).id;
      await runWithTenant(TENANT_A, () => attributions.assignSystemRole(autreRh, ROLES.HR_MANAGER));
      const cookieAutreRh = `hrp_session=${(await auth.ouvrirSession(autreRh)).token}`;

      await activer();
      const documentId = await deposer(rhDossierId, pdfDuTexte(CV_TEXTE));
      const extraction = (await lancer(rhDossierId, documentId, cookieAutreRh).expect(201))
        .body as ExtractionCompetences;

      const refus = await decider(proposition(extraction, 'Docker').id, {
        decision: 'REJETER',
      }).expect(403);
      expect(refus.body.details?.[0]).toMatchObject({ rule: 'extraction-propre-dossier' });
    });
  });

  // -------------------------------------------------------------------------
  // Expiration — 30 jours
  // -------------------------------------------------------------------------

  describe('Expiration — une proposition non tranchée efface son extrait à trente jours', () => {
    it('expire les seules propositions encore ouvertes, au-delà de la durée', async () => {
      const extraction = await extractionReussie();
      await decider(proposition(extraction, 'Docker').id, { decision: 'REJETER' }).expect(201);

      const worker = app.get(ExtractionCompetencesWorker);
      expect(await worker.executer(new Date())).toBe(0);

      const dans31Jours = new Date(Date.now() + 31 * 86_400_000);
      expect(await worker.executer(dans31Jours)).toBe(4);

      const lignes = await runWithoutTenant('lecture (test)', () =>
        prisma.db.skillExtractionProposal.findMany({ select: { status: true, excerpt: true } }),
      );
      expect(lignes.filter((l) => l.status === 'EXPIREE')).toHaveLength(4);
      expect(lignes.every((l) => l.excerpt === null)).toBe(true);
      expect(lignes.filter((l) => l.status === 'REJETEE')).toHaveLength(1);
    });
  });
});
