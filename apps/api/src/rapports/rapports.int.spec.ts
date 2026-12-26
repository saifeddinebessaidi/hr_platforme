import { Test } from '@nestjs/testing';
import {
  CODES_INDICATEUR,
  CODES_RECOMPOSABLES,
  CSV_BOM,
  INDICATEURS_HORS_SEUIL,
  ROLES,
  type CompositionIndicateur,
  type ResultatIndicateur,
  type TableauDeBord,
} from '@hrp/shared';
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
import { CampagneService } from '../performance/campagne.service';
import { ModeleEvaluationService } from '../performance/modele.service';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Socle de reporting (HRP-095, `EXI-REP-02`, `RG-REP-01`).
 *
 * Tout passe par le **contrôleur**, cookie compris : `CA-3` et `CA-4`
 * parlent de populations et de refus, et les éprouver sur le service aurait
 * éprouvé le mauvais chemin (`HRP-080`, `HRP-086`, `HRP-094`).
 *
 * Le jeu de données est **calculé à la main** et commenté ligne à ligne :
 * un indicateur dont on vérifie le chiffre contre le chiffre qu'il vient de
 * produire ne vérifie rien (`HRP-074`).
 */
describe('Socle de reporting — indicateurs', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';

  /**
   * Une date civile à `jours` d'ici.
   *
   * Les quatre alertes décrivent **ce jour** : les écrire en dur aurait fait
   * passer la suite une semaine puis échouer la suivante.
   */
  const dans = (jours: number): string =>
    new Date(Date.now() + jours * 24 * 60 * 60 * 1_000).toISOString().slice(0, 10);
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const PERIODE = { debut: '2026-01-01', fin: '2026-12-31' };

  let cookieRh = '';
  let cookieManager = '';
  let cookiePetitManager = '';
  let cookieSalarie = '';
  let cookieAuditeur = '';
  let produit = '';
  let juridique = '';
  let site = '';
  let typeConge = '';
  let dossierManager = '';
  let juriste = '';
  let juristePartie = '';
  let equipe: string[] = [];
  const petiteEquipe: string[] = [];

  /** Un appel sur la porte RH. */
  const rh = async (chemin: string, cookie = cookieRh, attendu = 200) =>
    request(app.getHttpServer())
      .get(url(`/rapports${chemin}`))
      .query(PERIODE)
      .set('Cookie', cookie)
      .expect(attendu);

  /** Le même appel sur la porte du manager. */
  const equipeDe = async (chemin: string, cookie = cookieManager, attendu = 200) =>
    request(app.getHttpServer())
      .get(url(`/rapports/equipe${chemin}`))
      .query(PERIODE)
      .set('Cookie', cookie)
      .expect(attendu);

  const indicateur = async (code: string, cookie = cookieRh): Promise<ResultatIndicateur> =>
    (await rh(`/indicateurs/${code}`, cookie)).body as ResultatIndicateur;

  const indicateurEquipe = async (
    code: string,
    cookie = cookieManager,
  ): Promise<ResultatIndicateur> =>
    (await equipeDe(`/indicateurs/${code}`, cookie)).body as ResultatIndicateur;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);
    const modeles = module.get(ModeleEvaluationService);
    const campagnes = module.get(CampagneService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const compte = async (email: string, role: string) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      await runWithTenant(TENANT_A, () =>
        attributions.assignSystemRole(id, role, undefined as never, null),
      );
      return id;
    };

    await runWithTenant(TENANT_A, async () => {
      site = (
        await prisma.db.site.create({
          data: {
            tenantId: TENANT_A,
            code: 'TUNIS',
            name: 'Tunis',
            country: 'TN',
            city: 'Tunis',
            timeZone: 'Africa/Tunis',
          },
          select: { id: true },
        })
      ).id;
      produit = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
          select: { id: true },
        })
      ).id;
      juridique = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'JUR', name: 'Juridique' },
          select: { id: true },
        })
      ).id;
      typeConge = (
        await prisma.db.leaveType.create({
          data: { tenantId: TENANT_A, code: 'CP', name: 'Congé payé', color: '#2e7d32' },
          select: { id: true },
        })
      ).id;
    });

    const dossier = async (
      matricule: string,
      options: {
        managerId?: string;
        userId?: string;
        departementId?: string;
        entree?: string;
        depart?: string;
      } = {},
    ): Promise<string> =>
      runWithTenant(
        TENANT_A,
        async () =>
          (
            await prisma.db.employee.create({
              data: {
                tenantId: TENANT_A,
                employeeNumber: matricule,
                firstName: 'Témoin',
                lastName: matricule,
                workEmail: `${matricule.toLowerCase()}@a.tn`,
                jobTitle: 'Ingénieure',
                siteId: site,
                departmentId: options.departementId ?? produit,
                status: options.depart ? 'LEFT' : 'ACTIVE',
                hireDate: new Date(`${options.entree ?? '2020-01-01'}T00:00:00.000Z`),
                ...(options.depart
                  ? { departureDate: new Date(`${options.depart}T00:00:00.000Z`) }
                  : {}),
                ...(options.managerId ? { managerId: options.managerId } : {}),
                ...(options.userId ? { userId: options.userId } : {}),
              },
              select: { id: true },
            })
          ).id,
      );

    const compteRh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const compteManager = await compte('manager@a.tn', ROLES.MANAGER);
    const comptePetitManager = await compte('petit@a.tn', ROLES.MANAGER);
    const compteSalarie = await compte('salarie@a.tn', ROLES.EMPLOYEE);
    /*
     * L'auditeur est le cas d'usage exact de la lecture seule : il détient
     * `rapports.rh.consulter` et **ni** `rapports.rh.exporter` **ni**
     * `conges.demande.valider`. Deux critères s'éprouvent sur lui sans rien
     * bricoler — `CA-4` et la colonne fermée de `CA-2`.
     */
    const compteAuditeur = await compte('auditeur@a.tn', ROLES.AUDITOR);

    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;
    cookieRh = await cookie(compteRh);
    cookieManager = await cookie(compteManager);
    cookiePetitManager = await cookie(comptePetitManager);
    cookieSalarie = await cookie(compteSalarie);
    cookieAuditeur = await cookie(compteAuditeur);

    /*
     * Quinze dossiers, et chaque chiffre du fichier se recompte à la main :
     *
     *  • seize dossiers en tout ;
     *  • présents au 1ᵉʳ janvier 2026 : 15 (tous sauf N-001, entré en mars) ;
     *  • présents au 31 décembre 2026 : 14 (E-006 et J-002 sont partis) ;
     *  • entrées de l'année : 1 — sorties : 2 ;
     *  • équipe directe de M-001 : E-001 à E-006 et N-001, soit 7 personnes.
     */
    dossierManager = await dossier('M-001', { userId: compteManager });
    equipe = [];
    for (const index of [1, 2, 3, 4, 5]) {
      equipe.push(await dossier(`E-00${String(index)}`, { managerId: dossierManager }));
    }
    equipe.push(await dossier('E-006', { managerId: dossierManager, depart: '2026-09-30' }));
    equipe.push(await dossier('N-001', { managerId: dossierManager, entree: '2026-03-01' }));

    const petitManager = await dossier('M-002', { userId: comptePetitManager });
    for (const index of [1, 2, 3]) {
      petiteEquipe.push(await dossier(`P-00${String(index)}`, { managerId: petitManager }));
    }

    await dossier('RH-001', { userId: compteRh });
    await dossier('S-001', { userId: compteSalarie });
    // Deux juristes, dont une partie en juin : la ligne du département tombe
    // à une personne au 31 décembre, et c'est le cas de `CA-5`.
    juriste = await dossier('J-001', { departementId: juridique });
    juristePartie = await dossier('J-002', { departementId: juridique, depart: '2026-06-30' });

    await runWithTenant(TENANT_A, async () => {
      /*
       * Deux absences accordées commençant dans la période, toutes deux au
       * département Produit : 10 et 6 demi-journées, soit 16 demi-journées
       * pour les 14 personnes de ce département — 8 jours divisés par 14
       * font 0,5714… jour, soit 57 centièmes une fois arrondi.
       *
       * La troisième commence en 2027 : elle ne doit pas entrer.
       *
       * **Les absences d'alerte vivent au Juridique**, et c'est voulu :
       * datées par rapport à aujourd'hui, elles franchiraient une fin
       * d'année et feraient varier une moyenne qu'on veut recompter à la
       * main. Le filtre de périmètre les tient à l'écart — et l'éprouve du
       * même coup.
       */
      const absence = async (employeeId: string, debut: string, fin: string, demi: number) =>
        prisma.db.leaveRequest.create({
          data: {
            tenantId: TENANT_A,
            employeeId,
            leaveTypeId: typeConge,
            startDate: new Date(`${debut}T00:00:00.000Z`),
            endDate: new Date(`${fin}T00:00:00.000Z`),
            halfDays: demi,
            status: 'APPROVED',
            // Une absence accordée porte sa décision et son décideur : la
            // base le vérifie (`HRP-062`).
            decidedAt: new Date(`${debut}T00:00:00.000Z`),
            decidedByUserId: compteRh,
          },
        });

      await absence(equipe[0] ?? '', '2026-02-02', '2026-02-06', 10);
      await absence(equipe[1] ?? '', '2026-07-01', '2026-07-03', 6);
      // Au large de l'horizon des alertes autant que de la période : elle
      // n'a qu'un rôle, montrer qu'un départ de période n'entre pas dans la
      // moyenne.
      await absence(equipe[2] ?? '', '2027-06-01', '2027-06-05', 10);

      /*
       * Les alertes se mesurent **à ce jour** : leurs dates sont donc
       * relatives à l'exécution, et non écrites en dur. Une seule absence
       * commence dans les trente jours — celle de dans cinq jours ; celle de
       * dans soixante est hors horizon, et celle d'hier a commencé.
       */
      await absence(juriste, dans(5), dans(7), 4);
      await absence(juriste, dans(60), dans(62), 4);
      await absence(juriste, dans(-1), dans(1), 4);

      // Deux demandes en attente, sans borne de date : c'est ce qui attend
      // une décision, pas ce qui s'est passé pendant la période.
      for (const [index, dossierId] of [juriste, juristePartie].entries()) {
        await prisma.db.leaveRequest.create({
          data: {
            tenantId: TENANT_A,
            employeeId: dossierId,
            leaveTypeId: typeConge,
            startDate: new Date(`${dans(90 + index)}T00:00:00.000Z`),
            endDate: new Date(`${dans(92 + index)}T00:00:00.000Z`),
            halfDays: 4,
            status: 'PENDING',
          },
        });
      }

      /*
       * Trois documents : un qui expire dans dix jours, un expiré le mois
       * dernier — qu'on vient précisément chercher —, un qui expire dans
       * trois mois et reste hors de l'alerte.
       */
      const document = async (employeeId: string, expireLe: string) => {
        const fichier = await prisma.db.file.create({
          data: {
            tenantId: TENANT_A,
            storageKey: `tenant/${TENANT_A}/employe_document/2026/${crypto.randomUUID()}`,
            originalName: 'contrat.pdf',
            fileType: 'PDF',
            sizeBytes: 1_024,
            checksum: 'a'.repeat(64),
            domain: 'employe_document',
          },
          select: { id: true },
        });
        await prisma.db.employeeDocument.create({
          data: {
            tenantId: TENANT_A,
            employeeId,
            fileId: fichier.id,
            title: 'Contrat',
            category: 'CONTRAT',
            expiresOn: new Date(`${expireLe}T00:00:00.000Z`),
          },
        });
      };

      await document(juriste, dans(10));
      await document(juristePartie, dans(-30));
      await document(juriste, dans(90));

      /*
       * Des mouvements de solde : 30 demi-journées acquises en tout, dont 4
       * datées de 2027 — hors période, elles ne comptent pas. Restent 26
       * demi-journées pour 16 personnes, soit 1,625 → 163 centièmes
       * (moitié vers le haut).
       */
      const mouvement = async (employeeId: string, quantite: number, date: string) =>
        prisma.db.leaveBalanceMovement.create({
          data: {
            tenantId: TENANT_A,
            employeeId,
            leaveTypeId: typeConge,
            nature: 'ACQUISITION',
            quantityHalfDays: quantite,
            effectiveOn: new Date(`${date}T00:00:00.000Z`),
          },
        });

      await mouvement(equipe[0] ?? '', 20, '2026-01-31');
      await mouvement(equipe[1] ?? '', 6, '2026-06-30');
      await mouvement(equipe[2] ?? '', 4, '2027-01-31');
    });

    /*
     * Une campagne dont la période évaluée se termine dans la période du
     * rapport. Dix dossiers ont un manager, mais E-006 est parti : la
     * campagne en écarte les statuts fermés (`HRP-078`), ce qui laisse neuf
     * évaluations. Six sont finalisées avec le même score — 66,67 % de
     * complétion, et une seule barre de distribution remplie.
     */
    const brouillon = await runWithTenant(TENANT_A, () =>
      modeles.creer({
        nom: 'Grille 2026',
        echelle: { minimum: 1, maximum: 5, pas: 'DEMI_POINT' },
        criteres: [
          { libelle: 'Qualité du travail', ponderation: 10_000, ordre: 0, obligatoire: true },
        ],
      }),
    );
    const modele = await runWithTenant(TENANT_A, () => modeles.publier(brouillon.id));
    const campagne = await runWithTenant(TENANT_A, () =>
      campagnes.creer({
        nom: 'Entretiens 2026',
        modeleId: modele.id,
        periodeDebut: '2026-01-01',
        periodeFin: '2026-12-31',
        ouvertureLe: '2027-01-05',
        clotureLe: '2027-01-31',
        criteres: {} as never,
      }),
    );
    await runWithTenant(TENANT_A, () => campagnes.lancer(campagne.id, true));

    await runWithTenant(TENANT_A, async () => {
      /*
       * Six évaluations finalisées, **désignées par leur évalué** : E-001 à
       * E-005 et P-001. Restent trois évaluations à faire — N-001, P-002 et
       * P-003 —, et c'est ce chiffre que l'alerte des retards recompte. Les
       * choisir par un `slice` sur un tri d'identifiants aurait rendu le
       * retard d'un manager imprévisible.
       *
       * 4,5 sur 5 = 90 % : toute la distribution tombe dans la dernière
       * tranche, et les neuf autres restent vides.
       */
      await prisma.db.evaluation.updateMany({
        where: {
          campaignId: campagne.id,
          employeeId: { in: [...equipe.slice(0, 5), petiteEquipe[0] ?? ''] },
        },
        data: {
          status: 'FINALIZED',
          scoreHundredths: 450,
          submittedAt: new Date('2027-01-10T09:00:00.000Z'),
          finalizedAt: new Date('2027-01-20T09:00:00.000Z'),
        },
      });

      /*
       * L'échéance de la campagne est reportée dans le passé : les trois
       * évaluations qui restent sont alors **en retard**, ce que `HRP-081`
       * définit comme « à rendre, échéance dépassée ». Une campagne lancée
       * garde ses échéances modifiables (`HRP-078`).
       */
      await prisma.db.evaluationCampaign.update({
        where: { id: campagne.id },
        data: {
          opensOn: new Date(`${dans(-40)}T00:00:00.000Z`),
          closesOn: new Date(`${dans(-10)}T00:00:00.000Z`),
        },
      });
    });
  }, 120_000);

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — la définition voyage avec le chiffre
  // -------------------------------------------------------------------------

  it('rend la définition, la formule et l’unité avec chaque valeur — CA-1', async () => {
    const corps = (await rh('/indicateurs')).body as ResultatIndicateur[];

    expect(corps.length).toBeGreaterThan(0);
    for (const resultat of corps) {
      expect(resultat.definition.length).toBeGreaterThan(20);
      expect(resultat.formule.length).toBeGreaterThan(20);
      expect(resultat.sources.length).toBeGreaterThan(0);
      expect(resultat.libelle).not.toBe('');
    }
  });

  it('dit les bornes de la période, incluses — CA-7', async () => {
    const effectif = await indicateur('effectif');

    expect(effectif.reference).toEqual({ type: 'PERIODE', ...PERIODE, bornes: 'INCLUSES' });
  });

  // -------------------------------------------------------------------------
  // CA-2 — le turnover
  // -------------------------------------------------------------------------

  it('compte l’effectif, les entrées et les sorties sur les dates — CA-2', async () => {
    expect((await indicateur('effectif')).valeur).toBe(14);
    expect((await indicateur('entrees')).valeur).toBe(1);
    expect((await indicateur('sorties')).valeur).toBe(2);
  });

  it('applique départs ÷ effectif moyen, et affiche la formule — CA-2, RG-REP-01', async () => {
    const turnover = await indicateur('turnover');

    // 2 départs ÷ ((15 + 14) / 2 = 14,5) = 13,7931… → 13,79 %.
    expect(turnover.valeur).toBe(1379);
    expect(turnover.unite).toBe('CENTIEMES_POURCENT');
    expect(turnover.formule).toContain('effectif moyen');
  });

  it('n’oublie pas qu’un parti du 30 septembre comptait encore au 1ᵉʳ janvier', async () => {
    const janvier = (
      await request(app.getHttpServer())
        .get(url('/rapports/indicateurs/effectif'))
        .query({ debut: '2026-01-01', fin: '2026-01-01' })
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as ResultatIndicateur;

    expect(janvier.valeur).toBe(15);
  });

  // -------------------------------------------------------------------------
  // CA-3 — le périmètre, sans filtre côté client
  // -------------------------------------------------------------------------

  it('restreint la valeur au périmètre du manager, sans qu’il filtre — CA-3', async () => {
    const entreprise = await indicateur('effectif');
    const monEquipe = await indicateurEquipe('effectif');

    // Équipe directe de M-001 : E-001 à E-005 et N-001 au 31 décembre.
    expect(monEquipe.valeur).toBe(6);
    expect(entreprise.valeur).toBe(14);
  });

  it('calcule le turnover du manager sur sa seule équipe — CA-3', async () => {
    const turnover = await indicateurEquipe('turnover');

    // 1 départ ÷ ((6 + 6) / 2 = 6) = 16,6666… → 16,67 %.
    expect(turnover.valeur).toBe(1667);
  });

  it('refuse au manager la porte des RH, et au salarié les deux — CA-3, CA-4', async () => {
    await rh('/indicateurs', cookieManager, 403);
    await rh('/indicateurs', cookieSalarie, 403);
    await equipeDe('/indicateurs', cookieSalarie, 403);
  });

  // -------------------------------------------------------------------------
  // CA-4 — un indicateur sensible
  // -------------------------------------------------------------------------

  it('refuse 403 l’indicateur sensible à qui n’a pas la permission — CA-4', async () => {
    await equipeDe('/indicateurs/distribution_scores', cookieManager, 403);
    expect((await indicateur('distribution_scores')).forme).toBe('SERIE');
  });

  it('écarte du catalogue l’indicateur que l’appelant ne peut pas demander — CA-4', async () => {
    const pourLeManager = ((await equipeDe('/indicateurs')).body as ResultatIndicateur[]).map(
      (r) => r.code,
    );
    const pourLesRh = ((await rh('/indicateurs')).body as ResultatIndicateur[]).map((r) => r.code);

    expect(pourLeManager).not.toContain('distribution_scores');
    expect(pourLesRh).toContain('distribution_scores');
    expect(pourLeManager).toContain('effectif');
  });

  // -------------------------------------------------------------------------
  // CA-5 — le seuil de ré-identification
  // -------------------------------------------------------------------------

  it('ne masque pas l’effectif d’un petit département : l’annuaire le montre déjà', async () => {
    const repartition = await indicateur('repartition_departement');
    const lignes = Object.fromEntries(repartition.series.map((l) => [l.libelle, l]));

    expect(repartition.masque).toBe(false);
    expect(lignes['Produit']).toMatchObject({ valeur: 13, masque: false });
    expect(lignes['Juridique']).toMatchObject({ valeur: 1, masque: false, motifMasquage: null });
  });

  it('masque tout indicateur hors mouvements d’effectif à un manager de moins de cinq personnes — CA-5', async () => {
    const effectif = await indicateurEquipe('effectif', cookiePetitManager);
    expect(effectif.valeur).toBe(3);
    expect(effectif.masque).toBe(false);
    expect(effectif.compositionMasquee).toBe(false);

    const solde = await indicateurEquipe('solde_moyen', cookiePetitManager);
    expect(solde.valeur).toBeNull();
    expect(solde.masque).toBe(true);
    expect(solde.motifMasquage).toBe('EFFECTIF_INSUFFISANT');
    // La population reste lisible : c'est elle qui explique le masquage.
    expect(solde.population).toBe(3);
  });

  // -------------------------------------------------------------------------
  // CA-6 — une seule implémentation
  // -------------------------------------------------------------------------

  it('rend la même valeur depuis la liste et depuis le détail — CA-6', async () => {
    const liste = (await rh('/indicateurs')).body as ResultatIndicateur[];

    for (const depuisLaListe of liste) {
      const depuisLeDetail = await indicateur(depuisLaListe.code);
      expect(depuisLeDetail).toEqual(depuisLaListe);
    }
  });

  // -------------------------------------------------------------------------
  // Les indicateurs de congés et de performance
  // -------------------------------------------------------------------------

  it('compte les absences accordées commençant dans la période', async () => {
    const absences = (
      await request(app.getHttpServer())
        .get(url('/rapports/indicateurs/absence_jours'))
        .query({ ...PERIODE, departementId: produit })
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as ResultatIndicateur;

    // 16 demi-journées = 8 jours, pour les 14 personnes du Produit → 0,57 jour.
    expect(absences.valeur).toBe(57);
    expect(absences.population).toBe(14);
    expect(absences.unite).toBe('CENTIEMES_JOUR');
  });

  it('moyenne les soldes sur les mouvements antérieurs au dernier jour', async () => {
    const solde = await indicateur('solde_moyen');

    // 26 demi-journées pour 16 personnes → 1,63 demi-journée.
    expect(solde.valeur).toBe(163);
  });

  it('rapporte les évaluations finalisées à celles attendues', async () => {
    const completion = await indicateur('completion_evaluations');

    // 6 finalisées sur 9 attendues → 66,666… → 66,67 %.
    expect(completion.valeur).toBe(6667);
  });

  it('range les scores par tranche de dix points, et masque les tranches creuses', async () => {
    const distribution = await indicateur('distribution_scores');

    expect(distribution.series).toHaveLength(10);
    expect(distribution.series[9]).toMatchObject({
      libelle: '90 – 100 %',
      valeur: 6,
      masque: false,
    });
    // Une tranche vide est masquée comme une tranche de deux : dire « zéro »
    // là où le seuil se tait apprendrait que les autres valent un à quatre.
    expect(distribution.series[0]).toMatchObject({ valeur: null, masque: true });
  });

  // -------------------------------------------------------------------------
  // Le sélecteur de période
  // -------------------------------------------------------------------------

  it('refuse un sélecteur de population inconnu plutôt que de l’ignorer', async () => {
    await request(app.getHttpServer())
      .get(url('/rapports/indicateurs/effectif'))
      .query({ ...PERIODE, gradeId: juridique })
      .set('Cookie', cookieRh)
      .expect(422);
  });

  it('refuse une période à l’envers', async () => {
    await request(app.getHttpServer())
      .get(url('/rapports/indicateurs/effectif'))
      .query({ debut: '2026-12-31', fin: '2026-01-01' })
      .set('Cookie', cookieRh)
      .expect(422);
  });

  it('refuse un code d’indicateur inconnu', async () => {
    await request(app.getHttpServer())
      .get(url('/rapports/indicateurs/satisfaction'))
      .query(PERIODE)
      .set('Cookie', cookieRh)
      .expect(422);
  });
  // -------------------------------------------------------------------------
  // HRP-096 — le tableau de bord `REP-DSH-001`
  // -------------------------------------------------------------------------

  describe('tableau de bord — HRP-096', () => {
    const bord = async (
      parametres: Record<string, string> = {},
      cookie = cookieRh,
      porte = '/rapports',
      attendu = 200,
    ) =>
      request(app.getHttpServer())
        .get(url(`${porte}/tableau-de-bord`))
        .query({ ...PERIODE, ...parametres })
        .set('Cookie', cookie)
        .expect(attendu);

    const tableau = async (
      parametres: Record<string, string> = {},
      cookie = cookieRh,
      porte = '/rapports',
    ): Promise<TableauDeBord> => (await bord(parametres, cookie, porte)).body as TableauDeBord;

    const carte = (vue: TableauDeBord, code: string): ResultatIndicateur | undefined =>
      vue.sections.flatMap((section) => section.indicateurs).find((i) => i.code === code);

    it('rend les quatre sections, la période appliquée et la population — CA-1', async () => {
      const vue = await tableau();

      expect(vue.sections.map((section) => section.code)).toEqual([
        'EFFECTIFS',
        'CONGES',
        'PERFORMANCE',
        'ALERTES',
      ]);
      expect(vue.periode).toEqual({ ...PERIODE, bornes: 'INCLUSES' });
      expect(vue.population).toBe(16);
      expect(vue.perimetre).toEqual({ departement: null, site: null });
      // Les treize indicateurs du registre, et pas un de plus.
      expect(vue.sections.flatMap((s) => s.indicateurs)).toHaveLength(CODES_INDICATEUR.length);
    });

    it('porte la définition, la formule et la référence de chaque carte — CA-2', async () => {
      const vue = await tableau();

      for (const indicateur of vue.sections.flatMap((s) => s.indicateurs)) {
        expect(indicateur.definition.length).toBeGreaterThan(20);
        expect(indicateur.formule.length).toBeGreaterThan(20);
        expect(indicateur.reference.type).toBe(
          indicateur.temporalite === 'INSTANT' ? 'INSTANT' : 'PERIODE',
        );
      }
    });

    it('rend exactement le chiffre du détail, carte par carte — CA-5', async () => {
      const vue = await tableau();

      for (const depuisLeBord of vue.sections.flatMap((s) => s.indicateurs)) {
        const depuisLeDetail = await indicateur(depuisLeBord.code);
        expect(depuisLeDetail).toEqual(depuisLeBord);
      }
    });

    /*
     * `CA-4` — une seule période pour toutes les cartes de période, et les
     * alertes qui ne bougent pas : elles décrivent ce jour, et un filtre qui
     * les ferait varier aurait menti sur ce qu'elles comptent.
     */
    it('recalcule tous les indicateurs de période sur la période demandée — CA-4', async () => {
      const annee = await tableau();
      const premierSemestre = await tableau({ debut: '2026-01-01', fin: '2026-06-30' });

      for (const indicateur of premierSemestre.sections.flatMap((s) => s.indicateurs)) {
        if (indicateur.temporalite === 'PERIODE') {
          expect(indicateur.reference).toEqual({
            type: 'PERIODE',
            debut: '2026-01-01',
            fin: '2026-06-30',
            bornes: 'INCLUSES',
          });
        }
      }

      // Une sortie du second semestre n'est plus comptée ; l'autre l'est.
      expect(carte(annee, 'sorties')?.valeur).toBe(2);
      expect(carte(premierSemestre, 'sorties')?.valeur).toBe(1);
      // Les alertes, elles, sont les mêmes des deux côtés.
      expect(carte(premierSemestre, 'demandes_en_attente')?.valeur).toBe(
        carte(annee, 'demandes_en_attente')?.valeur,
      );
    });

    it('compte les alertes à ce jour, et non sur la période', async () => {
      const vue = await tableau();

      // Une seule absence commence dans les trente jours : celle de dans
      // cinq jours. Celle de dans soixante est hors horizon, celle d'hier a
      // commencé.
      expect(carte(vue, 'absences_a_venir')?.valeur).toBe(1);
      // Une seule absence est en cours aujourd'hui : celle d'hier à demain.
      // Ni celle de dans cinq jours ni les absences datées en dur de 2026
      // et 2027 ne couvrent ce jour.
      expect(carte(vue, 'absents_aujourdhui')?.valeur).toBe(1);
      // Deux documents : celui qui expire dans dix jours et celui qui est
      // expiré depuis un mois. Celui de dans trois mois attend son tour.
      expect(carte(vue, 'documents_expirant')?.valeur).toBe(2);
      expect(carte(vue, 'demandes_en_attente')?.valeur).toBe(2);
      // Trois évaluations restent à rendre sur une campagne dont l'échéance
      // est passée : N-001, P-002 et P-003.
      expect(carte(vue, 'evaluations_en_retard')?.valeur).toBe(3);
    });

    /*
     * `CA-3` — le manager voit son équipe, et les cartes qui demandent une
     * permission qu'il n'a pas ne lui sont pas rendues du tout.
     */
    it('retire au manager les cartes dont il n’a pas la permission — CA-3', async () => {
      const vue = await tableau({}, cookieManager, '/rapports/equipe');
      const codes = vue.sections.flatMap((s) => s.indicateurs).map((i) => i.code);

      expect(codes).not.toContain('documents_expirant');
      expect(codes).not.toContain('distribution_scores');
      // Ce qu'il garde : la complétion de ses évaluations et ses retards.
      expect(codes).toContain('completion_evaluations');
      expect(codes).toContain('evaluations_en_retard');
      expect(codes).toContain('demandes_en_attente');
      // Son équipe directe, et personne d'autre : sept dossiers.
      expect(vue.population).toBe(7);
      expect(carte(vue, 'effectif')?.valeur).toBe(6);
      // Une seule de ses évaluations reste à rendre — celle de N-001.
      expect(carte(vue, 'evaluations_en_retard')?.valeur).toBe(1);
    });

    it('masque tout le tableau sous le seuil de ré-identification — CA-7', async () => {
      const vue = await tableau({}, cookiePetitManager, '/rapports/equipe');

      expect(vue.population).toBe(3);
      const masques = vue.sections
        .flatMap((s) => s.indicateurs)
        .filter((i) => !INDICATEURS_HORS_SEUIL.includes(i.code));
      expect(masques.length).toBeGreaterThan(0);
      for (const indicateur of masques) {
        expect(indicateur.masque).toBe(true);
        expect(indicateur.valeur).toBeNull();
        expect(indicateur.motifMasquage).toBe('EFFECTIF_INSUFFISANT');
      }
    });

    it('resserre sur un département sans élargir la portée', async () => {
      const vue = await tableau({ departementId: produit });

      expect(vue.perimetre.departement).toEqual({ id: produit, nom: 'Produit' });
      expect(vue.population).toBe(14);
      // Les quatorze du Produit moins E-006, partie le 30 septembre.
      expect(carte(vue, 'effectif')?.valeur).toBe(13);
      // Les alertes du Juridique sortent du périmètre.
      expect(carte(vue, 'demandes_en_attente')?.valeur).toBe(0);
    });

    it('masque un resserrement trop étroit plutôt que de le refuser', async () => {
      const vue = await tableau({ departementId: juridique });

      expect(vue.population).toBe(2);
      expect(carte(vue, 'solde_moyen')?.masque).toBe(true);
      // Un effectif ne se masque pas : une personne au dernier jour, c'est un.
      expect(carte(vue, 'effectif')).toMatchObject({ valeur: 1, masque: false });
    });

    it('resserre sur un site, et le nomme', async () => {
      const vue = await tableau({ siteId: site });

      expect(vue.perimetre.site).toEqual({ id: site, nom: 'Tunis' });
      expect(vue.population).toBe(16);
    });

    /*
     * Un identifiant inconnu est **refusé** : l'ignorer aurait rendu le
     * tableau de toute l'entreprise sous un titre de département.
     */
    it('refuse un département inconnu', async () => {
      await bord(
        { departementId: '0199a1b2-c3d4-7e8f-9012-3456789abcde' },
        cookieRh,
        '/rapports',
        404,
      );
    });

    it('refuse un salarié aux deux portes', async () => {
      await bord({}, cookieSalarie, '/rapports', 403);
      await bord({}, cookieSalarie, '/rapports/equipe', 403);
    });

    it('refuse au manager la porte des RH, et aux RH celle de l’équipe', async () => {
      await bord({}, cookieManager, '/rapports', 403);
      await bord({}, cookieRh, '/rapports/equipe', 403);
    });
  });
  // -------------------------------------------------------------------------
  // HRP-097 — composition et export
  // -------------------------------------------------------------------------

  describe('composition et export — HRP-097', () => {
    const composition = async (
      code: string,
      parametres: Record<string, string> = {},
      cookie = cookieRh,
      porte = '/rapports',
    ): Promise<CompositionIndicateur> =>
      (
        await request(app.getHttpServer())
          .get(url(`${porte}/indicateurs/${code}/composition`))
          .query({ ...PERIODE, ...parametres })
          .set('Cookie', cookie)
          .expect(200)
      ).body as CompositionIndicateur;

    const exporter = (
      parametres: Record<string, string> = {},
      cookie = cookieRh,
      code = 'sorties',
    ) =>
      request(app.getHttpServer())
        .get(url(`/rapports/indicateurs/${code}/export`))
        .query({ ...PERIODE, ...parametres })
        .set('Cookie', cookie);

    const journalDe = (action: string) =>
      runWithoutTenant('lecture du journal (test)', () =>
        prisma.db.journalAudit.findMany({ where: { action }, orderBy: { occurredAt: 'asc' } }),
      );

    /*
     * `CA-2` — le chiffre se recompose. C'est l'invariant du ticket, et il
     * porte sur **tous** les indicateurs dont l'unité est un comptage :
     * un total qui ne retombe pas sur ses lignes est un chiffre faux, ou une
     * composition qui décrit autre chose.
     */
    it('recompose exactement la valeur de chaque indicateur de comptage — CA-2', async () => {
      expect(CODES_RECOMPOSABLES.length).toBeGreaterThan(5);

      for (const code of CODES_RECOMPOSABLES) {
        const valeur = (await indicateur(code)).valeur;
        const lignes = await composition(code);
        expect([code, lignes.total]).toEqual([code, valeur]);
      }
    });

    it('liste les départs qui composent le turnover — CA-1, CA-2', async () => {
      const departs = await composition('turnover');

      expect(departs.type).toBe('EMPLOYE');
      expect(departs.libelleLigne).toContain('partie');
      expect(departs.total).toBe(2);
      expect(departs.items.map((ligne) => ligne.valeurs.matricule).sort()).toEqual([
        'E-006',
        'J-002',
      ]);
      // La date de départ voyage en ISO : c'est le fichier qui la reformate.
      expect(departs.items[0]?.valeurs.dateDepart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('pagine, et dit le total au-delà de la page — CA-1', async () => {
      const page = await composition('effectif', { page: '2', pageSize: '5' });

      expect(page.page).toBe(2);
      expect(page.items).toHaveLength(5);
      expect(page.total).toBe(14);
    });

    /*
     * `CA-2` — « sous réserve des permissions ». Le type de congé est ce que
     * `RG-CON-05` réserve à qui décide : l'auditeur lit le rapport, pas le
     * motif.
     */
    it('retire la colonne du type de congé à qui ne valide pas — CA-2', async () => {
      const rh = await composition('absence_jours');
      const auditeur = await composition('absence_jours', {}, cookieAuditeur);

      expect(rh.colonnes.map((c) => c.cle)).toContain('type');
      expect(auditeur.colonnes.map((c) => c.cle)).not.toContain('type');
      // Absente, et non vide : une colonne blanche dirait qu'elle existe.
      expect(Object.keys(auditeur.items[0]?.valeurs ?? {})).not.toContain('type');
      expect(auditeur.items[0]?.valeurs.debut).toBeDefined();
    });

    it('refuse la composition d’un indicateur dont la permission manque', async () => {
      await request(app.getHttpServer())
        .get(url('/rapports/equipe/indicateurs/distribution_scores/composition'))
        .query(PERIODE)
        .set('Cookie', cookieManager)
        .expect(403);
    });

    /*
     * `CA-6` — un agrégat masqué dont on pourrait dérouler les lignes
     * n'aurait rien masqué : les lignes sont nominatives là où l'agrégat ne
     * l'était pas.
     */
    it('refuse la composition sous le seuil de ré-identification — CA-6', async () => {
      const refus = await request(app.getHttpServer())
        .get(url('/rapports/indicateurs/absence_jours/composition'))
        .query({ ...PERIODE, departementId: juridique })
        .set('Cookie', cookieRh)
        .expect(409);

      // Le chiffre voyage dans les **paramètres** de la règle et non dans la
      // phrase : l'écran dit « 2 personnes, seuil de 5 » en français.
      expect(refus.body.details?.[0]).toMatchObject({
        field: 'perimetre',
        rule: 'seuil-reidentification',
        params: { population: 2, seuil: 5 },
      });
    });

    /*
     * `CA-6` sur l'export, et c'est un cas à part : le refus doit arriver
     * **avant** le premier octet. Préparé en cours de diffusion, il serait
     * parti après la marque d'ordre d'octets et l'en-tête — un 200 tronqué,
     * que personne ne lit comme un refus.
     */
    it('refuse l’export sous le seuil, et sans rien avoir écrit — CA-6', async () => {
      const refus = await request(app.getHttpServer())
        .get(url('/rapports/indicateurs/absence_jours/export'))
        .query({ ...PERIODE, departementId: juridique })
        .set('Cookie', cookieRh)
        .expect(409);

      expect(refus.body.details?.[0]?.rule).toBe('seuil-reidentification');
      expect(refus.headers['content-disposition']).toBeUndefined();
      expect(refus.text).not.toContain(CSV_BOM);
    });

    it('ouvre la liste de l’effectif d’une petite population', async () => {
      const petite = await composition('effectif', { departementId: juridique });
      expect(petite.total).toBeGreaterThan(0);
      expect(petite.total).toBeLessThan(5);
    });

    it('n’ouvre à un manager que la composition de son équipe — CA-8', async () => {
      const equipe = await composition('effectif', {}, cookieManager, '/rapports/equipe');

      // Son équipe directe à la fin de la période, et elle seule : la portée
      // est posée par l'extension, aucun filtre n'est écrit ici (`CA-8`).
      expect(equipe.total).toBe(6);
      expect(equipe.items.map((ligne) => ligne.valeurs.matricule).sort()).toEqual([
        'E-001',
        'E-002',
        'E-003',
        'E-004',
        'E-005',
        'N-001',
      ]);
    });

    // -----------------------------------------------------------------------
    // L'export
    // -----------------------------------------------------------------------

    it('écrit un CSV lisible d’un tableur francophone — CA-5', async () => {
      const reponse = await exporter();

      expect(reponse.status).toBe(200);
      expect(reponse.headers['content-type']).toContain('text/csv');
      expect(reponse.headers['content-disposition']).toContain('rapport-sorties.csv');

      const texte = reponse.text;
      // La marque d'ordre d'octets, le point-virgule, et des accents intacts.
      expect(texte.startsWith('\ufeff')).toBe(true);
      expect(texte).toContain('"Matricule";"Nom"');
      expect(texte).toContain('Département');
      // La date part en `JJ/MM/AAAA` : `2026-09-30` ne se trierait pas.
      expect(texte).toContain('30/09/2026');
      expect(texte).not.toContain('2026-09-30');
      // Deux départs, une ligne d'en-tête.
      expect(texte.trimEnd().split('\r\n')).toHaveLength(3);
    });

    it('ne sort du fichier que le périmètre demandé — CA-8', async () => {
      const reponse = await exporter({ departementId: produit });

      expect(reponse.status).toBe(200);
      expect(reponse.text).toContain('E-006');
      expect(reponse.text).not.toContain('J-002');
    });

    it('consigne l’acteur, l’indicateur, la période et le nombre de lignes — CA-3', async () => {
      await viderLeJournalDAudit(prisma);

      await exporter().expect(200);

      const journal = await journalDe('exporter');
      expect(journal).toHaveLength(1);
      expect(journal[0]).toMatchObject({
        tenantId: TENANT_A,
        resourceType: 'rapport',
        resourceId: 'sorties',
      });
      expect(journal[0]?.actorUserId).not.toBeNull();
      expect(journal[0]?.after).toMatchObject({
        indicateur: 'sorties',
        lignes: 2,
        periodeDebut: PERIODE.debut,
        periodeFin: PERIODE.fin,
      });
    });

    /*
     * `CA-4` — `rapports.rh.exporter` est une permission **sensible**
     * (`HRP-042`) : son refus part au journal par la garde, sans décorateur
     * à poser route par route et à oublier.
     */
    it('refuse l’export sans la permission, et consigne la tentative — CA-4', async () => {
      await viderLeJournalDAudit(prisma);

      await exporter({}, cookieAuditeur).expect(403);

      // L'entrée est écrite **détachée** de la requête (`HRP-042`) : sans
      // cette attente, l'assertion court contre une écriture non terminée, et
      // le test ne tombe qu'un jour sur deux.
      await flushAuditEvents();

      const journal = await journalDe('acces_refuse');
      expect(journal).toHaveLength(1);
      expect(journal[0]).toMatchObject({ tenantId: TENANT_A, resourceType: 'endpoint' });
      expect(journal[0]?.reason).toContain('rapports.rh.exporter');
    });

    it('n’offre pas d’export sur la porte de l’équipe', async () => {
      await request(app.getHttpServer())
        .get(url('/rapports/equipe/indicateurs/sorties/export'))
        .query(PERIODE)
        .set('Cookie', cookieManager)
        .expect(404);
    });

    it('refuse la composition d’un code inconnu', async () => {
      await request(app.getHttpServer())
        .get(url('/rapports/indicateurs/satisfaction/composition'))
        .query(PERIODE)
        .set('Cookie', cookieRh)
        .expect(422);
    });
  });
});
