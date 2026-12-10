import { Test } from '@nestjs/testing';
import type { Arbre, CheminHierarchique, FicheOrganigramme, Paginated } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants, viderLHistorique } from '../../test/db';

/**
 * Organigramme — vue arbre (HRP-050).
 *
 * Trois choses ne s'éprouvent qu'ici : la **requête récursive** elle-même, son
 * comportement sur un **cycle réel en base** (`CA-7`), et le fait que la
 * descente s'arrête à la profondeur demandée.
 */
describe('Organigramme — vue arbre', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie: string;
  let socle: { siteId: string; departementId: string };

  const arbre = (parametres = '') =>
    request(app.getHttpServer())
      .get(url(`/organigramme/arbre${parametres}`))
      .set('Cookie', cookieSalarie);

  const creer = (matricule: string, managerId: string | null, surcharge = {}) =>
    runWithTenant(TENANT_A, () =>
      prisma.db.employee.create({
        data: {
          tenantId: TENANT_A,
          employeeNumber: matricule,
          firstName: `Prénom${matricule}`,
          lastName: `Nom${matricule}`,
          workEmail: `${matricule.toLowerCase()}@a.tn`,
          jobTitle: 'Développeuse',
          departmentId: socle.departementId,
          siteId: socle.siteId,
          status: 'ACTIVE',
          hireDate: new Date('2026-03-01T00:00:00.000Z'),
          managerId,
          ...surcharge,
        },
        select: { id: true },
      }),
    );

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
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.user.deleteMany({});
    });

    const salarie = (
      await auth.createUser({ tenantId: TENANT_A, email: 'salarie@a.tn', password: MOT_DE_PASSE })
    ).id;
    cookieSalarie = `hrp_session=${(await auth.ouvrirSession(salarie)).token}`;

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
      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'TECH', name: 'Technique' },
        select: { id: true },
      });
      socle = { siteId: site.id, departementId: departement.id };
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 et CA-2
  // -------------------------------------------------------------------------

  describe('CA-1 et CA-2 — deux niveaux, plusieurs racines', () => {
    it('rend toutes les racines côte à côte', async () => {
      await creer('A', null);
      await creer('B', null);
      await creer('C', null);

      const resultat = (await arbre().expect(200)).body as Arbre;
      expect(resultat.racines).toHaveLength(3);
    });

    it('descend deux niveaux par défaut, et pas trois', async () => {
      const a = await creer('A', null);
      const b = await creer('B', a.id);
      await creer('C', b.id);

      const resultat = (await arbre()).body as Arbre;
      const racine = resultat.racines[0];

      expect(racine?.enfants).toHaveLength(1);
      // Le troisième niveau n'est pas descendu…
      expect(racine?.enfants[0]?.enfants).toEqual([]);
      // …mais le nœud sait qu'il a de quoi déplier.
      expect(racine?.enfants[0]?.nombreEnfants).toBe(1);
    });

    it('descend plus loin quand on le demande', async () => {
      const a = await creer('A', null);
      const b = await creer('B', a.id);
      await creer('C', b.id);

      const resultat = (await arbre('?profondeur=3')).body as Arbre;
      expect(resultat.racines[0]?.enfants[0]?.enfants).toHaveLength(1);
    });

    it('charge une branche à la demande', async () => {
      const a = await creer('A', null);
      const b = await creer('B', a.id);
      await creer('C', b.id);

      // C'est ainsi que le dépliage fonctionne : on redemande à partir du
      // nœud, plutôt que de tout descendre d'un coup.
      const branche = (await arbre(`?racine=${b.id}`)).body as Arbre;
      expect(branche.racines.map((noeud) => noeud.id)).toEqual([b.id]);
      expect(branche.racines[0]?.enfants).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — les partis
  // -------------------------------------------------------------------------

  describe('CA-6 — les partis sont absents', () => {
    it('ne les rend ni comme racine ni comme enfant', async () => {
      const a = await creer('A', null);
      await creer('B', a.id, { status: 'LEFT', departureDate: new Date() });
      await creer('C', null, { status: 'LEFT', departureDate: new Date() });

      const resultat = (await arbre()).body as Arbre;
      expect(resultat.racines).toHaveLength(1);
      expect(resultat.racines[0]?.enfants).toEqual([]);
      // Et le compteur de dépliage ne les compte pas non plus : un nœud
      // annoncé dépliable qui s'ouvre sur rien se lit comme une panne.
      expect(resultat.racines[0]?.nombreEnfants).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-7 — le cycle
  // -------------------------------------------------------------------------

  describe('CA-7 — un cycle en base ne fait pas tourner le serveur en rond', () => {
    it('s’arrête, signale l’anomalie, et répond', async () => {
      const a = await creer('A', null);
      const b = await creer('B', a.id);
      // Anomalie de données : `HRP-037` la refuse à l'écriture, une reprise de
      // données peut en laisser une.
      await runWithoutTenant('anomalie (test)', () =>
        prisma.db.employee.update({ where: { id: a.id }, data: { managerId: b.id } }),
      );

      const resultat = (await arbre(`?racine=${a.id}&profondeur=10`).expect(200)).body as Arbre;

      expect(resultat.anomalies).toContain(a.id);
      // L'arbre reste un arbre : la ligne qui referme le cycle n'y entre pas.
      expect(resultat.racines[0]?.enfants[0]?.enfants).toEqual([]);
    }, 20_000);
  });

  // -------------------------------------------------------------------------
  // Isolation
  // -------------------------------------------------------------------------

  it('ne franchit pas la frontière d’entreprise', async () => {
    await creer('A', null);
    await runWithTenant(TENANT_B, () =>
      prisma.db.employee.create({
        data: {
          tenantId: TENANT_B,
          employeeNumber: 'B-001',
          firstName: 'Intruse',
          lastName: 'De B',
          workEmail: 'intruse@b.tn',
          jobTitle: 'Poste de B',
          departmentId: socle.departementId,
          siteId: socle.siteId,
          status: 'ACTIVE',
          hireDate: new Date('2026-03-01T00:00:00.000Z'),
        },
      }),
    );

    // Le SQL brut traverse l'extension d'isolation : le `tenant_id` est posé à
    // la main, et c'est précisément ce que ce test garde.
    const resultat = (await arbre()).body as Arbre;
    expect(resultat.racines.map((noeud) => noeud.nom)).toEqual(['NomA']);
  });

  // -------------------------------------------------------------------------
  // HRP-051 — le chemin hiérarchique
  // -------------------------------------------------------------------------

  describe('HRP-051 — chemin hiérarchique', () => {
    /** Une chaîne de huit niveaux, plus des frères à chaque étage. */
    const chaine = async (profondeur: number): Promise<string[]> => {
      const ids: string[] = [];
      let parent: string | null = null;
      for (let niveau = 0; niveau < profondeur; niveau += 1) {
        const noeud = await creer(`N${String(niveau)}`, parent);
        ids.push(noeud.id);
        // Un frère à chaque étage : un organigramme qui n'afficherait que la
        // ligne directe ne montrerait pas une position.
        await creer(`F${String(niveau)}`, parent);
        parent = noeud.id;
      }
      return ids;
    };

    // TST-006 et CA-ORG-02 : chercher une personne profonde, et obtenir son chemin déplié.
    it('rend la chaîne de la racine à la personne (CA-1) — TST-006, CA-ORG-02', async () => {
      const ids = await chaine(8);

      const resultat = (
        await request(app.getHttpServer())
          .get(url(`/organigramme/chemin/${ids[7] as string}`))
          .set('Cookie', cookieSalarie)
          .expect(200)
      ).body as CheminHierarchique;

      expect(resultat.chemin).toEqual(ids);
      expect(resultat.tronque).toBe(false);
    });

    it('ne charge que les branches du chemin (CA-4)', async () => {
      const ids = await chaine(8);

      const resultat = (
        await request(app.getHttpServer())
          .get(url(`/organigramme/chemin/${ids[7] as string}`))
          .set('Cookie', cookieSalarie)
      ).body as CheminHierarchique;

      const compter = (noeud: { enfants: unknown[] }): number =>
        1 + (noeud.enfants as { enfants: unknown[] }[]).reduce((n, e) => n + compter(e), 0);
      const charges = resultat.arbre.racines.reduce((n, racine) => n + compter(racine), 0);

      // Huit niveaux, un frère par niveau : seize nœuds, et non les seize de
      // l'arbre complet par hasard — la hiérarchie en compte seize en tout
      // ici, donc on vérifie surtout qu'aucune branche étrangère n'est
      // descendue.
      expect(charges).toBeLessThanOrEqual(16);
      expect(resultat.arbre.racines).toHaveLength(1);
      expect(resultat.arbre.racines[0]?.id).toBe(ids[0]);
    });

    it('déplie effectivement jusqu’à la personne cherchée', async () => {
      const ids = await chaine(4);

      const resultat = (
        await request(app.getHttpServer())
          .get(url(`/organigramme/chemin/${ids[3] as string}`))
          .set('Cookie', cookieSalarie)
      ).body as CheminHierarchique;

      let courant = resultat.arbre.racines[0];
      for (const attendu of ids.slice(1)) {
        courant = courant?.enfants.find((enfant) => enfant.id === attendu);
        expect(courant?.id).toBe(attendu);
      }
    });

    it('répond 404 pour un employé inconnu', async () => {
      await request(app.getHttpServer())
        .get(url('/organigramme/chemin/01930000-0000-7000-8000-00000000d00d'))
        .set('Cookie', cookieSalarie)
        .expect(404);
    });

    it('s’arrête proprement sur un cycle', async () => {
      const a = await creer('A', null);
      const b = await creer('B', a.id);
      await runWithoutTenant('anomalie (test)', () =>
        prisma.db.employee.update({ where: { id: a.id }, data: { managerId: b.id } }),
      );

      const resultat = (
        await request(app.getHttpServer())
          .get(url(`/organigramme/chemin/${b.id}`))
          .set('Cookie', cookieSalarie)
          .expect(200)
      ).body as CheminHierarchique;

      expect(resultat.tronque).toBe(true);
    }, 20_000);
  });

  // -------------------------------------------------------------------------
  // HRP-051, CA-3 — la branche d'un département
  // -------------------------------------------------------------------------

  describe('CA-3 — une branche de département a pour sommet son responsable', () => {
    it('prend le responsable désigné comme racine', async () => {
      const chef = await creer('CHEF', null);
      await creer('MEMBRE', chef.id);
      await runWithTenant(TENANT_A, () =>
        prisma.db.department.update({
          where: { id: socle.departementId },
          data: { managerEmployeeId: chef.id },
        }),
      );

      const resultat = (await arbre(`?departementId=${socle.departementId}`).expect(200))
        .body as Arbre;

      expect(resultat.racines.map((noeud) => noeud.id)).toEqual([chef.id]);
    });

    it('à défaut, prend les membres dont le manager est ailleurs', async () => {
      const autre = await runWithTenant(TENANT_A, () =>
        prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'RH', name: 'Ressources humaines' },
          select: { id: true },
        }),
      );
      const dehors = await creer('DEHORS', null);
      const dedans = await creer('DEDANS', dehors.id, { departmentId: autre.id });
      await creer('SOUS', dedans.id, { departmentId: autre.id });

      const resultat = (await arbre(`?departementId=${autre.id}`).expect(200)).body as Arbre;

      // Prendre « tous ceux sans manager » aurait donné un arbre vide.
      expect(resultat.racines.map((noeud) => noeud.id)).toEqual([dedans.id]);
      expect(resultat.racines[0]?.enfants).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // HRP-052 — le filtre de statut, transposé depuis la vue tableau
  // -------------------------------------------------------------------------

  describe('HRP-054, CA-4 — les deux vues montrent les mêmes personnes', () => {
    const aplatir = (arbre: Arbre): string[] => {
      const ids: string[] = [];
      const descendre = (noeuds: Arbre['racines']): void => {
        for (const noeud of noeuds) {
          ids.push(noeud.id);
          descendre(noeud.enfants);
        }
      };
      descendre(arbre.racines);
      return ids.sort();
    };

    const tableau = (parametres = '') =>
      request(app.getHttpServer())
        .get(url(`/organigramme/tableau${parametres}`))
        .set('Cookie', cookieSalarie);

    it('à filtres égaux, le même ensemble de dossiers', async () => {
      const a = await creer('A', null);
      const b = await creer('B', a.id);
      await creer('C', b.id);
      await creer('D', a.id);
      await creer('E', null);
      // Un parti : exclu des deux côtés, et c'est précisément ce qui ferait
      // diverger deux définitions de « qui figure dans l'organisation ».
      await creer('PARTI', a.id, { status: 'LEFT', departureDate: new Date() });

      const vueArbre = (await arbre('?profondeur=50').expect(200)).body as Arbre;
      const vueTableau = (await tableau('?pageSize=100').expect(200))
        .body as Paginated<FicheOrganigramme>;

      expect(aplatir(vueArbre)).toEqual(vueTableau.items.map((ligne) => ligne.id).sort());
    });

    it('sous le même filtre de statut aussi', async () => {
      const a = await creer('A', null);
      await creer('B', a.id, { status: 'NOTICE' });
      await creer('C', a.id);

      const vueArbre = (await arbre('?profondeur=50&statut=NOTICE').expect(200)).body as Arbre;
      const vueTableau = (await tableau('?pageSize=100&statut=NOTICE').expect(200))
        .body as Paginated<FicheOrganigramme>;

      expect(aplatir(vueArbre)).toEqual(vueTableau.items.map((ligne) => ligne.id).sort());
      expect(aplatir(vueArbre)).toHaveLength(1);
    });

    it('et les mêmes informations sur chaque personne', async () => {
      const a = await creer('A', null);

      const noeud = ((await arbre('?profondeur=50').expect(200)).body as Arbre).racines[0];
      const ligne = (
        (await tableau('?pageSize=100').expect(200)).body as Paginated<FicheOrganigramme>
      ).items.find((item) => item.id === a.id);

      expect(noeud?.prenom).toBe(ligne?.prenom);
      expect(noeud?.nom).toBe(ligne?.nom);
      expect(noeud?.poste).toBe(ligne?.poste);
      expect(noeud?.departementId).toBe(ligne?.departementId);
      expect(noeud?.siteId).toBe(ligne?.siteId);
      expect(noeud?.statut).toBe(ligne?.statut);
      expect(noeud?.managerId).toBe(ligne?.managerId);
    });
  });

  describe('HRP-052, CA-1 — le statut s’applique comme dans le tableau', () => {
    it('ne rend que la population demandée', async () => {
      const a = await creer('A', null);
      await creer('B', a.id, { status: 'NOTICE' });
      await creer('C', a.id);

      const resultat = (await arbre('?statut=NOTICE').expect(200)).body as Arbre;
      const tous = resultat.racines.flatMap((noeud) => [noeud, ...noeud.enfants]);

      expect(tous).toHaveLength(1);
      expect(tous[0]?.statut).toBe('NOTICE');
    });

    it('re-enracine la population filtrée au lieu de vider l’écran', async () => {
      // Le seul « en préavis » a un manager actif : s'en tenir à « sans
      // manager » ne rendrait rien du tout, ce qui se lirait comme une
      // absence de résultat plutôt que comme un filtre.
      const a = await creer('A', null);
      await creer('B', a.id, { status: 'NOTICE' });

      const resultat = (await arbre('?statut=NOTICE').expect(200)).body as Arbre;

      expect(resultat.racines).toHaveLength(1);
      expect(resultat.racines[0]?.statut).toBe('NOTICE');
    });

    it('retrouve les partis, que le défaut masque', async () => {
      await creer('A', null);
      const parti = await creer('B', null, { status: 'LEFT', departureDate: new Date() });

      expect(((await arbre().expect(200)).body as Arbre).racines).toHaveLength(1);

      const resultat = (await arbre('?statut=LEFT').expect(200)).body as Arbre;
      expect(resultat.racines.map((noeud) => noeud.id)).toEqual([parti.id]);
    });

    it('compte les collaborateurs dans la population filtrée', async () => {
      const a = await creer('A', null);
      await creer('B', a.id, { status: 'NOTICE' });
      await creer('C', a.id);
      await creer('D', a.id);

      // Sans filtre, A annonce trois collaborateurs ; sous filtre « actif »,
      // deux — sinon le nœud s'ouvrirait sur moins que ce qu'il promet.
      expect(((await arbre().expect(200)).body as Arbre).racines[0]?.nombreEnfants).toBe(3);
      expect(
        ((await arbre('?statut=ACTIVE').expect(200)).body as Arbre).racines[0]?.nombreEnfants,
      ).toBe(2);
    });

    it('se combine au découpage par département', async () => {
      const autre = await runWithTenant(TENANT_A, () =>
        prisma.db.department.create({
          data: { tenantId: TENANT_A, code: 'FIN', name: 'Finance' },
          select: { id: true },
        }),
      );
      const chef = await creer('CHEF', null, { departmentId: autre.id });
      const preavis = await creer('PREAVIS', chef.id, {
        departmentId: autre.id,
        status: 'NOTICE',
      });

      const resultat = (await arbre(`?departementId=${autre.id}&statut=NOTICE`).expect(200))
        .body as Arbre;

      // Le responsable du département n'est pas « en préavis » : il n'est
      // pas un sommet de cette population.
      expect(resultat.racines.map((noeud) => noeud.id)).toEqual([preavis.id]);
    });

    it('refuse un statut hors de la liste close', async () => {
      await arbre('?statut=INCONNU').expect(422);
    });
  });
});
