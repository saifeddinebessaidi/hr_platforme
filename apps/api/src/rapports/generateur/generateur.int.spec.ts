import { Test } from '@nestjs/testing';
import {
  CSV_BOM,
  INDICATEURS,
  REFUS_GENERATEUR,
  ROLES,
  SCOPES,
  type CodeIndicateur,
  type DefinitionRapport,
  type DestinatairePartage,
  type DomaineCatalogue,
  type EstimationRapport,
  type ExecutionRapportVue,
  type RapportCalcule,
  type RapportComposeVue,
  type RapportsComposes,
  type ReponseCalculRapport,
  type ResultatIndicateur,
  type TableauDeBord,
  type ValeurComposee,
} from '@hrp/shared';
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
import { PrismaService } from '../../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../../test/db';
import { ExecutionsRapportWorker } from './executions-rapport.worker';

/**
 * Générateur de rapports configurable (`HRP-132`, `EXI-REP-04`, `RG-REP-01`).
 *
 * Tout passe par les **contrôleurs**, cookie compris (`HRP-080`, `HRP-094`) :
 * `CA-3` parle de périmètre, et l'éprouver sur le service aurait éprouvé le
 * mauvais chemin — la portée est posée par la garde, selon la porte.
 *
 * Le jeu de données, en 2026 :
 *
 *  • Produit (Tunis) : M-001 (manager, G1), E-001 à E-003 (G1), E-004 (G2),
 *    E-005 (sans grade), E-006 (sans grade, partie le 30 septembre), RH-001
 *    (sans grade) — huit personnes ;
 *  • Juridique (Sfax) : J-001 et J-002 (G1, partie le 30 juin) — deux
 *    personnes, sous le seuil de cinq ;
 *  • équipe directe de M-001 : E-001 à E-006, six personnes ;
 *  • vingt-sept dossiers « d'archive », chacun sur son grade, partis en
 *    2021 : ils n'existent pas en 2026, mais portent l'axe des grades de
 *    2019-2021 au-delà du plafond de coût (`CA-6`).
 */
describe('Générateur de rapports — HRP-132', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let worker: ExecutionsRapportWorker;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const PERIODE = { debut: '2026-01-01', fin: '2026-12-31' };
  const INCONNU = '01930000-0000-7000-8000-00000000ffff';

  let cookieRh = '';
  let cookieRh2 = '';
  let cookieAuteur = '';
  let cookieAdmin = '';
  let cookieAuditeur = '';
  let cookieChargeRh = '';
  let cookieManager = '';
  let cookieSalarie = '';
  let cookieMixte = '';

  let compteRh = '';
  let compteRh2 = '';
  let compteAuteur = '';
  let compteChargeRh = '';
  let compteManager = '';
  let compteSalarie = '';
  let compteParti = '';

  let produit = '';
  let juridique = '';
  let tunis = '';
  let sfax = '';
  let g1 = '';
  let g2 = '';

  const definition = (surcharge: Partial<DefinitionRapport> = {}): DefinitionRapport => ({
    version: 1,
    domaine: 'EMPLOYES',
    indicateurs: ['effectif', 'entrees', 'sorties', 'turnover'],
    dimensions: [],
    granularite: null,
    periode: PERIODE,
    filtres: {},
    visualisation: 'TABLEAU',
    ...surcharge,
  });

  /** 4 indicateurs × 12 mois × 3 grades : (36 + 1) × 5 = 185 calculs. */
  const DEFINITION_AVERTISSEMENT = definition({
    dimensions: ['GRADE', 'PERIODE'],
    granularite: 'MOIS',
  });

  /** 5 indicateurs × 36 mois × 3 grades : (108 + 1) × 6 = 654 calculs. */
  const DEFINITION_TACHE_DE_FOND = definition({
    indicateurs: ['effectif', 'entrees', 'sorties', 'turnover', 'repartition_departement'],
    dimensions: ['GRADE', 'PERIODE'],
    granularite: 'MOIS',
    periode: { debut: '2024-01-01', fin: '2026-12-31' },
  });

  const post = (chemin: string, corps: object, cookie: string) =>
    request(app.getHttpServer()).post(url(chemin)).set('Cookie', cookie).send(corps);
  const put = (chemin: string, corps: object, cookie: string) =>
    request(app.getHttpServer()).put(url(chemin)).set('Cookie', cookie).send(corps);
  const get = (chemin: string, cookie: string) =>
    request(app.getHttpServer()).get(url(chemin)).set('Cookie', cookie);

  const calculer = async (
    def: DefinitionRapport,
    cookie = cookieRh,
    porte = '/rapports/composes',
    confirmation?: boolean,
  ): Promise<RapportCalcule> => {
    const reponse = await post(
      `${porte}/calculer`,
      confirmation === undefined ? { definition: def } : { definition: def, confirmation },
      cookie,
    ).expect(201);
    const corps = reponse.body as ReponseCalculRapport;
    if (corps.statut !== 'CALCULE') throw new Error('calcul différé inattendu');
    return corps.rapport;
  };

  const tableauDeBord = async (
    filtres: Record<string, string> = {},
    cookie = cookieRh,
    porte = '/rapports',
  ): Promise<Map<string, ResultatIndicateur>> => {
    const corps = (
      await get(`${porte}/tableau-de-bord`, cookie)
        .query({ ...PERIODE, ...filtres })
        .expect(200)
    ).body as TableauDeBord;
    return new Map(
      corps.sections.flatMap((s) => s.indicateurs).map((resultat) => [resultat.code, resultat]),
    );
  };

  const chiffre = (valeurs: readonly ValeurComposee[], code: CodeIndicateur) => {
    const trouve = valeurs.find((v) => v.code === code);
    if (!trouve) throw new Error(`indicateur ${code} absent`);
    return trouve;
  };

  const journal = async (action: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { tenantId: TENANT_A, action, resourceType: 'rapport_compose' },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  const creerRapport = async (nom: string, def: DefinitionRapport, cookie = cookieRh) =>
    (await post('/rapports/composes', { nom, definition: def }, cookie).expect(201))
      .body as RapportComposeVue;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    worker = module.get(ExecutionsRapportWorker);
    const auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    await runWithTenant(TENANT_A, async () => {
      const site = async (code: string, name: string) =>
        (
          await prisma.db.site.create({
            data: {
              tenantId: TENANT_A,
              code,
              name,
              country: 'TN',
              city: name,
              timeZone: 'Africa/Tunis',
            },
            select: { id: true },
          })
        ).id;
      tunis = await site('TUNIS', 'Tunis');
      sfax = await site('SFAX', 'Sfax');
      const departement = async (code: string, name: string) =>
        (
          await prisma.db.department.create({
            data: { tenantId: TENANT_A, code, name },
            select: { id: true },
          })
        ).id;
      produit = await departement('PROD', 'Produit');
      juridique = await departement('JUR', 'Juridique');
      const grade = async (code: string, level: number) =>
        (
          await prisma.db.grade.create({
            data: { tenantId: TENANT_A, code, name: code, level },
            select: { id: true },
          })
        ).id;
      g1 = await grade('G1', 1);
      g2 = await grade('G2', 2);
    });

    const compte = async (email: string, role: string, portee?: string, ref?: string) => {
      const id = (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;
      await runWithTenant(TENANT_A, () =>
        attributions.assignSystemRole(id, role, portee as never, ref ?? null),
      );
      return id;
    };
    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;

    compteRh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    compteRh2 = await compte('rh2@a.tn', ROLES.HR_MANAGER);
    compteAuteur = await compte('auteur@a.tn', ROLES.HR_MANAGER);
    const compteAdmin = await compte('admin@a.tn', ROLES.TENANT_ADMIN);
    const compteAuditeur = await compte('auditeur@a.tn', ROLES.AUDITOR);
    compteChargeRh = await compte('charge@a.tn', ROLES.HR_OFFICER, SCOPES.DEPARTEMENT, juridique);
    compteManager = await compte('manager@a.tn', ROLES.MANAGER);
    compteSalarie = await compte('salarie@a.tn', ROLES.EMPLOYEE);
    compteParti = await compte('parti@a.tn', ROLES.HR_MANAGER);
    /*
     * Un rôle personnalisé découplerait `consulter` et `exporter` ; deux rôles
     * système le font aussi : l'auditeur lit l'entreprise, le responsable RH
     * porté sur un département n'exporte que ce département (`CA-5`).
     */
    const compteMixte = await compte('mixte@a.tn', ROLES.AUDITOR);
    await runWithTenant(TENANT_A, () =>
      attributions.assignSystemRole(compteMixte, ROLES.HR_MANAGER, SCOPES.DEPARTEMENT, produit),
    );

    cookieRh = await cookie(compteRh);
    cookieRh2 = await cookie(compteRh2);
    cookieAuteur = await cookie(compteAuteur);
    cookieAdmin = await cookie(compteAdmin);
    cookieAuditeur = await cookie(compteAuditeur);
    cookieChargeRh = await cookie(compteChargeRh);
    cookieManager = await cookie(compteManager);
    cookieSalarie = await cookie(compteSalarie);
    cookieMixte = await cookie(compteMixte);

    await runWithTenant(TENANT_A, async () => {
      await prisma.db.user.update({ where: { id: compteParti }, data: { status: 'DISABLED' } });
    });

    let rang = 0;
    const dossier = async (
      matricule: string,
      options: {
        managerId?: string;
        userId?: string;
        departementId?: string;
        siteId?: string;
        gradeId?: string;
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
                lastName: `${matricule}-${String(++rang)}`,
                workEmail: `${matricule.toLowerCase()}@a.tn`,
                jobTitle: 'Ingénieure',
                siteId: options.siteId ?? tunis,
                departmentId: options.departementId ?? produit,
                status: options.depart ? 'LEFT' : 'ACTIVE',
                hireDate: new Date(`${options.entree ?? '2020-01-01'}T00:00:00.000Z`),
                ...(options.depart
                  ? { departureDate: new Date(`${options.depart}T00:00:00.000Z`) }
                  : {}),
                ...(options.managerId ? { managerId: options.managerId } : {}),
                ...(options.userId ? { userId: options.userId } : {}),
                ...(options.gradeId ? { gradeId: options.gradeId } : {}),
              },
              select: { id: true },
            })
          ).id,
      );

    const manager = await dossier('M-001', { userId: compteManager, gradeId: g1 });
    for (const index of [1, 2, 3]) {
      await dossier(`E-00${String(index)}`, { managerId: manager, gradeId: g1 });
    }
    await dossier('E-004', { managerId: manager, gradeId: g2 });
    await dossier('E-005', { managerId: manager });
    await dossier('E-006', { managerId: manager, depart: '2026-09-30' });
    await dossier('RH-001', { userId: compteRh });
    await dossier('J-001', { departementId: juridique, siteId: sfax, gradeId: g1 });
    await dossier('J-002', {
      departementId: juridique,
      siteId: sfax,
      gradeId: g1,
      depart: '2026-06-30',
    });

    // Les archives : un grade chacune, parties en 2021.
    for (let index = 0; index < 27; index++) {
      const grade = await runWithTenant(
        TENANT_A,
        async () =>
          (
            await prisma.db.grade.create({
              data: {
                tenantId: TENANT_A,
                code: `ARCH-${String(index)}`,
                name: `Archive ${String(index)}`,
                level: 100 + index,
              },
              select: { id: true },
            })
          ).id,
      );
      await dossier(`A-${String(index).padStart(3, '0')}`, {
        gradeId: grade,
        entree: '2019-01-01',
        depart: '2021-06-30',
      });
    }
  }, 120_000);

  afterAll(async () => {
    await app.close();
  });

  // -------------------------------------------------------------------------
  describe('les deux portes et le catalogue — CA-1', () => {
    it('rend les domaines qui ont quelque chose à proposer, filtrés par les droits', async () => {
      const rh = (await get('/rapports/composes/catalogue', cookieRh).expect(200))
        .body as DomaineCatalogue[];
      const equipe = (await get('/rapports/equipe/composes/catalogue', cookieManager).expect(200))
        .body as DomaineCatalogue[];

      expect(rh.map((d) => d.code)).toEqual(['EMPLOYES', 'CONGES', 'EVALUATIONS']);
      const codesEquipe = equipe.flatMap((d) => d.indicateurs.map((i) => i.code));
      // Le manager ne lit ni les documents ni la distribution de sa propre notation.
      expect(codesEquipe).not.toContain('documents_expirant');
      expect(codesEquipe).not.toContain('distribution_scores');
    });

    it('déclare une permission par porte — 403 à qui n’a pas la sienne', async () => {
      await get('/rapports/composes/catalogue', cookieSalarie).expect(403);
      await get('/rapports/composes/catalogue', cookieManager).expect(403);
      await get('/rapports/equipe/composes/catalogue', cookieRh).expect(403);
      await post(
        '/rapports/equipe/composes/calculer',
        { definition: definition() },
        cookieRh,
      ).expect(403);
    });
  });

  // -------------------------------------------------------------------------
  describe('la définition, une forme fermée — CA-1, CA-7', () => {
    it('refuse une clé inconnue plutôt que de l’ignorer', async () => {
      await post(
        '/rapports/composes/calculer',
        { definition: { ...definition(), requete: 'SELECT * FROM employee' } },
        cookieRh,
      ).expect(422);
      await post(
        '/rapports/composes/calculer',
        { definition: definition(), sql: 'x' },
        cookieRh,
      ).expect(422);
    });

    it('refuse une dimension incompatible en nommant la règle', async () => {
      const refus = await post(
        '/rapports/composes/estimer',
        {
          definition: definition({
            indicateurs: ['repartition_departement'],
            dimensions: ['DEPARTEMENT'],
          }),
        },
        cookieRh,
      ).expect(422);
      expect(refus.body.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'definition.dimensions',
            rule: REFUS_GENERATEUR.DIMENSION_INCOMPATIBLE,
          }),
        ]),
      );
    });

    it('refuse un identifiant de filtre inconnu en 404 — département, site, grade', async () => {
      for (const filtres of [
        { departementId: INCONNU },
        { siteId: INCONNU },
        { gradeId: INCONNU },
      ]) {
        await post(
          '/rapports/composes/calculer',
          { definition: definition({ filtres }) },
          cookieRh,
        ).expect(404);
      }
    });
  });

  // -------------------------------------------------------------------------
  describe('le calcul — une cellule est un tableau de bord resserré (CA-2, CA-4)', () => {
    it('rend des totaux identiques au tableau de bord — CA-2', async () => {
      const rapport = await calculer(definition({ dimensions: ['DEPARTEMENT'] }));
      const tableau = await tableauDeBord();

      expect(rapport.porte).toBe('RH');
      expect(rapport.population).toBe(10);
      expect(rapport.cout.niveau).toBe('IMMEDIAT');
      expect(rapport.indicateurs.map((i) => i.code)).toEqual([
        'effectif',
        'entrees',
        'sorties',
        'turnover',
      ]);
      // `CA-9` — la définition voyage avec le chiffre.
      expect(rapport.indicateurs[3]?.definition).toBe(INDICATEURS.turnover.definition);

      for (const code of ['effectif', 'entrees', 'sorties', 'turnover'] as const) {
        const attendu = tableau.get(code);
        expect(chiffre(rapport.totaux, code)).toMatchObject({
          valeur: attendu?.valeur,
          population: attendu?.population,
          masque: attendu?.masque,
        });
      }
    });

    it('rend chaque cellule de département comme le tableau de bord filtré — CA-2', async () => {
      const rapport = await calculer(definition({ dimensions: ['DEPARTEMENT'] }));
      // Triées par libellé : « Juridique » avant « Produit ».
      expect(rapport.axes[0]?.valeurs.map((v) => v.libelle)).toEqual(['Juridique', 'Produit']);
      expect(rapport.cellules).toHaveLength(2);

      for (const [cellule, departementId] of [
        [rapport.cellules[0], juridique],
        [rapport.cellules[1], produit],
      ] as const) {
        const tableau = await tableauDeBord({ departementId });
        for (const code of ['effectif', 'sorties', 'turnover'] as const) {
          expect(chiffre(cellule?.valeurs ?? [], code)).toMatchObject({
            valeur: tableau.get(code)?.valeur,
            masque: tableau.get(code)?.masque,
          });
        }
      }
      expect(rapport.cellules[1]?.population).toBe(8);
    });

    it('masque la cellule de deux personnes, zéro compris — CA-4', async () => {
      const conges = await calculer(
        definition({
          domaine: 'CONGES',
          indicateurs: ['absence_jours', 'solde_moyen'],
          dimensions: ['DEPARTEMENT'],
        }),
      );
      const jur = conges.cellules[0];
      expect(jur?.population).toBe(2);
      for (const code of ['absence_jours', 'solde_moyen'] as const) {
        expect(chiffre(jur?.valeurs ?? [], code)).toMatchObject({
          masque: true,
          valeur: null,
          motifMasquage: 'EFFECTIF_INSUFFISANT',
        });
      }

      // Les mouvements d'effectif, eux, se lisent (`INDICATEURS_HORS_SEUIL`).
      const effectifs = await calculer(definition({ dimensions: ['DEPARTEMENT'] }));
      for (const code of ['effectif', 'entrees', 'sorties', 'turnover'] as const) {
        expect(chiffre(effectifs.cellules[0]?.valeurs ?? [], code).masque).toBe(false);
      }
    });

    it('masque même l’effectif dès qu’on découpe par grade, « sans grade » en dernier', async () => {
      const rapport = await calculer(definition({ dimensions: ['GRADE'] }));
      expect(rapport.axes[0]?.valeurs.map((v) => v.libelle)).toEqual(['G1', 'G2', 'Sans grade']);
      expect(rapport.axes[0]?.valeurs[2]?.cle).toBeNull();

      const [cG1, cG2, sansGrade] = rapport.cellules;
      expect(cG1?.population).toBe(6);
      expect(chiffre(cG1?.valeurs ?? [], 'effectif').masque).toBe(false);
      expect(cG2?.population).toBe(1);
      expect(chiffre(cG2?.valeurs ?? [], 'effectif')).toMatchObject({ masque: true, valeur: null });
      // E-005, E-006 et RH-001.
      expect(sansGrade?.population).toBe(3);
    });

    it('n’ouvre pas de colonne « sans grade » quand tout le monde en a un', async () => {
      const rapport = await calculer(
        definition({ dimensions: ['GRADE'], filtres: { departementId: juridique } }),
      );
      expect(rapport.axes[0]?.valeurs.map((v) => v.libelle)).toEqual(['G1']);
    });

    it('découpe par site et par période, rognée aux bornes', async () => {
      const parSite = await calculer(definition({ dimensions: ['SITE'] }));
      expect(parSite.axes[0]?.valeurs.map((v) => v.libelle)).toEqual(['Sfax', 'Tunis']);
      expect(parSite.cellules.map((c) => c.population)).toEqual([2, 8]);

      const parTrimestre = await calculer(
        definition({
          indicateurs: ['sorties'],
          dimensions: ['PERIODE'],
          granularite: 'TRIMESTRE',
          visualisation: 'COURBE',
        }),
      );
      expect(parTrimestre.axes[0]?.valeurs.map((v) => v.libelle)).toEqual([
        '2026-T1',
        '2026-T2',
        '2026-T3',
        '2026-T4',
      ]);
      expect(parTrimestre.cellules[1]?.valeurs[0]?.reference).toMatchObject({
        type: 'PERIODE',
        debut: '2026-04-01',
        fin: '2026-06-30',
      });
    });

    it('resserre par filtre, « sans grade » compris', async () => {
      const sansGrade = await calculer(definition({ filtres: { gradeId: null } }));
      expect(sansGrade.population).toBe(3);
      expect(sansGrade.cellules).toEqual([]);

      const resserre = await calculer(
        definition({ filtres: { departementId: produit, siteId: tunis, gradeId: g1 } }),
      );
      expect(resserre.population).toBe(4);
    });
  });

  // -------------------------------------------------------------------------
  describe('le périmètre vient de la porte — CA-3', () => {
    it('ne rend au manager que son équipe, axes compris', async () => {
      const rapport = await calculer(
        definition({ dimensions: ['DEPARTEMENT'] }),
        cookieManager,
        '/rapports/equipe/composes',
      );
      const tableau = await tableauDeBord({}, cookieManager, '/rapports/equipe');

      expect(rapport.porte).toBe('EQUIPE');
      expect(rapport.population).toBe(6);
      // Le Juridique n'apparaît pas en colonne vide.
      expect(rapport.axes[0]?.valeurs.map((v) => v.libelle)).toEqual(['Produit']);
      expect(chiffre(rapport.totaux, 'turnover').valeur).toBe(tableau.get('turnover')?.valeur);
    });

    it('écarte et dit un indicateur que le lecteur ne lit pas', async () => {
      const rapport = await calculer(
        definition({ indicateurs: ['effectif', 'documents_expirant'] }),
        cookieManager,
        '/rapports/equipe/composes',
      );
      expect(rapport.indicateursFermes).toEqual(['documents_expirant']);
      expect(rapport.totaux.map((v) => v.code)).toEqual(['effectif']);
    });

    it('refuse un rapport dont aucun indicateur n’est lisible', async () => {
      const refus = await post(
        '/rapports/equipe/composes/calculer',
        { definition: definition({ indicateurs: ['documents_expirant'] }) },
        cookieManager,
      ).expect(403);
      expect(refus.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.AUCUN_INDICATEUR_LISIBLE);
    });
  });

  // -------------------------------------------------------------------------
  describe('le coût — CA-6', () => {
    it('estime au serveur, sous la portée, sans rien calculer', async () => {
      const estimation = (
        await post(
          '/rapports/composes/estimer',
          { definition: DEFINITION_AVERTISSEMENT },
          cookieRh,
        ).expect(201)
      ).body as EstimationRapport;
      expect(estimation.axes).toEqual([
        { dimension: 'GRADE', valeurs: 3 },
        { dimension: 'PERIODE', valeurs: 12 },
      ]);
      expect(estimation.cout).toMatchObject({
        cellules: 36,
        calculs: 185,
        niveau: 'AVERTISSEMENT',
      });

      // Le même rapport, par la porte du manager : deux grades dans son équipe.
      const equipe = (
        await post(
          '/rapports/equipe/composes/estimer',
          { definition: DEFINITION_AVERTISSEMENT },
          cookieManager,
        ).expect(201)
      ).body as EstimationRapport;
      expect(equipe.axes[0]).toEqual({ dimension: 'GRADE', valeurs: 3 });
    });

    it('exige au serveur la confirmation d’un coût annoncé', async () => {
      const refus = await post(
        '/rapports/composes/calculer',
        { definition: DEFINITION_AVERTISSEMENT },
        cookieRh,
      ).expect(409);
      expect(refus.body.details?.[0]).toMatchObject({
        field: 'confirmation',
        rule: REFUS_GENERATEUR.CONFIRMATION_REQUISE,
        params: { calculs: 185, niveau: 'AVERTISSEMENT' },
      });

      const rapport = await calculer(
        DEFINITION_AVERTISSEMENT,
        cookieRh,
        '/rapports/composes',
        true,
      );
      expect(rapport.cellules).toHaveLength(36);
    });

    it('refuse au-delà du plafond, en 422 : la composition est à reformuler', async () => {
      const refus = await post(
        '/rapports/composes/estimer',
        {
          definition: {
            ...DEFINITION_TACHE_DE_FOND,
            periode: { debut: '2019-01-01', fin: '2021-12-31' },
          },
        },
        cookieRh,
      ).expect(422);
      expect(refus.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.TROP_COUTEUX);
    });
  });

  // -------------------------------------------------------------------------
  describe('les rapports enregistrés — CA-3, CA-5, CA-8', () => {
    let rapport: RapportComposeVue;

    it('enregistre la seule définition, et le consigne', async () => {
      rapport = await creerRapport(
        'Turnover par département',
        definition({ dimensions: ['DEPARTEMENT'] }),
      );
      expect(rapport).toMatchObject({
        nom: 'Turnover par département',
        createurActif: true,
        partages: [],
        archive: false,
        actions: {
          modifier: true,
          partager: true,
          archiver: true,
          reprendre: false,
          exporter: true,
        },
      });
      expect(rapport.createur.userId).toBe(compteRh);

      const ligne = await runWithTenant(TENANT_A, () =>
        prisma.db.composedReport.findUniqueOrThrow({ where: { id: rapport.id } }),
      );
      // Aucun chiffre, aucune population : une question.
      expect(Object.keys(ligne.definition as object).sort()).toEqual(
        Object.keys(definition()).sort(),
      );
      expect((await journal('creer')).map((e) => e.resourceId)).toContain(rapport.id);
    });

    it('réserve l’enregistrement à `rapports.compose.gerer`', async () => {
      await post(
        '/rapports/composes',
        { nom: 'x', definition: definition() },
        cookieAuditeur,
      ).expect(403);
    });

    it('ne consigne une modification que si quelque chose change — HRP-039', async () => {
      const avant = (await journal('modifier')).length;
      await put(
        `/rapports/composes/${rapport.id}`,
        {
          nom: 'Turnover par département',
          definition: definition({ dimensions: ['DEPARTEMENT'] }),
        },
        cookieRh,
      ).expect(200);
      expect(await journal('modifier')).toHaveLength(avant);

      const modifie = (
        await put(
          `/rapports/composes/${rapport.id}`,
          {
            nom: 'Turnover par département et site',
            definition: definition({
              dimensions: ['DEPARTEMENT'],
              filtres: { siteId: tunis, gradeId: null },
            }),
          },
          cookieRh,
        ).expect(200)
      ).body as RapportComposeVue;
      expect(modifie.nom).toBe('Turnover par département et site');
      const entrees = await journal('modifier');
      expect(entrees).toHaveLength(avant + 1);
      expect(entrees.at(-1)?.after).toMatchObject({ siteId: tunis, gradeId: 'SANS_GRADE' });

      // On revient à la définition de départ pour la suite.
      await put(
        `/rapports/composes/${rapport.id}`,
        {
          nom: 'Turnover par département',
          definition: definition({ dimensions: ['DEPARTEMENT'] }),
        },
        cookieRh,
      ).expect(200);
    });

    it('rend 404 à qui ne l’a ni écrit ni reçu', async () => {
      await get(`/rapports/composes/${rapport.id}`, cookieAuditeur).expect(404);
      await post(`/rapports/composes/${rapport.id}/calculer`, {}, cookieAuditeur).expect(404);
      await put(
        `/rapports/composes/${rapport.id}`,
        { nom: 'x', definition: definition() },
        cookieRh2,
      ).expect(404);
    });

    it('nomme la porte de chaque destinataire possible', async () => {
      const destinataires = (
        await get(`/rapports/composes/${rapport.id}/destinataires`, cookieRh).expect(200)
      ).body as DestinatairePartage[];
      const porteDe = (id: string) => destinataires.find((d) => d.userId === id)?.porte;
      expect(porteDe(compteChargeRh)).toBe('RH');
      expect(porteDe(compteManager)).toBe('EQUIPE');
      expect(porteDe(compteSalarie)).toBeUndefined();
      // Un compte coupé ne reçoit rien.
      expect(porteDe(compteParti)).toBeUndefined();
    });

    it('refuse un partage en double, à soi-même ou à qui ne peut pas l’ouvrir', async () => {
      const doublon = await put(
        `/rapports/composes/${rapport.id}/partages`,
        { destinataires: [compteManager, compteManager] },
        cookieRh,
      ).expect(422);
      expect(doublon.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.PARTAGES_EN_DOUBLE);

      for (const intrus of [compteRh, compteSalarie, compteParti]) {
        const refus = await put(
          `/rapports/composes/${rapport.id}/partages`,
          { destinataires: [compteManager, intrus] },
          cookieRh,
        ).expect(422);
        expect(refus.body.details?.[0]).toMatchObject({
          rule: REFUS_GENERATEUR.PARTAGE_NON_ELIGIBLE,
          params: { nombre: 1 },
        });
      }
    });

    it('partage le jeu en entier et consigne le diff — et rien quand rien ne change', async () => {
      const partage = (
        await put(
          `/rapports/composes/${rapport.id}/partages`,
          { destinataires: [compteChargeRh, compteManager, compteRh2] },
          cookieRh,
        ).expect(200)
      ).body as RapportComposeVue;
      expect(partage.partages.map((p) => p.userId).sort()).toEqual(
        [compteChargeRh, compteManager, compteRh2].sort(),
      );

      await put(
        `/rapports/composes/${rapport.id}/partages`,
        { destinataires: [compteChargeRh, compteManager, compteRh2] },
        cookieRh,
      ).expect(200);
      const retire = (
        await put(
          `/rapports/composes/${rapport.id}/partages`,
          { destinataires: [compteChargeRh, compteManager] },
          cookieRh,
        ).expect(200)
      ).body as RapportComposeVue;
      expect(retire.partages).toHaveLength(2);

      const entrees = await journal('partager');
      expect(entrees).toHaveLength(2);
      expect(entrees[1]?.after).toMatchObject({ ajoutes: [], retires: [compteRh2] });
    });

    it('ne montre pas les autres destinataires à un lecteur, et lui ferme les gestes', async () => {
      const lu = (await get(`/rapports/composes/${rapport.id}`, cookieChargeRh).expect(200))
        .body as RapportComposeVue;
      expect(lu.partages).toEqual([]);
      expect(lu.actions).toEqual({
        modifier: false,
        partager: false,
        archiver: false,
        reprendre: false,
        exporter: false,
      });

      const liste = (await get('/rapports/composes', cookieChargeRh).expect(200))
        .body as RapportsComposes;
      expect(liste.rapports.map((r) => r.id)).toContain(rapport.id);
    });

    it('se liste et se lit aussi par la porte de l’équipe — CA-3', async () => {
      const liste = (await get('/rapports/equipe/composes', cookieManager).expect(200))
        .body as RapportsComposes;
      expect(liste.rapports.map((r) => r.id)).toContain(rapport.id);
      expect(liste.executions).toEqual([]);

      const lu = (await get(`/rapports/equipe/composes/${rapport.id}`, cookieManager).expect(200))
        .body as RapportComposeVue;
      expect(lu.actions.exporter).toBe(false);
    });

    it('recalcule le rapport partagé sur le périmètre de qui l’ouvre — CA-3', async () => {
      const ouvrir = async (cookie: string, porte: string) => {
        const corps = (await post(`${porte}/${rapport.id}/calculer`, {}, cookie).expect(201))
          .body as ReponseCalculRapport;
        if (corps.statut !== 'CALCULE') throw new Error('différé');
        return corps.rapport;
      };
      const parRh = await ouvrir(cookieRh, '/rapports/composes');
      const parCharge = await ouvrir(cookieChargeRh, '/rapports/composes');
      const parManager = await ouvrir(cookieManager, '/rapports/equipe/composes');

      expect(parRh.population).toBe(10);
      // Le chargé RH est porté sur le Juridique : deux personnes, un seul axe.
      expect(parCharge.population).toBe(2);
      expect(parCharge.axes[0]?.valeurs.map((v) => v.libelle)).toEqual(['Juridique']);
      expect(parManager.population).toBe(6);
      expect(parManager.porte).toBe('EQUIPE');
    });

    it('réserve modifier, partager et archiver à l’auteur — 403 nommé', async () => {
      const refus = await put(
        `/rapports/composes/${rapport.id}`,
        { nom: 'détourné', definition: definition() },
        cookieChargeRh,
      );
      // Le chargé RH n'a pas `rapports.compose.gerer` : la garde le refuse d'abord.
      expect(refus.status).toBe(403);

      await put(
        `/rapports/composes/${rapport.id}/partages`,
        { destinataires: [compteChargeRh, compteManager, compteRh2] },
        cookieRh,
      ).expect(200);
      const nomme = await post(`/rapports/composes/${rapport.id}/archiver`, {}, cookieRh2).expect(
        403,
      );
      expect(nomme.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.RESERVE_A_L_AUTEUR);
    });

    it('exporte en CSV et le trace — CA-5', async () => {
      const reponse = await get(`/rapports/composes/${rapport.id}/export`, cookieRh).expect(200);
      expect(reponse.headers['content-type']).toContain('text/csv');
      expect(reponse.headers['content-disposition']).toContain(
        `rapport-compose-${rapport.id.slice(-12)}.csv`,
      );
      expect(reponse.text.startsWith(CSV_BOM)).toBe(true);
      expect(reponse.text).toContain('"Département";"Indicateur"');
      expect(reponse.text).toContain('"Total";');

      const traces = await journal('exporter');
      expect(traces.at(-1)).toMatchObject({ resourceId: rapport.id });
      expect(traces.at(-1)?.after).toMatchObject({
        executionId: null,
        population: 10,
        dimensions: ['DEPARTEMENT'],
        gradeId: null,
      });
    });

    it('refuse l’export sans `rapports.rh.exporter`', async () => {
      await get(`/rapports/composes/${rapport.id}/export`, cookieChargeRh).expect(403);
    });

    it('exige la confirmation à l’export aussi, et renvoie au différé au-delà du seuil', async () => {
      const avertissement = await creerRapport('Par grade et par mois', DEFINITION_AVERTISSEMENT);
      const refus = await get(`/rapports/composes/${avertissement.id}/export`, cookieRh).expect(
        409,
      );
      expect(refus.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.CONFIRMATION_REQUISE);
      expect(refus.headers['content-disposition']).toBeUndefined();
      await get(`/rapports/composes/${avertissement.id}/export`, cookieRh)
        .query({ confirmation: 'true' })
        .expect(200);

      const lourd = await creerRapport('Trois ans par grade', DEFINITION_TACHE_DE_FOND);
      const differe = await get(`/rapports/composes/${lourd.id}/export`, cookieRh)
        .query({ confirmation: 'true' })
        .expect(409);
      expect(differe.body.details?.[0]).toMatchObject({
        rule: REFUS_GENERATEUR.EXPORT_DIFFERE,
        params: { calculs: 654 },
      });
    });

    it('archive, retire de la liste et ne calcule plus — HRP-033', async () => {
      const archive = await creerRapport('À archiver', definition());
      const vue = (
        await post(`/rapports/composes/${archive.id}/archiver`, {}, cookieRh).expect(201)
      ).body as RapportComposeVue;
      expect(vue.archive).toBe(true);
      expect(vue.actions.exporter).toBe(false);
      expect((await journal('archiver')).map((e) => e.resourceId)).toContain(archive.id);

      const liste = (await get('/rapports/composes', cookieRh).expect(200))
        .body as RapportsComposes;
      expect(liste.rapports.map((r) => r.id)).not.toContain(archive.id);

      for (const reponse of [
        await post(`/rapports/composes/${archive.id}/calculer`, {}, cookieRh),
        await put(
          `/rapports/composes/${archive.id}`,
          { nom: 'x', definition: definition() },
          cookieRh,
        ),
        await post(`/rapports/composes/${archive.id}/archiver`, {}, cookieRh),
      ]) {
        expect(reponse.status).toBe(409);
        expect(reponse.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.ARCHIVE);
      }
    });

    it('ne calcule pas « au mieux » une définition que le schéma refuse aujourd’hui', async () => {
      const perime = await creerRapport('Périmé', definition());
      const ecrire = (brute: object) =>
        runWithTenant(TENANT_A, () =>
          prisma.db.composedReport.update({
            where: { id: perime.id },
            data: { definition: brute },
          }),
        );

      // Une règle resserrée : la règle voyage avec le refus.
      await ecrire(
        definition({ indicateurs: ['repartition_departement'], dimensions: ['DEPARTEMENT'] }),
      );
      const regle = await post(`/rapports/composes/${perime.id}/calculer`, {}, cookieRh).expect(
        409,
      );
      expect(regle.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.DIMENSION_INCOMPATIBLE);

      // Une forme qui ne se relit plus du tout.
      await ecrire({ version: 1, indicateurs: ['retire_du_registre'] });
      const forme = await post(`/rapports/composes/${perime.id}/calculer`, {}, cookieRh).expect(
        409,
      );
      expect(forme.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.DEFINITION_PERIMEE);
    });

    it('survit au départ de son auteur, et se reprend sous `rapports.compose.gerer` — CA-8', async () => {
      const orphelin = await creerRapport('Rapport de l’auteur', definition(), cookieAuteur);
      await put(
        `/rapports/composes/${orphelin.id}/partages`,
        { destinataires: [compteChargeRh, compteRh2] },
        cookieAuteur,
      ).expect(200);

      // L'auteur est là : une reprise serait une dépossession.
      const tot = await post(`/rapports/composes/${orphelin.id}/reprendre`, {}, cookieRh2).expect(
        409,
      );
      expect(tot.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.REPRISE_SANS_OBJET);

      await runWithTenant(TENANT_A, () =>
        prisma.db.user.update({ where: { id: compteAuteur }, data: { status: 'DISABLED' } }),
      );

      // Le destinataire l'ouvre toujours.
      const lu = (await get(`/rapports/composes/${orphelin.id}`, cookieChargeRh).expect(200))
        .body as RapportComposeVue;
      expect(lu.createurActif).toBe(false);
      expect(lu.actions.reprendre).toBe(false);
      await post(`/rapports/composes/${orphelin.id}/calculer`, {}, cookieChargeRh).expect(201);

      // Un porteur de `gerer` qui ne l'a jamais reçu le voit, pour pouvoir le reprendre.
      const liste = (await get('/rapports/composes', cookieAdmin).expect(200))
        .body as RapportsComposes;
      const vu = liste.rapports.find((r) => r.id === orphelin.id);
      expect(vu?.actions.reprendre).toBe(true);

      const repris = (
        await post(`/rapports/composes/${orphelin.id}/reprendre`, {}, cookieRh2).expect(201)
      ).body as RapportComposeVue;
      expect(repris.createur.userId).toBe(compteRh2);
      // Le repreneur sort des destinataires : on ne se partage pas son propre rapport.
      expect(repris.partages.map((p) => p.userId)).toEqual([compteChargeRh]);
      expect(repris.actions.modifier).toBe(true);

      const trace = (await journal('reprendre')).at(-1);
      expect(trace).toMatchObject({ resourceId: orphelin.id, actorUserId: compteRh2 });
      expect(trace?.before).toEqual({ auteur: compteAuteur });

      // Repris, il a de nouveau un auteur présent : l'administrateur ne le voit plus.
      await get(`/rapports/composes/${orphelin.id}`, cookieAdmin).expect(404);
      const encore = await post(
        `/rapports/composes/${orphelin.id}/reprendre`,
        {},
        cookieRh2,
      ).expect(409);
      expect(encore.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.REPRISE_SANS_OBJET);
    });
  });

  // -------------------------------------------------------------------------
  describe('la tâche de fond — CA-6', () => {
    let lourd: RapportComposeVue;
    let execution: ExecutionRapportVue;
    let adhoc: ExecutionRapportVue;

    it('diffère au-delà du seuil, après confirmation', async () => {
      lourd = (
        (await get('/rapports/composes', cookieRh).expect(200)).body as RapportsComposes
      ).rapports.find((r) => r.nom === 'Trois ans par grade') as RapportComposeVue;

      const refus = await post(`/rapports/composes/${lourd.id}/calculer`, {}, cookieRh).expect(409);
      expect(refus.body.details?.[0]?.params).toMatchObject({ niveau: 'TACHE_DE_FOND' });

      const corps = (
        await post(
          `/rapports/composes/${lourd.id}/calculer`,
          { confirmation: true },
          cookieRh,
        ).expect(201)
      ).body as ReponseCalculRapport;
      if (corps.statut !== 'DIFFERE') throw new Error('attendu différé');
      execution = corps.execution;
      expect(execution).toMatchObject({
        rapportId: lourd.id,
        nom: 'Trois ans par grade',
        porte: 'RH',
        statut: 'EN_ATTENTE',
        rapport: null,
        termineeLe: null,
        expireLe: null,
      });
      expect(execution.cout).toMatchObject({ calculs: 654, niveau: 'TACHE_DE_FOND' });

      const sansNom = (
        await post(
          '/rapports/composes/calculer',
          { definition: DEFINITION_TACHE_DE_FOND, confirmation: true },
          cookieRh,
        ).expect(201)
      ).body as ReponseCalculRapport;
      if (sansNom.statut !== 'DIFFERE') throw new Error('attendu différé');
      adhoc = sansNom.execution;
      expect(adhoc).toMatchObject({ rapportId: null, nom: null });
    });

    it('ne rend une exécution qu’à son demandeur, par sa porte — 404 sinon', async () => {
      const lue = (await get(`/rapports/composes/executions/${execution.id}`, cookieRh).expect(200))
        .body as ExecutionRapportVue;
      expect(lue.statut).toBe('EN_ATTENTE');
      await get(`/rapports/composes/executions/${execution.id}`, cookieAuditeur).expect(404);
      await get(`/rapports/equipe/composes/executions/${execution.id}`, cookieManager).expect(404);
    });

    it('n’exporte pas une exécution non terminée', async () => {
      const refus = await get(
        `/rapports/composes/executions/${execution.id}/export`,
        cookieRh,
      ).expect(409);
      expect(refus.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.EXECUTION_NON_TERMINEE);
    });

    it('calcule, échoue nommément, interrompt et efface — au nom du demandeur', async () => {
      const ilYADeuxHeures = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const inserer = (data: {
        requestedByUserId: string;
        gate?: string;
        definition?: object;
        status?: 'EN_ATTENTE' | 'EN_COURS';
        startedAt?: Date;
      }) =>
        runWithTenant(
          TENANT_A,
          async () =>
            (
              await prisma.db.composedReportRun.create({
                data: {
                  tenantId: TENANT_A,
                  requestedByUserId: data.requestedByUserId,
                  gate: data.gate ?? 'RH',
                  definition: (data.definition ?? definition()) as never,
                  estimate: {},
                  status: data.status ?? 'EN_ATTENTE',
                  ...(data.startedAt ? { startedAt: data.startedAt } : {}),
                },
                select: { id: true },
              })
            ).id,
        );

      // La composition non enregistrée est échue : elle s'efface sans être calculée.
      await runWithTenant(TENANT_A, () =>
        prisma.db.composedReportRun.update({
          where: { id: adhoc.id },
          data: { expiresAt: ilYADeuxHeures },
        }),
      );
      const interrompue = await inserer({
        requestedByUserId: compteRh,
        status: 'EN_COURS',
        startedAt: ilYADeuxHeures,
      });
      const coupe = await inserer({ requestedByUserId: compteParti });
      // Le responsable RH ne détient pas la porte de l'équipe.
      const sansPorte = await inserer({ requestedByUserId: compteRh, gate: 'EQUIPE' });
      const illisible = await inserer({ requestedByUserId: compteRh, definition: { version: 1 } });

      expect(await worker.executer()).toEqual({
        terminees: 1,
        echecs: 2,
        interrompues: 1,
        effacees: 1,
      });
      expect(await worker.executer()).toEqual({
        terminees: 0,
        echecs: 1,
        interrompues: 0,
        effacees: 0,
      });
      expect(await worker.executer()).toEqual({
        terminees: 0,
        echecs: 0,
        interrompues: 0,
        effacees: 0,
      });

      const etat = await runWithTenant(TENANT_A, () =>
        prisma.db.composedReportRun.findMany({
          where: { id: { in: [adhoc.id, interrompue, coupe, sansPorte, illisible] } },
          select: { id: true, status: true, lastError: true },
        }),
      );
      const motif = (id: string) => etat.find((e) => e.id === id);
      expect(motif(adhoc.id)).toBeUndefined();
      expect(motif(interrompue)).toMatchObject({ status: 'ECHEC', lastError: 'INTERROMPUE' });
      expect(motif(coupe)).toMatchObject({ status: 'ECHEC', lastError: 'COMPTE_INACTIF' });
      expect(motif(sansPorte)).toMatchObject({ status: 'ECHEC', lastError: 'PERMISSION' });
      expect(motif(illisible)).toMatchObject({ status: 'ECHEC', lastError: 'CALCUL' });
    }, 120_000);

    it('rend le résultat terminé, conservé un jour, et le liste', async () => {
      const lue = (await get(`/rapports/composes/executions/${execution.id}`, cookieRh).expect(200))
        .body as ExecutionRapportVue;
      expect(lue.statut).toBe('TERMINEE');
      expect(lue.rapport?.cellules).toHaveLength(108);
      expect(lue.rapport?.porte).toBe('RH');
      const duree = new Date(lue.expireLe ?? 0).getTime() - new Date(lue.termineeLe ?? 0).getTime();
      expect(duree).toBe(24 * 60 * 60 * 1000);

      // Les totaux de l'exécution sont ceux d'un calcul immédiat (`CA-2`).
      const immediat = await calculer(definition({ periode: DEFINITION_TACHE_DE_FOND.periode }));
      expect(chiffre(lue.rapport?.totaux ?? [], 'turnover').valeur).toBe(
        chiffre(immediat.totaux, 'turnover').valeur,
      );

      const liste = (await get('/rapports/composes', cookieRh).expect(200))
        .body as RapportsComposes;
      const listee = liste.executions.find((e) => e.id === execution.id);
      // La liste ne transporte pas le résultat : on le relit par l'exécution.
      expect(listee).toMatchObject({ statut: 'TERMINEE', rapport: null });
    });

    it('exporte le résultat différé et trace l’exécution — CA-5', async () => {
      const reponse = await get(
        `/rapports/composes/executions/${execution.id}/export`,
        cookieRh,
      ).expect(200);
      expect(reponse.headers['content-disposition']).toContain(
        `rapport-compose-${lourd.id.slice(-12)}.csv`,
      );
      expect(reponse.text).toContain('"Grade";"Période";"Indicateur"');

      const trace = (await journal('exporter')).at(-1);
      expect(trace).toMatchObject({ resourceId: lourd.id });
      expect(trace?.after).toMatchObject({ executionId: execution.id });
    });

    it('refuse l’export quand la portée d’export n’est pas celle de lecture — CA-5', async () => {
      const refus = await get(
        `/rapports/composes/executions/${execution.id}/export`,
        cookieMixte,
      ).expect(409);
      expect(refus.body.details?.[0]?.rule).toBe(REFUS_GENERATEUR.EXPORT_PORTEE_DIFFERENTE);
    });

    it('ne lance pas deux passes à la fois, et survit à un passage en échec', async () => {
      const { reveil } = worker as unknown as { reveil: { passer(): Promise<void> } };
      const espion = jest.spyOn(worker, 'executer');
      espion.mockRejectedValueOnce(new Error('base injoignable'));
      await Promise.all([reveil.passer(), reveil.passer()]);
      // La seconde passe a vu la première en cours et n'a rien lancé.
      expect(espion).toHaveBeenCalledTimes(1);
      await reveil.passer();
      expect(espion).toHaveBeenCalledTimes(2);
      espion.mockRestore();
    });

    it('n’arme sa minuterie qu’hors des tests, et la désarme à l’arrêt', () => {
      const avant = process.env['NODE_ENV'];
      const armer = jest.spyOn(global, 'setInterval');
      try {
        worker.onModuleInit();
        expect(armer).not.toHaveBeenCalled();
        process.env['NODE_ENV'] = 'development';
        worker.onModuleInit();
        expect(armer).toHaveBeenCalledTimes(1);
      } finally {
        process.env['NODE_ENV'] = avant;
        worker.onModuleDestroy();
        armer.mockRestore();
      }
    });
  });
});
