import { Test } from '@nestjs/testing';
import {
  ROLES,
  type ChargeSynthese,
  type PhraseSynthese,
  type PolitiqueSynthese,
  type SyntheseRapport,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { AuthService } from '../../auth/auth.service';
import { PermissionCatalogService } from '../../authz/permission-catalog.service';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { RolesService } from '../../authz/roles.service';
import { API_PREFIX } from '../../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { flushAuditEvents } from '../../common/audit/audit-log';
import { runWithTenant, runWithoutTenant } from '../../common/tenant/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../../test/db';
import { IndicateursService } from '../indicateurs.service';
import {
  DESCRIPTEUR_REDACTION_LOCALE,
  FOURNISSEUR_SYNTHESE,
  RedactionLocaleParGabarits,
  type FournisseurSynthese,
} from './fournisseur';

/**
 * Synthèses de rapports (`HRP-131`), par l'API.
 *
 * Tout passe par le **contrôleur**, cookie compris : `CA-1` est une affaire
 * de porte et de portée, et l'éprouver sur le service aurait éprouvé le
 * mauvais chemin (`HRP-080`).
 *
 * Le rédacteur est **substitué** dans le module de test : par défaut il
 * délègue au rédacteur local livré (`LOCAL_GABARITS`), et chaque test d'échec
 * (`CA-9`) le fait échouer à sa façon — rien de ce qui est substitué ne
 * touche au calcul de la charge, qui reste celui de la production.
 */
describe('HRP-131 — synthèses de rapports', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let indicateurs: IndicateursService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;
  const PERIODE = { debut: '2026-01-01', fin: '2026-12-31' };
  /** Un nom qu'aucune synthèse ne doit jamais porter (`CA-3`, `CA-6`). */
  const NOM_TEMOIN = 'Zébulon';

  const reel = new RedactionLocaleParGabarits();
  let rediger: (charge: ChargeSynthese) => Promise<PhraseSynthese[]> = (charge) =>
    reel.rediger(charge);
  const chargesRecues: ChargeSynthese[] = [];
  const fournisseur: FournisseurSynthese = {
    descripteur: DESCRIPTEUR_REDACTION_LOCALE,
    rediger: (charge) => {
      chargesRecues.push(charge);
      return rediger(charge);
    },
  };

  let cookieAdmin = '';
  let cookieRh = '';
  let cookieManager = '';
  let cookieAuditeur = '';
  let compteAdmin = '';
  let compteRh = '';
  let produit = '';

  const politique = async (cookie = cookieRh): Promise<PolitiqueSynthese> =>
    (
      await request(app.getHttpServer())
        .get(url('/rapports/synthese/politique'))
        .set('Cookie', cookie)
        .expect(200)
    ).body as PolitiqueSynthese;

  const activer = (cookie: string, corps: object, attendu = 200) =>
    request(app.getHttpServer())
      .put(url('/rapports/synthese/politique'))
      .set('Cookie', cookie)
      .send(corps)
      .expect(attendu);

  const ACTIVATION = {
    active: true,
    fournisseur: 'LOCAL_GABARITS',
    conditionsAcceptees: true,
  };

  const synthese = (chemin: string, cookie: string, attendu = 201, corps: object = PERIODE) =>
    request(app.getHttpServer())
      .post(url(chemin))
      .set('Cookie', cookie)
      .send(corps)
      .expect(attendu);

  const journal = async (action: string, ressource: string) => {
    await flushAuditEvents();
    return runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { tenantId: TENANT_A, action, resourceType: ressource },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FOURNISSEUR_SYNTHESE)
      .useValue(fournisseur)
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    indicateurs = module.get(IndicateursService);
    const auth = module.get(AuthService);
    const attributions = module.get(RoleAssignmentService);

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
    const cookie = async (id: string) => `hrp_session=${(await auth.ouvrirSession(id)).token}`;

    compteAdmin = await compte('admin@a.tn', ROLES.TENANT_ADMIN);
    compteRh = await compte('rh@a.tn', ROLES.HR_MANAGER);
    const compteManager = await compte('manager@a.tn', ROLES.MANAGER);
    const compteAuditeur = await compte('auditeur@a.tn', ROLES.AUDITOR);
    cookieAdmin = await cookie(compteAdmin);
    cookieRh = await cookie(compteRh);
    cookieManager = await cookie(compteManager);
    cookieAuditeur = await cookie(compteAuditeur);

    /*
     * Neuf dossiers : l'entreprise passe le seuil de ré-identification
     * (cinq), l'équipe du manager — trois personnes — ne le passe pas. C'est
     * ce qui fait de `CA-1` et `CA-4` deux réponses différentes au même appel.
     */
    await runWithTenant(TENANT_A, async () => {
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
      produit = (
        await prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
          select: { id: true },
        })
      ).id;
      const dossier = async (matricule: string, options: { userId?: string; managerId?: string }) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: NOM_TEMOIN,
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: site.id,
              departmentId: produit,
              status: 'ACTIVE',
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              ...options,
            },
            select: { id: true },
          })
        ).id;

      await dossier('RH-001', { userId: compteRh });
      const manager = await dossier('M-001', { userId: compteManager });
      for (const index of [1, 2, 3]) await dossier(`E-00${String(index)}`, { managerId: manager });
      for (const index of [1, 2, 3, 4]) await dossier(`A-00${String(index)}`, {});
    });
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    rediger = (charge) => reel.rediger(charge);
  });

  describe('CA-7 — désactivée par défaut, activée par l’entreprise', () => {
    it('une entreprise qui n’a rien décidé ne synthétise rien (409)', async () => {
      const lue = await politique();
      expect(lue).toMatchObject({
        active: false,
        conditionsARenouveler: false,
        activeeLe: null,
        activeeParNom: null,
      });
      expect(lue.fournisseur.code).toBe('LOCAL_GABARITS');

      const refus = await synthese('/rapports/synthese', cookieRh, 409);
      expect(refus.body.details?.[0]?.rule).toBe('synthese-desactivee');
      expect(chargesRecues).toHaveLength(0);
    });

    it('l’auditeur lit la politique mais ne la règle pas', async () => {
      await politique(cookieAuditeur);
      await activer(cookieAuditeur, ACTIVATION, 403);
    });

    it('activer exige le fournisseur et l’acceptation de ses conditions', async () => {
      const refus = await activer(cookieAdmin, { active: true }, 422);
      expect(refus.body.details.map((d: { rule: string }) => d.rule)).toEqual([
        'synthese-fournisseur-requis',
        'synthese-conditions-non-acceptees',
      ]);

      const inconnu = await activer(
        cookieAdmin,
        { ...ACTIVATION, fournisseur: 'MODELE_EXTERNE' },
        422,
      );
      expect(inconnu.body.details[0]).toMatchObject({
        field: 'fournisseur',
        rule: 'synthese-fournisseur-inconnu',
        params: { attendu: 'LOCAL_GABARITS' },
      });
    });

    it('désactiver une fonction déjà fermée ne consigne rien', async () => {
      const lue = (await activer(cookieAdmin, { active: false })).body as PolitiqueSynthese;
      expect(lue.active).toBe(false);
      expect(await journal(AUDIT_ACTIONS.MODIFIER, AUDIT_RESOURCES.ENTREPRISE)).toHaveLength(0);
    });

    it('activée par un compte sans dossier : nommé par son adresse, consigné', async () => {
      const lue = (await activer(cookieAdmin, ACTIVATION)).body as PolitiqueSynthese;
      expect(lue).toMatchObject({ active: true, conditionsARenouveler: false });
      expect(lue.activeeParNom).toBe('admin@a.tn');
      expect(lue.activeeLe).not.toBeNull();

      const [entree] = await journal(AUDIT_ACTIONS.MODIFIER, AUDIT_RESOURCES.ENTREPRISE);
      expect(entree?.actorUserId).toBe(compteAdmin);
      expect(entree?.before).toEqual({ synthesesRapports: false });
      expect(entree?.after).toEqual({
        synthesesRapports: true,
        fournisseur: 'LOCAL_GABARITS',
        region: DESCRIPTEUR_REDACTION_LOCALE.region,
        transmissionExterne: false,
      });

      // Activer une fonction déjà ouverte ne change rien et ne consigne rien.
      await activer(cookieAdmin, ACTIVATION);
      expect(await journal(AUDIT_ACTIONS.MODIFIER, AUDIT_RESOURCES.ENTREPRISE)).toHaveLength(1);
    });
  });

  describe('CA-1 à CA-8 — la génération', () => {
    it('CA-1, CA-2, CA-5 — la porte RH : l’entreprise, chaque phrase citée', async () => {
      chargesRecues.length = 0;
      const reponse = (await synthese('/rapports/synthese', cookieRh)).body as SyntheseRapport;

      expect(reponse.statut).toBe('GENEREE');
      expect(reponse.motifEchec).toBeNull();
      expect(reponse.generationAutomatique).toBe(true);
      expect(reponse.porte).toBe('ENTREPRISE');
      expect(reponse.fournisseur).toBe(DESCRIPTEUR_REDACTION_LOCALE.nom);
      expect(reponse.phrases.length).toBeGreaterThan(0);
      expect(reponse.phrasesEcartees).toBe(0);

      const refs = new Set(reponse.sources.map((fait) => fait.ref));
      for (const phrase of reponse.phrases) {
        expect(phrase.references.length).toBeGreaterThan(0);
        for (const ref of phrase.references) expect(refs.has(ref)).toBe(true);
      }
      expect(reponse.sources.find((fait) => fait.code === 'effectif')?.valeur).toBe(9);

      // La charge transmise **est** celle que la réponse rend inspectable.
      expect(chargesRecues).toHaveLength(1);
      expect(chargesRecues[0]?.faits).toEqual(reponse.sources);
    });

    it('CA-3, CA-6 — rien de nominatif ne part : ni nom, ni identifiant, ni population', async () => {
      chargesRecues.length = 0;
      await synthese('/rapports/synthese', cookieRh);
      const charge = JSON.stringify(chargesRecues[0]);
      expect(charge).not.toContain(NOM_TEMOIN);
      expect(charge).not.toContain(compteRh);
      expect(charge).not.toContain('"population"');
      // Le département du filtre part par son **nom d'organisation**.
      chargesRecues.length = 0;
      await synthese('/rapports/synthese', cookieRh, 201, { ...PERIODE, departementId: produit });
      expect(chargesRecues[0]?.perimetre).toEqual({ departement: 'Produit', site: null });
      expect(JSON.stringify(chargesRecues[0])).not.toContain(produit);
    });

    it('CA-1, CA-4 — la porte du manager : son équipe, sous le seuil, dite et non transmise', async () => {
      chargesRecues.length = 0;
      const reponse = (await synthese('/rapports/equipe/synthese', cookieManager))
        .body as SyntheseRapport;

      expect(reponse.porte).toBe('EQUIPE');
      expect(reponse.statut).toBe('GENEREE');
      // Trois collaborateurs : l'effectif se lit (l'annuaire le montre déjà),
      // le turnover non.
      expect(reponse.sources.find((fait) => fait.code === 'effectif')?.valeur).toBe(3);
      expect(reponse.exclus).toContainEqual({
        code: 'turnover',
        libelle: 'Turnover',
        motif: 'EFFECTIF_INSUFFISANT',
      });
      expect(chargesRecues[0]?.faits.some((fait) => fait.code === 'turnover')).toBe(false);
    });

    it('CA-1 — chaque porte déclare sa permission : le manager ne prend pas celle des RH', async () => {
      await synthese('/rapports/synthese', cookieManager, 403);
    });

    it('le sélecteur est `.strict()` : un sélecteur de population est refusé', async () => {
      await synthese('/rapports/synthese', cookieRh, 422, {
        ...PERIODE,
        employeId: compteRh,
      });
    });

    it('CA-8 — tracée avec demandeur, périmètre et indicateurs, jamais le texte', async () => {
      const avant = (await journal(AUDIT_ACTIONS.SYNTHETISER, AUDIT_RESOURCES.SYNTHESE_RAPPORT))
        .length;
      const reponse = (await synthese('/rapports/synthese', cookieRh)).body as SyntheseRapport;
      const entrees = await journal(AUDIT_ACTIONS.SYNTHETISER, AUDIT_RESOURCES.SYNTHESE_RAPPORT);
      expect(entrees).toHaveLength(avant + 1);

      const entree = entrees.at(-1);
      expect(entree?.resourceId).toBe(reponse.id);
      expect(entree?.actorUserId).toBe(compteRh);
      expect(entree?.before).toBeNull();
      expect(entree?.after).toMatchObject({
        porte: 'ENTREPRISE',
        periode: PERIODE,
        perimetre: { departementId: null, siteId: null },
        fournisseur: 'LOCAL_GABARITS',
        transmissionExterne: false,
        statut: 'GENEREE',
        motifEchec: null,
        phrases: reponse.phrases.length,
        faitsTransmis: reponse.sources.length,
      });
      const after = entree?.after as { indicateurs: string[] };
      expect(after.indicateurs).toContain('effectif');

      const trace = JSON.stringify(entree?.after);
      for (const phrase of reponse.phrases) expect(trace).not.toContain(phrase.texte);
    });
  });

  describe('CA-9 — un échec est une réponse, pas une panne', () => {
    const echecTrace = async () =>
      (await journal(AUDIT_ACTIONS.SYNTHETISER, AUDIT_RESOURCES.SYNTHESE_RAPPORT)).at(-1)?.after;

    it('le rédacteur qui échoue rend FOURNISSEUR_INDISPONIBLE, le tableau de bord reste lisible', async () => {
      rediger = () => Promise.reject(new Error('service injoignable'));
      const reponse = (await synthese('/rapports/synthese', cookieRh)).body as SyntheseRapport;
      expect(reponse).toMatchObject({
        statut: 'ECHEC',
        motifEchec: 'FOURNISSEUR_INDISPONIBLE',
        phrases: [],
        generationAutomatique: true,
      });
      // La charge est rendue quand même : le lecteur voit ce qui serait parti.
      expect(reponse.sources.length).toBeGreaterThan(0);
      expect(await echecTrace()).toMatchObject({
        statut: 'ECHEC',
        motifEchec: 'FOURNISSEUR_INDISPONIBLE',
      });

      await request(app.getHttpServer())
        .get(url('/rapports/tableau-de-bord'))
        .query(PERIODE)
        .set('Cookie', cookieRh)
        .expect(200);
    });

    it('un rejet qui n’est pas une erreur est traité de même', async () => {
      rediger = () => Promise.reject('panne');
      const reponse = (await synthese('/rapports/synthese', cookieRh)).body as SyntheseRapport;
      expect(reponse.motifEchec).toBe('FOURNISSEUR_INDISPONIBLE');
    });

    it('CA-2 — un rédacteur qui ne cite rien : tout est écarté, et dit', async () => {
      rediger = () =>
        Promise.resolve([
          { texte: 'Une affirmation sans source.', references: [] },
          { texte: 'Une source inventée.', references: ['F99'] },
        ]);
      const reponse = (await synthese('/rapports/synthese', cookieRh)).body as SyntheseRapport;
      expect(reponse).toMatchObject({
        statut: 'ECHEC',
        motifEchec: 'AUCUNE_PHRASE_VERIFIABLE',
        phrases: [],
        phrasesEcartees: 2,
      });
      expect(await echecTrace()).toMatchObject({ phrasesEcartees: 2, phrases: 0 });
    });

    it('rien d’affichable : AUCUN_INDICATEUR, le rédacteur n’est pas appelé', async () => {
      const espion = jest.spyOn(indicateurs, 'tableauDeBord').mockResolvedValueOnce({
        periode: { ...PERIODE, bornes: 'INCLUSES' },
        instant: '2026-12-11',
        perimetre: { departement: null, site: null },
        population: 0,
        sections: [],
      });
      chargesRecues.length = 0;
      try {
        const reponse = (await synthese('/rapports/synthese', cookieRh)).body as SyntheseRapport;
        expect(reponse).toMatchObject({
          statut: 'ECHEC',
          motifEchec: 'AUCUN_INDICATEUR',
          sources: [],
        });
        expect(chargesRecues).toHaveLength(0);
      } finally {
        espion.mockRestore();
      }
    });
  });

  describe('CA-7 — en changer suspend la fonction', () => {
    it('des conditions acceptées pour un autre fournisseur sont à renouveler (409)', async () => {
      await runWithoutTenant('fournisseur changé depuis l’acceptation (test)', () =>
        prisma.db.tenant.update({
          where: { id: TENANT_A },
          data: { reportSummaryProvider: 'ANCIEN_FOURNISSEUR' },
        }),
      );
      const lue = await politique();
      expect(lue).toMatchObject({ active: false, conditionsARenouveler: true });

      const refus = await synthese('/rapports/equipe/synthese', cookieManager, 409);
      expect(refus.body.details?.[0]?.rule).toBe('synthese-conditions-a-renouveler');
    });

    it('les renouveler par un compte qui a un dossier le nomme par son nom', async () => {
      const lue = (await activer(cookieRh, ACTIVATION)).body as PolitiqueSynthese;
      expect(lue).toMatchObject({ active: true, activeeParNom: `${NOM_TEMOIN} RH-001` });
    });

    it('désactiver se consigne, et ferme de nouveau la génération', async () => {
      const lue = (await activer(cookieRh, { active: false })).body as PolitiqueSynthese;
      expect(lue).toMatchObject({ active: false, activeeLe: null, activeeParNom: null });

      const derniere = (await journal(AUDIT_ACTIONS.MODIFIER, AUDIT_RESOURCES.ENTREPRISE)).at(-1);
      expect(derniere?.after).toEqual({ synthesesRapports: false });
      expect(derniere?.reason).toBe('synthèses de rapports désactivées');

      await synthese('/rapports/synthese', cookieRh, 409);
    });
  });
});
