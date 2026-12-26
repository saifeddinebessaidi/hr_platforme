import { Test } from '@nestjs/testing';
import { REFUS_CONTROLE, REFUS_DEMANDE, REFUS_SOLDE, ROLES, type ApercuDemande } from '@hrp/shared';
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
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Contrôles serveur à la demande de congé (HRP-061, `EXI-CON-03`).
 *
 * Tout passe par **l'appel direct**, en contournant le formulaire : c'est le
 * point du ticket. L'écran de `HRP-060` ferme déjà le bouton, et c'est très
 * bien — mais fermer un bouton n'empêche personne d'écrire une requête, et
 * ce fichier éprouve ce qui reste quand le formulaire n'est plus là.
 *
 * `TST-009` (solde) et `TST-010` (chevauchement) y sont reproduits à
 * l'identique, ainsi que le cas concurrent de `CA-5` — celui qu'aucun
 * contrôle applicatif ne tient sans verrou.
 */
describe('Contrôles serveur — demande de congé', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookie = '';
  let compteSalarie = '';
  /** Un second compte : depuis `HRP-063`, nul ne décide de sa propre demande. */
  let compteValideur = '';
  let dossier = '';
  let typeCp = '';
  let typePreavis = '';
  let typeDerogation = '';
  let typeRegularisation = '';
  let typeJustificatif = '';

  /** Lundi 7 au vendredi 11 juin 2027 : loin devant, cinq jours ouvrés. */
  const SEMAINE = { debut: '2027-06-07', fin: '2027-06-11' };

  const TYPE_AUTORISATION = {
    code: 'AUTO',
    name: 'Autorisation',
    nature: 'AUTORISATION',
    slotMinutes: 30,
    dailyCapMinutes: 120,
  };
  const TYPE_PLAFONNE = {
    code: 'MAL2',
    name: 'Congé maladie',
    nature: 'MALADIE',
    annualCapHalfDays: 8,
  };

  /**
   * Le prochain lundi et le mardi qui suit : toujours **à moins de quinze
   * jours** — donc trop tôt pour le préavis — et toujours **ouvrés**, ce
   * qu'un simple « dans trois jours » ne garantit pas : tombé un samedi, il
   * ferait répondre 422 « aucun jour décompté » au lieu du refus qu'on
   * éprouve.
   */
  const bientot = (): { debut: string; fin: string } => {
    const aujourdhui = new Date();
    const versLundi = (8 - aujourdhui.getUTCDay()) % 7 || 7;
    const lundi = Date.UTC(
      aujourdhui.getUTCFullYear(),
      aujourdhui.getUTCMonth(),
      aujourdhui.getUTCDate() + versLundi,
    );
    const jour = (decalage: number) =>
      new Date(lundi + decalage * 86_400_000).toISOString().slice(0, 10);
    return { debut: jour(0), fin: jour(1) };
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
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.leaveBalanceMovement.deleteMany({});
      await prisma.db.leaveRequest.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.notification.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    compteSalarie = (
      await auth.createUser({
        tenantId: TENANT_A,
        email: 'salarie@a.tn',
        password: MOT_DE_PASSE,
      })
    ).id;
    compteValideur = (
      await auth.createUser({
        tenantId: TENANT_A,
        email: 'valideur@a.tn',
        password: MOT_DE_PASSE,
      })
    ).id;

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);

      const type = async (code: string, options: Record<string, unknown> = {}) =>
        (
          await prisma.db.leaveType.create({
            data: { tenantId: TENANT_A, code, name: code, color: '#2e7d32', ...options },
            select: { id: true },
          })
        ).id;

      typeCp = await type('CP');
      typePreavis = await type('PREAVIS', { noticeDays: 15 });
      typeDerogation = await type('DEUIL', { noticeDays: 15, allowsWaiver: true });
      typeRegularisation = await type('RETRO', { allowsBackdated: true });
      typeJustificatif = await type('MALADIE', { requiresProof: true });

      const site = await prisma.db.site.create({
        data: {
          tenantId: TENANT_A,
          code: 'TUNIS',
          name: 'Tunis',
          country: 'TN',
          city: 'Tunis',
          timeZone: 'Africa/Tunis',
        },
        select: { id: true },
      });
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'DIR', name: 'Direction' },
        select: { id: true },
      });

      dossier = (
        await prisma.db.employee.create({
          data: {
            tenantId: TENANT_A,
            employeeNumber: 'A-001',
            firstName: 'Témoin',
            lastName: 'A-001',
            workEmail: 'a-001@a.tn',
            jobTitle: 'Poste',
            siteId: site.id,
            departmentId: departement.id,
            status: 'ACTIVE',
            hireDate: new Date('2020-01-01T00:00:00.000Z'),
            userId: compteSalarie,
          },
          select: { id: true },
        })
      ).id;
    });

    cookie = `hrp_session=${(await auth.ouvrirSession(compteSalarie)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  const crediter = (quantite: number, typeId = typeCp) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.leaveBalanceMovement.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossier,
          leaveTypeId: typeId,
          nature: 'ACQUISITION',
          quantityHalfDays: quantite,
          effectiveOn: new Date('2026-01-01T00:00:00.000Z'),
          period: `2026-${typeId.slice(-2)}`,
        },
      }),
    );

  const envoyer = (corps: object) =>
    request(app.getHttpServer()).post(url('/conges/demandes')).set('Cookie', cookie).send(corps);

  const deposer = (session: string) =>
    request(app.getHttpServer())
      .post(url('/conges/justificatifs'))
      .set('Cookie', session)
      .send({
        nomFichier: 'arret.pdf',
        contenuBase64: Buffer.from('%PDF-1.4\n%%EOF').toString('base64'),
      });

  const simuler = (corps: object) =>
    request(app.getHttpServer())
      .post(url('/conges/demandes/simuler'))
      .set('Cookie', cookie)
      .send(corps);

  /** Pose une demande en base, sans passer par les contrôles. */
  const poser = (debut: string, fin: string, statut: 'PENDING' | 'APPROVED' | 'CANCELLED') =>
    runWithTenant(TENANT_A, () =>
      prisma.db.leaveRequest.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossier,
          leaveTypeId: typeCp,
          startDate: new Date(`${debut}T00:00:00.000Z`),
          endDate: new Date(`${fin}T00:00:00.000Z`),
          halfDays: 2,
          status: statut,
          // Une décision a un instant **et** un auteur : la base le vérifie
          // depuis `HRP-062`, et un fixture sans décideur serait une ligne
          // dont personne ne répond. Depuis `HRP-064`, une annulation décidée
          // par un tiers porte en plus son motif — même exigence qu'au refus.
          ...(statut === 'PENDING'
            ? {}
            : { decidedAt: new Date(), decidedByUserId: compteValideur }),
          ...(statut === 'CANCELLED' ? { decisionReason: 'Annulation de contrôle' } : {}),
        },
        select: { id: true },
      }),
    );

  const regleDe = async (reponse: request.Response): Promise<string> =>
    String((reponse.body as { details?: { rule?: string }[] }).details?.[0]?.rule ?? '');

  // -------------------------------------------------------------------------
  // CA-1 — TST-009 et CA-CON-01 de la documentation produit : solde insuffisant.
  // -------------------------------------------------------------------------

  it('bloque une demande de 5 jours sur un solde de 3 et nomme le disponible — TST-009', async () => {
    await crediter(6); // 3 jours.

    const reponse = await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(409);

    expect(await regleDe(reponse)).toBe(REFUS_SOLDE.SOLDE_INSUFFISANT);
    // Un refus qui ne dit pas de combien on s'écarte ne se corrige pas.
    expect(reponse.body.details[0].params).toEqual({
      disponibleDemiJournees: 6,
      demandeDemiJournees: 10,
    });

    expect(await runWithoutTenant('contrôle (test)', () => prisma.db.leaveRequest.count({}))).toBe(
      0,
    );
  });

  // -------------------------------------------------------------------------
  // CA-2 — TST-010, chevauchement
  // -------------------------------------------------------------------------

  it('refuse une demande chevauchant une demande en attente et nomme le conflit — TST-010', async () => {
    await crediter(40);
    const existante = await poser('2027-06-09', '2027-06-15', 'PENDING');

    const reponse = await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(409);

    expect(await regleDe(reponse)).toBe(REFUS_CONTROLE.CHEVAUCHEMENT);
    expect(reponse.body.details[0].params).toEqual({
      demandeId: existante.id,
      debut: '2027-06-09',
      fin: '2027-06-15',
    });
  });

  it('refuse le chevauchement d’un seul jour', async () => {
    await crediter(40);
    await poser('2027-06-11', '2027-06-15', 'PENDING');

    expect(await regleDe(await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(409))).toBe(
      REFUS_CONTROLE.CHEVAUCHEMENT,
    );
  });

  it('refuse le chevauchement avec une demande d’un autre type', async () => {
    // `RG-CON-01` ne parle pas de type : un jour pris en congé payé ne peut
    // pas l'être aussi en maladie.
    await crediter(40);
    await crediter(40, typeJustificatif);
    await poser('2027-06-09', '2027-06-10', 'APPROVED');

    expect(await regleDe(await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(409))).toBe(
      REFUS_CONTROLE.CHEVAUCHEMENT,
    );
  });

  it('ignore une demande annulée', async () => {
    await crediter(40);
    await poser('2027-06-09', '2027-06-10', 'CANCELLED');

    await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(201);
  });

  it('laisse passer une demande qui suit sans toucher', async () => {
    await crediter(40);
    await poser('2027-06-12', '2027-06-15', 'APPROVED');

    await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(201);
  });

  // -------------------------------------------------------------------------
  // CA-3 — préavis et dérogation
  // -------------------------------------------------------------------------

  it('refuse une demande pour dans trois jours quand le préavis en exige quinze', async () => {
    await crediter(40, typePreavis);

    const reponse = await envoyer({ typeCongeId: typePreavis, ...bientot() }).expect(409);

    expect(await regleDe(reponse)).toBe(REFUS_CONTROLE.PREAVIS_NON_RESPECTE);
    expect(reponse.body.details[0].params).toMatchObject({ preavisJours: 15 });
  });

  it('accepte la même demande avec une dérogation motivée, si la politique l’autorise', async () => {
    await crediter(40, typeDerogation);

    await envoyer({
      typeCongeId: typeDerogation,
      ...bientot(),
      motifDerogation: 'Décès d’un proche, obsèques vendredi',
    }).expect(201);
  });

  it('refuse la dérogation là où la politique l’interdit, et le dit autrement', async () => {
    await crediter(40, typePreavis);

    const reponse = await envoyer({
      typeCongeId: typePreavis,
      ...bientot(),
      motifDerogation: 'Décès d’un proche, obsèques vendredi',
    }).expect(409);

    expect(await regleDe(reponse)).toBe(REFUS_CONTROLE.DEROGATION_INTERDITE);
  });

  it('refuse 422 un motif de dérogation trop court', async () => {
    // « urgent » n'est pas une justification : dix caractères au moins,
    // comme tout motif qui lève une règle (`HRP-021`).
    await crediter(40, typeDerogation);
    await envoyer({
      typeCongeId: typeDerogation,
      ...bientot(),
      motifDerogation: 'urgent',
    }).expect(422);
  });

  // -------------------------------------------------------------------------
  // CA-6 — période passée
  // -------------------------------------------------------------------------

  it('refuse une demande portant sur une période close', async () => {
    await crediter(40);

    const reponse = await envoyer({
      typeCongeId: typeCp,
      debut: '2026-03-02',
      fin: '2026-03-06',
    }).expect(409);

    expect(await regleDe(reponse)).toBe(REFUS_CONTROLE.PERIODE_PASSEE);
  });

  it('accepte le passé quand la politique régularise', async () => {
    await crediter(40, typeRegularisation);

    await envoyer({
      typeCongeId: typeRegularisation,
      debut: '2026-03-02',
      fin: '2026-03-06',
    }).expect(201);
  });

  // -------------------------------------------------------------------------
  // CA-4 — justificatif
  // -------------------------------------------------------------------------

  it('refuse une demande sans pièce quand le type l’exige', async () => {
    await crediter(40, typeJustificatif);

    expect(
      await regleDe(await envoyer({ typeCongeId: typeJustificatif, ...SEMAINE }).expect(409)),
    ).toBe(REFUS_CONTROLE.JUSTIFICATIF_REQUIS);
  });

  it('accepte la même demande avec un justificatif déposé', async () => {
    await crediter(40, typeJustificatif);

    const depose = await deposer(cookie).expect(201);

    const corps = {
      typeCongeId: typeJustificatif,
      ...SEMAINE,
      justificatifId: (depose.body as { id: string }).id,
    };
    await envoyer(corps).expect(201);

    // Une pièce ne sert qu'une demande.
    const reprise = await envoyer({ ...corps, debut: '2027-07-05', fin: '2027-07-09' }).expect(422);
    expect(await regleDe(reprise)).toBe(REFUS_DEMANDE.JUSTIFICATIF_INTROUVABLE);
  });

  it('refuse la pièce déposée par un collègue', async () => {
    await crediter(40, typeJustificatif);
    await runWithTenant(TENANT_A, () =>
      attributions.assignSystemRole(compteValideur, ROLES.EMPLOYEE),
    );
    const depose = await deposer(
      `hrp_session=${(await auth.ouvrirSession(compteValideur)).token}`,
    ).expect(201);

    const reponse = await envoyer({
      typeCongeId: typeJustificatif,
      ...SEMAINE,
      justificatifId: (depose.body as { id: string }).id,
    }).expect(422);
    expect(await regleDe(reponse)).toBe(REFUS_DEMANDE.JUSTIFICATIF_INTROUVABLE);
  });

  it('refuse un dépôt sans session', async () => {
    await deposer('').expect(401);
  });

  // -------------------------------------------------------------------------
  // Autorisations en heures et plafond annuel
  // -------------------------------------------------------------------------

  const creerType = (donnees: Record<string, unknown>) =>
    runWithTenant(
      TENANT_A,
      async () =>
        (
          await prisma.db.leaveType.create({
            data: {
              tenantId: TENANT_A,
              color: '#2e7d32',
              deductsBalance: false,
              ...donnees,
            } as never,
            select: { id: true },
          })
        ).id,
    );

  it('accorde 1 h 30 sous un plafond de 2 h, puis refuse ce qui le dépasse', async () => {
    const typeCongeId = await creerType(TYPE_AUTORISATION);
    const base = {
      typeCongeId,
      debut: SEMAINE.debut,
      fin: SEMAINE.debut,
      titre: 'Rendez-vous',
      motif: 'Dentiste',
    };

    const cree = await envoyer({ ...base, heureDebutMinutes: 540, dureeMinutes: 90 }).expect(201);
    expect(cree.body).toMatchObject({ dureeMinutes: 90, demiJournees: 0, titre: 'Rendez-vous' });

    const depasse = await envoyer({ ...base, heureDebutMinutes: 840, dureeMinutes: 60 }).expect(
      409,
    );
    expect(await regleDe(depasse)).toBe(REFUS_CONTROLE.PLAFOND_JOURNALIER);

    await envoyer({ ...base, heureDebutMinutes: 840, dureeMinutes: 30 }).expect(201);
  });

  it('refuse une durée hors créneau et une autorisation sans titre', async () => {
    const typeCongeId = await creerType(TYPE_AUTORISATION);
    const base = {
      typeCongeId,
      debut: SEMAINE.debut,
      fin: SEMAINE.debut,
      motif: 'Dentiste',
      heureDebutMinutes: 540,
    };

    expect(
      await regleDe(await envoyer({ ...base, titre: 'Rdv', dureeMinutes: 45 }).expect(409)),
    ).toBe(REFUS_CONTROLE.CRENEAU_NON_RESPECTE);
    expect(await regleDe(await envoyer({ ...base, dureeMinutes: 60 }).expect(409))).toBe(
      REFUS_CONTROLE.AUTORISATION_INCOMPLETE,
    );
  });

  it('plafonne une maladie en jours par an', async () => {
    const typeCongeId = await creerType(TYPE_PLAFONNE);
    expect(await regleDe(await envoyer({ typeCongeId, ...SEMAINE }).expect(409))).toBe(
      REFUS_CONTROLE.PLAFOND_ANNUEL,
    );
  });

  // -------------------------------------------------------------------------
  // CA-7 — statut de l'employé
  // -------------------------------------------------------------------------

  it('refuse une demande d’un dossier en pré-intégration', async () => {
    await crediter(40);
    await runWithoutTenant('contrôle (test)', () =>
      prisma.db.employee.update({ where: { id: dossier }, data: { status: 'PRE_ONBOARDING' } }),
    );

    expect(await regleDe(await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(409))).toBe(
      REFUS_CONTROLE.EMPLOYE_INELIGIBLE,
    );
  });

  it('laisse passer un dossier en préavis — il se solde souvent en congés', async () => {
    await crediter(40);
    await runWithoutTenant('contrôle (test)', () =>
      prisma.db.employee.update({
        where: { id: dossier },
        data: { status: 'NOTICE', departureDate: new Date('2027-12-31T00:00:00.000Z') },
      }),
    );

    await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(201);
  });

  // -------------------------------------------------------------------------
  // CA-5 — deux demandes concurrentes
  // -------------------------------------------------------------------------

  it('n’accepte qu’une seule de deux demandes concurrentes qui se chevauchent', async () => {
    await crediter(40);

    // Le cœur du ticket : sans verrou, les deux liraient « aucun
    // chevauchement » avant que l'une ou l'autre n'ait écrit.
    const resultats = await Promise.all([
      envoyer({ typeCongeId: typeCp, ...SEMAINE }),
      envoyer({ typeCongeId: typeCp, debut: '2027-06-09', fin: '2027-06-15' }),
    ]);

    const codes = resultats.map((reponse) => reponse.status).sort();
    expect(codes).toEqual([201, 409]);

    const refusee = resultats.find((reponse) => reponse.status === 409);
    expect(await regleDe(refusee as request.Response)).toBe(REFUS_CONTROLE.CHEVAUCHEMENT);

    expect(await runWithoutTenant('contrôle (test)', () => prisma.db.leaveRequest.count({}))).toBe(
      1,
    );
  });

  it('n’accepte qu’une seule de deux demandes concurrentes sur deux types différents', async () => {
    // Le verrou porte sur le **dossier** et non sur (dossier, type) : un
    // verrou par type laisserait passer ces deux-là.
    await crediter(40);
    await crediter(40, typeRegularisation);

    const resultats = await Promise.all([
      envoyer({ typeCongeId: typeCp, ...SEMAINE }),
      envoyer({ typeCongeId: typeRegularisation, ...SEMAINE }),
    ]);

    expect(resultats.map((reponse) => reponse.status).sort()).toEqual([201, 409]);
  });

  // -------------------------------------------------------------------------
  // L'aperçu dit ce que l'envoi fera
  // -------------------------------------------------------------------------

  it('annonce à l’aperçu tous les refus que l’envoi opposerait', async () => {
    await crediter(40);
    await poser('2027-06-09', '2027-06-15', 'PENDING');

    const apercu = (await simuler({ typeCongeId: typeCp, ...SEMAINE }).expect(200))
      .body as ApercuDemande;

    expect(apercu.refus.map((refus) => refus.code)).toEqual([REFUS_CONTROLE.CHEVAUCHEMENT]);
    // Et c'est bien celui-là que l'envoi oppose.
    expect(await regleDe(await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(409))).toBe(
      REFUS_CONTROLE.CHEVAUCHEMENT,
    );
  });

  it('cumule les refus à l’aperçu, là où l’envoi s’arrête au premier', async () => {
    await crediter(40, typePreavis);
    await runWithoutTenant('contrôle (test)', () =>
      prisma.db.leaveType.update({ where: { id: typePreavis }, data: { requiresProof: true } }),
    );

    const apercu = (await simuler({ typeCongeId: typePreavis, ...bientot() }).expect(200))
      .body as ApercuDemande;

    expect(apercu.refus.map((refus) => refus.code)).toEqual([
      REFUS_CONTROLE.PREAVIS_NON_RESPECTE,
      REFUS_CONTROLE.JUSTIFICATIF_REQUIS,
    ]);
  });

  // -------------------------------------------------------------------------
  // Journalisation
  // -------------------------------------------------------------------------

  it('ne consigne rien au journal d’audit quand un contrôle refuse', async () => {
    // Un contrôle qui joue est le fonctionnement normal du produit, pas un
    // acte métier à conserver : `warn` en journal technique, et rien ici.
    await crediter(6);
    await envoyer({ typeCongeId: typeCp, ...SEMAINE }).expect(409);

    const entrees = await runWithoutTenant('contrôle (test)', () =>
      prisma.db.journalAudit.findMany({ where: { resourceType: 'demande_conge' } }),
    );
    expect(entrees).toEqual([]);
  });
});
