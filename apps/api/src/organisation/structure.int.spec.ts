import { ERROR_CODES, REFUS_STRUCTURE } from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';
import { StructureService, type SourcesCitantes } from './structure.service';

/**
 * Sites, départements et grades (HRP-033).
 *
 * Éprouvé **sur PostgreSQL** : ce qui se joue ici — l'unicité par entreprise,
 * le refus de supprimer une ligne citée, l'invisibilité d'un département d'une
 * autre entreprise — est tenu par la base et par l'extension d'isolation, pas
 * par le service. Une version simulée en mémoire ne dirait rien d'aucun des
 * trois.
 *
 * La table employé n'arrive qu'avec `HRP-036` : la suite monte ici une table
 * témoin de même forme, exactement comme `hierarchy.int.spec.ts`. C'est ce que
 * la description des citations (`SourcesCitantes`) rend possible — le jour où
 * `employee` existera, seule la constante changera.
 */
describe('Structure organisationnelle — intégration', () => {
  const prisma = new PrismaService();
  const audit = new AuditService(prisma);

  const TEMOIN = 'employe_structure_temoin';
  const CITATIONS: SourcesCitantes = {
    site: [{ table: TEMOIN, column: 'site_id' }],
    departement: [{ table: TEMOIN, column: 'department_id' }],
    grade: [{ table: TEMOIN, column: 'grade_id' }],
  };

  const structure = new StructureService(prisma, audit, CITATIONS);

  /** Exécute dans la portée d'une entreprise, sans acteur. */
  const chezA = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_A, action);
  const chezB = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_B, action);

  const SITE_TUNIS = {
    code: 'tunis',
    nom: 'Siège de Tunis',
    pays: 'TN',
    ville: 'Tunis',
    fuseau: 'Africa/Tunis',
  };

  const viderLeTemoin = `DELETE FROM "${TEMOIN}"`;

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);

    await prisma.db.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "${TEMOIN}" (
        "id" uuid PRIMARY KEY,
        "tenant_id" uuid NOT NULL,
        "department_id" uuid,
        "site_id" uuid,
        "grade_id" uuid
      )`);
  });

  beforeEach(async () => {
    await runWithoutTenant('réinitialisation de la structure', async () => {
      await prisma.db.$executeRawUnsafe(viderLeTemoin);
      // La hiérarchie est d'abord mise à plat : le lien parent est `Restrict`.
      await prisma.db.department.updateMany({ where: {}, data: { parentId: null } });
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.grade.deleteMany({});
      await prisma.db.holidayCalendar.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
  });

  afterAll(async () => {
    await prisma.db.$executeRawUnsafe(`DROP TABLE IF EXISTS "${TEMOIN}"`);
    await prisma.onModuleDestroy();
  });

  /** Rattache un employé témoin à une ligne de structure. */
  const rattacher = (tenantId: string, colonne: string, cible: string): Promise<number> =>
    prisma.db.$executeRawUnsafe(
      `INSERT INTO "${TEMOIN}" ("id","tenant_id","${colonne}")
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid)`,
      tenantId,
      cible,
    );

  /** Chaîne Direction ← Technique ← Plateforme, dans l'entreprise courante. */
  const troisNiveaux = async () => {
    const direction = await structure.creerDepartement({ code: 'DIR', nom: 'Direction' });
    const technique = await structure.creerDepartement({
      code: 'TECH',
      nom: 'Technique',
      parentId: direction.id,
    });
    const plateforme = await structure.creerDepartement({
      code: 'PLAT',
      nom: 'Plateforme',
      parentId: technique.id,
    });
    return { direction, technique, plateforme };
  };

  // -------------------------------------------------------------------------
  // CA-3 — le même nom dans deux entreprises
  // -------------------------------------------------------------------------

  describe('cloisonnement par entreprise — CA-3', () => {
    it('accepte le même code de département dans deux entreprises', async () => {
      const chezLune = await chezA(() =>
        structure.creerDepartement({ code: 'PRODUIT', nom: 'Produit' }),
      );
      const chezLautre = await chezB(() =>
        structure.creerDepartement({ code: 'PRODUIT', nom: 'Produit' }),
      );

      expect(chezLune.id).not.toBe(chezLautre.id);
      expect(chezLune.code).toBe('PRODUIT');
      expect(chezLautre.code).toBe('PRODUIT');
    });

    it('refuse le même code deux fois dans la même entreprise', async () => {
      await chezA(() => structure.creerDepartement({ code: 'PRODUIT', nom: 'Produit' }));

      await expect(
        chezA(() => structure.creerDepartement({ code: 'PRODUIT', nom: 'Produit bis' })),
      ).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [{ rule: REFUS_STRUCTURE.CODE_EN_DOUBLE }],
      });
    });

    it("rend introuvable un département d'une autre entreprise pris pour parent", async () => {
      const ailleurs = await chezB(() =>
        structure.creerDepartement({ code: 'PRODUIT', nom: 'Produit' }),
      );

      // 404 et non 403 : répondre « interdit » reviendrait à confirmer que la
      // ligne existe, et donc à renseigner sur l'entreprise voisine.
      await expect(
        chezA(() =>
          structure.creerDepartement({ code: 'FILIALE', nom: 'Filiale', parentId: ailleurs.id }),
        ),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });

    it('ne compte que les citations de son entreprise', async () => {
      const departement = await chezA(() => structure.creerDepartement({ code: 'RH', nom: 'RH' }));
      await rattacher(TENANT_B, 'department_id', departement.id);

      // L'employé témoin cite bien la ligne, mais depuis une autre entreprise :
      // le compte doit l'ignorer, sinon une entreprise pourrait bloquer la
      // suppression chez sa voisine.
      await expect(
        chezA(() => structure.compterEmployesDuDepartement(departement.id)),
      ).resolves.toBe(0);
      await expect(
        chezA(() => structure.supprimerDepartement(departement.id)),
      ).resolves.toBeUndefined();
    });
  });

  // -------------------------------------------------------------------------
  // CA-1 — pas de boucle
  // -------------------------------------------------------------------------

  describe('hiérarchie des départements — CA-1', () => {
    it('refuse de rattacher un parent sous son enfant direct', async () => {
      const { direction, technique } = await chezA(troisNiveaux);

      await expect(
        chezA(() => structure.modifierDepartement(direction.id, { parentId: technique.id })),
      ).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [{ field: 'parentId', rule: REFUS_STRUCTURE.BOUCLE_DEPARTEMENT }],
      });
    });

    it('refuse une boucle par une chaîne de trois niveaux', async () => {
      const { direction, plateforme } = await chezA(troisNiveaux);

      await expect(
        chezA(() => structure.modifierDepartement(direction.id, { parentId: plateforme.id })),
      ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });

      // Le refus n'a rien écrit : la Direction est toujours une racine.
      await expect(
        chezA(async () =>
          (await structure.listerDepartements()).find((d) => d.id === direction.id),
        ),
      ).resolves.toMatchObject({ parentId: null });
    });

    it("refuse qu'un département soit son propre parent", async () => {
      const { technique } = await chezA(troisNiveaux);

      await expect(
        chezA(() => structure.modifierDepartement(technique.id, { parentId: technique.id })),
      ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });
    });

    it('accepte une réorganisation qui ne referme rien', async () => {
      const { direction, plateforme } = await chezA(troisNiveaux);

      await expect(
        chezA(() => structure.modifierDepartement(plateforme.id, { parentId: direction.id })),
      ).resolves.toMatchObject({ parentId: direction.id });
    });

    it('accepte le détachement vers une racine', async () => {
      const { technique } = await chezA(troisNiveaux);

      await expect(
        chezA(() => structure.modifierDepartement(technique.id, { parentId: null })),
      ).resolves.toMatchObject({ parentId: null });
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — on archive, on ne supprime pas
  // -------------------------------------------------------------------------

  describe('suppression et archivage — CA-2', () => {
    it('refuse de supprimer un département portant des employés', async () => {
      const departement = await chezA(() => structure.creerDepartement({ code: 'RH', nom: 'RH' }));
      await rattacher(TENANT_A, 'department_id', departement.id);
      await rattacher(TENANT_A, 'department_id', departement.id);

      await expect(
        chezA(() => structure.supprimerDepartement(departement.id)),
      ).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [{ rule: REFUS_STRUCTURE.ENTITE_REFERENCEE, params: { citations: 2 } }],
      });
    });

    it('laisse archiver ce qu’il refuse de supprimer', async () => {
      const departement = await chezA(() => structure.creerDepartement({ code: 'RH', nom: 'RH' }));
      await rattacher(TENANT_A, 'department_id', departement.id);

      await expect(
        chezA(() => structure.changerStatutDepartement(departement.id, 'ARCHIVED')),
      ).resolves.toMatchObject({ statut: 'ARCHIVED' });

      // Masqué par défaut, retrouvé sur demande (`HRP-034`, CA-2).
      await expect(chezA(() => structure.listerDepartements())).resolves.toEqual([]);
      await expect(chezA(() => structure.listerDepartements(true))).resolves.toHaveLength(1);

      // Et l'employé n'a pas bougé : archiver ne touche aucun dossier.
      await expect(
        chezA(() => structure.compterEmployesDuDepartement(departement.id)),
      ).resolves.toBe(1);
    });

    it('refuse de supprimer un département qui en porte d’autres', async () => {
      const { direction } = await chezA(troisNiveaux);

      await expect(chezA(() => structure.supprimerDepartement(direction.id))).rejects.toMatchObject(
        {
          code: ERROR_CODES.CONFLICT,
          details: [{ rule: REFUS_STRUCTURE.ENTITE_REFERENCEE, params: { enfants: 1 } }],
        },
      );
    });

    it('supprime un département que personne ne cite', async () => {
      const departement = await chezA(() =>
        structure.creerDepartement({ code: 'TEMP', nom: 'Provisoire' }),
      );

      await expect(
        chezA(() => structure.supprimerDepartement(departement.id)),
      ).resolves.toBeUndefined();
      await expect(chezA(() => structure.listerDepartements(true))).resolves.toEqual([]);
    });

    it('refuse de supprimer un site et un grade cités par un employé', async () => {
      const site = await chezA(() => structure.creerSite(SITE_TUNIS));
      const grade = await chezA(() =>
        structure.creerGrade({ code: 'G3', nom: 'Confirmé', niveau: 3 }),
      );
      await rattacher(TENANT_A, 'site_id', site.id);
      await rattacher(TENANT_A, 'grade_id', grade.id);

      await expect(chezA(() => structure.supprimerSite(site.id))).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [{ rule: REFUS_STRUCTURE.ENTITE_REFERENCEE }],
      });
      await expect(chezA(() => structure.supprimerGrade(grade.id))).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
      });
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — le fuseau du site
  // -------------------------------------------------------------------------

  describe('sites — CA-4', () => {
    it('conserve le fuseau du site, distinct de celui de l’entreprise', async () => {
      const site = await chezA(() =>
        structure.creerSite({
          ...SITE_TUNIS,
          code: 'PARIS',
          ville: 'Paris',
          pays: 'FR',
          fuseau: 'Europe/Paris',
        }),
      );

      expect(site).toMatchObject({ code: 'PARIS', fuseau: 'Europe/Paris', statut: 'ACTIVE' });

      // Relu en base : c'est lui qui fera référence pour les employés du site.
      await expect(chezA(() => structure.listerSites())).resolves.toEqual([
        expect.objectContaining({ fuseau: 'Europe/Paris' }),
      ]);
    });

    it('rattache le site au calendrier de jours fériés désigné par son code (HRP-056)', async () => {
      await runWithTenant(TENANT_A, () =>
        prisma.db.holidayCalendar.create({
          data: { tenantId: TENANT_A, code: 'TN', name: 'Tunisie', country: 'TN' },
        }),
      );

      const site = await chezA(() =>
        structure.creerSite({ ...SITE_TUNIS, calendrierJoursFeries: 'TN' }),
      );
      expect(site.calendrierJoursFeries).toBe('TN');
    });

    it('refuse un code de calendrier inconnu plutôt que de l’ignorer', async () => {
      // Accepter en silence laisserait un site sans jours fériés sans que
      // personne le sache, et c'est au décompte, six mois plus tard, que cela
      // se verrait.
      await expect(
        chezA(() => structure.creerSite({ ...SITE_TUNIS, calendrierJoursFeries: 'INCONNU' })),
      ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED });
    });
  });

  // -------------------------------------------------------------------------
  // Grades
  // -------------------------------------------------------------------------

  describe('grades', () => {
    it('refuse deux grades au même rang dans la même entreprise', async () => {
      await chezA(() => structure.creerGrade({ code: 'G1', nom: 'Junior', niveau: 1 }));

      await expect(
        chezA(() => structure.creerGrade({ code: 'G2', nom: 'Débutant', niveau: 1 })),
      ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });
    });

    it('conserve la fourchette salariale au centième, sans flottant', async () => {
      const grade = await chezA(() =>
        structure.creerGrade({
          code: 'G4',
          nom: 'Senior',
          niveau: 4,
          salaireMin: '2500.10',
          salaireMax: '4200.20',
        }),
      );

      expect(grade).toMatchObject({ salaireMin: '2500.10', salaireMax: '4200.20' });
    });

    it('range les grades par rang croissant', async () => {
      await chezA(() => structure.creerGrade({ code: 'G5', nom: 'Lead', niveau: 5 }));
      await chezA(() => structure.creerGrade({ code: 'G1', nom: 'Junior', niveau: 1 }));

      await expect(
        chezA(async () => (await structure.listerGrades()).map((grade) => grade.niveau)),
      ).resolves.toEqual([1, 5]);
    });
  });

  // -------------------------------------------------------------------------
  // Audit
  // -------------------------------------------------------------------------

  describe('journal d’audit', () => {
    const entrees = (tenantId: string) =>
      runWithTenant(tenantId, () => audit.rechercher({}, { page: 1, pageSize: 50 }));

    it('consigne la création, la modification et l’archivage', async () => {
      const departement = await chezA(() => structure.creerDepartement({ code: 'RH', nom: 'RH' }));
      await chezA(() =>
        structure.modifierDepartement(departement.id, { nom: 'Ressources humaines' }),
      );
      await chezA(() => structure.changerStatutDepartement(departement.id, 'ARCHIVED'));

      const journal = await entrees(TENANT_A);
      const siennes = journal.items.filter(
        (entree) => entree.resourceType === AUDIT_RESOURCES.DEPARTEMENT,
      );

      expect(siennes.map((entree) => entree.action).sort()).toEqual([
        AUDIT_ACTIONS.ARCHIVER,
        AUDIT_ACTIONS.CREER,
        AUDIT_ACTIONS.MODIFIER,
      ]);

      const modification = siennes.find((entree) => entree.action === AUDIT_ACTIONS.MODIFIER)!;
      expect(modification.before).toMatchObject({ nom: 'RH' });
      expect(modification.after).toMatchObject({ nom: 'Ressources humaines' });
      expect(modification.resourceId).toBe(departement.id);
    });

    it('marque la fourchette salariale comme sensible', async () => {
      await chezA(() =>
        structure.creerGrade({ code: 'G4', nom: 'Senior', niveau: 4, salaireMin: '2500.00' }),
      );

      const journal = await entrees(TENANT_A);
      const entree = journal.items.find((item) => item.resourceType === AUDIT_RESOURCES.GRADE)!;

      expect(entree.sensitiveFields).toEqual(expect.arrayContaining(['salaireMin', 'salaireMax']));
      // Relu sans droits : le montant est masqué, la clé reste visible.
      expect(entree.after).toMatchObject({ salaireMin: '•••', nom: 'Senior' });
    });

    it("n'écrit rien dans le journal de l'entreprise voisine", async () => {
      await chezA(() => structure.creerSite(SITE_TUNIS));

      const journal = await entrees(TENANT_B);
      expect(journal.items).toEqual([]);
    });
  });
});
