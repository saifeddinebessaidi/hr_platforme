import {
  MissingTenantScopeError,
  runWithTenant,
  runWithoutTenant,
} from '../common/tenant/tenant-context';
import { PrismaService } from './prisma.service';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';

/**
 * Isolation tenant éprouvée **sur la base** (HRP-011).
 *
 * Les tests de `tenant-scope.spec.ts` vérifient la réécriture des arguments ;
 * ceux-ci vérifient ce que PostgreSQL renvoie réellement. C'est cette suite
 * qui s'étend à chaque nouvelle entité cloisonnée (`HRP-032`).
 */
describe('Isolation tenant — intégration', () => {
  const prisma = new PrismaService();

  let userA: string;
  let userB: string;

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);

    const creer = (tenantId: string, email: string) =>
      runWithoutTenant('amorçage des tests', () =>
        prisma.db.user.create({
          data: { tenantId, email, passwordHash: 'x', status: 'ACTIVE' },
          select: { id: true },
        }),
      );

    userA = (await creer(TENANT_A, 'commun@exemple.tn')).id;
    userB = (await creer(TENANT_B, 'commun@exemple.tn')).id;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy();
  });

  // HRP-011, CA-1 — et CA-SEC-01 / TST-026 de la documentation produit :
  // une entreprise qui appelle la ressource d’une autre, sans fuite.
  describe('accès inter-tenant', () => {
    it('rend introuvable la ressource d’une autre entreprise', async () => {
      const trouve = await runWithTenant(TENANT_A, () =>
        prisma.db.user.findUnique({ where: { id: userB } }),
      );
      expect(trouve).toBeNull();
    });

    it('trouve sa propre ressource', async () => {
      const trouve = await runWithTenant(TENANT_A, () =>
        prisma.db.user.findUnique({ where: { id: userA } }),
      );
      expect(trouve?.id).toBe(userA);
    });

    it('ne renvoie que ses propres lignes sur une lecture de collection', async () => {
      const lignes = await runWithTenant(TENANT_A, () => prisma.db.user.findMany({}));
      expect(lignes.map((l) => l.id)).toEqual([userA]);
    });

    it('ne compte que ses propres lignes', async () => {
      await expect(runWithTenant(TENANT_B, () => prisma.db.user.count())).resolves.toBe(1);
    });

    it('ne peut pas modifier la ressource d’une autre entreprise', async () => {
      const { count } = await runWithTenant(TENANT_A, () =>
        prisma.db.user.updateMany({ where: { id: userB }, data: { status: 'DISABLED' } }),
      );
      expect(count).toBe(0);

      const intact = await runWithoutTenant('contrôle', () =>
        prisma.db.user.findUnique({ where: { id: userB }, select: { status: true } }),
      );
      expect(intact?.status).toBe('ACTIVE');
    });

    it('ne peut pas supprimer la ressource d’une autre entreprise', async () => {
      const { count } = await runWithTenant(TENANT_A, () =>
        prisma.db.user.deleteMany({ where: { id: userB } }),
      );
      expect(count).toBe(0);
    });
  });

  // CA-3 : la création reçoit le tenant du contexte.
  describe('création', () => {
    it('renseigne le tenant courant sans qu’on le fournisse', async () => {
      const cree = await runWithTenant(TENANT_B, () =>
        prisma.db.user.create({
          data: { email: 'injecte@exemple.tn', passwordHash: 'x', status: 'ACTIVE' },
          select: { id: true, tenantId: true },
        }),
      );
      expect(cree.tenantId).toBe(TENANT_B);

      await runWithoutTenant('nettoyage', () => prisma.db.user.delete({ where: { id: cree.id } }));
    });

    it('ignore un tenant fourni par l’appelant', async () => {
      const cree = await runWithTenant(TENANT_B, () =>
        prisma.db.user.create({
          data: { tenantId: TENANT_A, email: 'force@exemple.tn', passwordHash: 'x' },
          select: { id: true, tenantId: true },
        }),
      );
      expect(cree.tenantId).toBe(TENANT_B);

      await runWithoutTenant('nettoyage', () => prisma.db.user.delete({ where: { id: cree.id } }));
    });
  });

  // CA-4 : hors portée, l'opération échoue plutôt que de tout voir.
  describe('hors portée', () => {
    it('refuse une lecture lancée sans portée déclarée', async () => {
      await expect(prisma.db.user.findMany({})).rejects.toThrow(MissingTenantScopeError);
    });

    it('autorise une exemption déclarée et motivée', async () => {
      const tous = await runWithoutTenant('contrôle transverse', () => prisma.db.user.findMany({}));
      expect(tous.length).toBeGreaterThanOrEqual(2);
    });
  });

  // HRP-010, CA-3 : l'unicité est portée par (tenant_id, email).
  describe('unicité par entreprise', () => {
    it('accepte la même adresse dans deux entreprises', async () => {
      const comptes = await runWithoutTenant('contrôle', () =>
        prisma.db.user.findMany({
          where: { email: 'commun@exemple.tn' },
          select: { tenantId: true },
        }),
      );
      expect(comptes.map((c) => c.tenantId).sort()).toEqual([TENANT_A, TENANT_B].sort());
    });

    it('refuse deux fois la même adresse dans la même entreprise', async () => {
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.user.create({
            data: { email: 'commun@exemple.tn', passwordHash: 'x' },
          }),
        ),
      ).rejects.toThrow();
    });
  });

  // HRP-010, CA-2 : une entreprise portant des données ne se supprime pas.
  describe('suppression d’une entreprise', () => {
    it('est refusée tant qu’elle porte des comptes', async () => {
      await expect(
        runWithoutTenant('contrôle', () => prisma.db.tenant.delete({ where: { id: TENANT_A } })),
      ).rejects.toThrow();
    });

    it('laisse l’entreprise intacte après le refus', async () => {
      const entreprise = await runWithoutTenant('contrôle', () =>
        prisma.db.tenant.findUnique({ where: { id: TENANT_A }, select: { status: true } }),
      );
      expect(entreprise?.status).toBe('ACTIVE');
    });
  });
});
