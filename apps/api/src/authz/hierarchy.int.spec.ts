import { SCOPES } from '@hrp/shared';
import { runWithTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { HierarchyService, type SourceHierarchie } from './hierarchy.service';

/**
 * Résolution hiérarchique du périmètre (HRP-017).
 *
 * Éprouvée **sur PostgreSQL**, parce que c'est PostgreSQL qui exécute la
 * requête récursive : une version simulée en mémoire ne dirait rien de la
 * récursion, du filtre de tenant posé à la main, ni du comportement sur une
 * boucle de managers.
 *
 * La table employé n'arrive qu'avec `HRP-032` : la suite monte ici une table
 * témoin de même forme, sur la base de tests. C'est précisément ce que la
 * description de source (`SourceHierarchie`) rend possible — et le jour où
 * `employee` existera, seule la constante changera.
 */
describe('Périmètre hiérarchique — intégration', () => {
  const prisma = new PrismaService();

  const SOURCE: SourceHierarchie = {
    table: 'employe_temoin',
    idColumn: 'id',
    userColumn: 'user_id',
    managerColumn: 'manager_id',
    departementColumn: 'department_id',
    siteColumn: 'site_id',
    tenantColumn: 'tenant_id',
  };

  const hierarchie = new HierarchyService(prisma, SOURCE);

  const id = (n: string) => `01930000-0000-7000-8000-0000000e${n}`;
  const DEPARTEMENT = '01930000-0000-7000-8000-00000000d001';
  const SITE = '01930000-0000-7000-8000-00000000f001';

  // Une hiérarchie à trois niveaux : la directrice, deux managers, trois
  // employés. De quoi distinguer l'équipe directe du sous-arbre.
  const DIRECTRICE = id('0001');
  const MANAGER = id('0002');
  const AUTRE_MANAGER = id('0003');
  const EMPLOYE_1 = id('0004');
  const EMPLOYE_2 = id('0005');
  const PETIT_FILS = id('0006');
  const CHEZ_B = id('00b1');

  const COMPTE_MANAGER = '01930000-0000-7000-8000-0000000c0002';

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);

    await prisma.db.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "employe_temoin" (
        "id" uuid PRIMARY KEY,
        "tenant_id" uuid NOT NULL,
        "user_id" uuid,
        "manager_id" uuid,
        "department_id" uuid,
        "site_id" uuid
      )`);
    await prisma.db.$executeRawUnsafe('DELETE FROM "employe_temoin"');

    const inserer = (
      employeId: string,
      tenantId: string,
      managerId: string | null,
      userId: string | null = null,
      departement: string | null = null,
      site: string | null = null,
    ) =>
      prisma.db.$executeRawUnsafe(
        `INSERT INTO "employe_temoin" ("id","tenant_id","manager_id","user_id","department_id","site_id")
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::uuid)`,
        employeId,
        tenantId,
        managerId,
        userId,
        departement,
        site,
      );

    await inserer(DIRECTRICE, TENANT_A, null);
    await inserer(MANAGER, TENANT_A, DIRECTRICE, COMPTE_MANAGER, DEPARTEMENT, SITE);
    await inserer(AUTRE_MANAGER, TENANT_A, DIRECTRICE);
    await inserer(EMPLOYE_1, TENANT_A, MANAGER, null, DEPARTEMENT, SITE);
    await inserer(EMPLOYE_2, TENANT_A, MANAGER, null, DEPARTEMENT, null);
    await inserer(PETIT_FILS, TENANT_A, EMPLOYE_1);
    // Même forme de hiérarchie dans l'autre entreprise : elle ne doit jamais
    // apparaître dans un résultat de A.
    await inserer(CHEZ_B, TENANT_B, null, null, DEPARTEMENT, SITE);
  });

  afterAll(async () => {
    await prisma.db.$executeRawUnsafe('DROP TABLE IF EXISTS "employe_temoin"');
    await resetDatabase(prisma);
    await prisma.onModuleDestroy();
  });

  const dansA = <T>(action: () => Promise<T>) => runWithTenant(TENANT_A, action);

  it('relie un compte à son dossier employé', async () => {
    await expect(dansA(() => hierarchie.employeDe(COMPTE_MANAGER))).resolves.toBe(MANAGER);
  });

  it('ne trouve aucun dossier à un compte qui n’en a pas', async () => {
    await expect(dansA(() => hierarchie.employeDe(TENANT_A))).resolves.toBeNull();
  });

  it('rend l’équipe directe, et elle seule', async () => {
    const equipe = await dansA(() => hierarchie.equipeDirecte(MANAGER));
    expect([...equipe].sort()).toEqual([EMPLOYE_1, EMPLOYE_2].sort());
  });

  it('rend le sous-arbre complet, manager non compris', async () => {
    const sousArbre = await dansA(() => hierarchie.sousArbre(MANAGER));
    expect([...sousArbre].sort()).toEqual([EMPLOYE_1, EMPLOYE_2, PETIT_FILS].sort());
    expect(sousArbre).not.toContain(MANAGER);
  });

  it('ne fait pas remonter la branche voisine', async () => {
    const sousArbre = await dansA(() => hierarchie.sousArbre(MANAGER));
    expect(sousArbre).not.toContain(AUTRE_MANAGER);
    expect(sousArbre).not.toContain(DIRECTRICE);
  });

  /**
   * `HRP-046` refuse les boucles de managers à l'écriture. La garde ne doit
   * pas pour autant faire tourner le serveur en rond si une boucle se glissait
   * en base par un autre chemin.
   */
  it('termine malgré une boucle de managers', async () => {
    await prisma.db.$executeRawUnsafe(
      'UPDATE "employe_temoin" SET "manager_id" = $1::uuid WHERE "id" = $2::uuid',
      PETIT_FILS,
      MANAGER,
    );

    const sousArbre = await dansA(() => hierarchie.sousArbre(MANAGER));
    expect([...sousArbre].sort()).toEqual([EMPLOYE_1, EMPLOYE_2, MANAGER, PETIT_FILS].sort());

    await prisma.db.$executeRawUnsafe(
      'UPDATE "employe_temoin" SET "manager_id" = $1::uuid WHERE "id" = $2::uuid',
      DIRECTRICE,
      MANAGER,
    );
  });

  /**
   * Le point le plus important du fichier : ces requêtes sont écrites en SQL
   * brut, qui **traverse l'extension d'isolation sans être filtré**. Le
   * `tenant_id` y est posé à la main ; si quelqu'un l'oublie un jour, c'est
   * ici que ça se voit.
   */
  it('ne franchit jamais la frontière d’entreprise', async () => {
    const parDepartement = await dansA(() => hierarchie.parDepartements([DEPARTEMENT]));
    expect(parDepartement).not.toContain(CHEZ_B);
    expect([...parDepartement].sort()).toEqual([MANAGER, EMPLOYE_1, EMPLOYE_2].sort());

    const depuisB = await runWithTenant(TENANT_B, () => hierarchie.parDepartements([DEPARTEMENT]));
    expect(depuisB).toEqual([CHEZ_B]);
  });

  it('filtre par site', async () => {
    const parSite = await dansA(() => hierarchie.parSites([SITE]));
    expect([...parSite].sort()).toEqual([MANAGER, EMPLOYE_1].sort());
  });

  describe('périmètre d’une portée', () => {
    const perimetre = (portee: (typeof SCOPES)[keyof typeof SCOPES], refs: string[] = []) =>
      dansA(() => hierarchie.perimetre(portee, COMPTE_MANAGER, refs));

    it('réduit la portée propre au seul dossier de l’intéressé', async () => {
      await expect(perimetre(SCOPES.PROPRE)).resolves.toEqual([MANAGER]);
    });

    it('ouvre l’équipe directe', async () => {
      expect([...(await perimetre(SCOPES.EQUIPE_DIRECTE))].sort()).toEqual(
        [EMPLOYE_1, EMPLOYE_2].sort(),
      );
    });

    it('ouvre le sous-arbre', async () => {
      expect([...(await perimetre(SCOPES.SOUS_ARBRE))].sort()).toEqual(
        [EMPLOYE_1, EMPLOYE_2, PETIT_FILS].sort(),
      );
    });

    it('ouvre un département désigné', async () => {
      expect([...(await perimetre(SCOPES.DEPARTEMENT, [DEPARTEMENT]))].sort()).toEqual(
        [MANAGER, EMPLOYE_1, EMPLOYE_2].sort(),
      );
    });

    /**
     * Un compte sans dossier employé — un administrateur purement technique —
     * n'obtient aucune ligne. Refuser, pas accorder.
     */
    it('ne donne rien à un compte sans dossier employé', async () => {
      const vide = await dansA(() => hierarchie.perimetre(SCOPES.EQUIPE_DIRECTE, TENANT_A, []));
      expect(vide).toEqual([]);
    });

    it('ne passe pas par la hiérarchie en portée entreprise', async () => {
      await expect(perimetre(SCOPES.ENTREPRISE)).resolves.toEqual([]);
    });
  });
});
