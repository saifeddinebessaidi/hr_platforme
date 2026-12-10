import { PERMISSIONS, SCOPES, type EffectiveRights, type PaginationQuery } from '@hrp/shared';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../../test/db';
import { AuditImmutableError } from '../../prisma/audit-immutability';
import { PrismaService } from '../../prisma/prisma.service';
import { runWithTenant, runWithoutTenant } from '../tenant/tenant-context';
import { AUDIT_ACTIONS, VALEUR_MASQUEE } from './audit-entry';
import { AUDIT_EVENTS, auditEvent, flushAuditEvents, registerAuditSink } from './audit-log';
import { AuditService } from './audit.service';

/**
 * Journal d'audit, éprouvé sur la base (HRP-026).
 *
 * Les cinq critères y passent, et deux d'entre eux ne peuvent pas être
 * éprouvés ailleurs : l'immuabilité (`CA-2`) tient au déclencheur PostgreSQL,
 * et l'annulation (`CA-4`) à une vraie transaction.
 */

const UTILISATEUR_A = '01930000-0000-7000-8000-00000000a001';
const UTILISATEUR_B = '01930000-0000-7000-8000-00000000b001';

const PAGE: PaginationQuery = { page: 1, pageSize: 25 };

const droitsSalaire = (): EffectiveRights =>
  new Map([[PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER, { scope: SCOPES.ENTREPRISE, scopeRefs: [] }]]);

describe("Journal d'audit — intégration", () => {
  const prisma = new PrismaService();
  const audit = new AuditService(prisma);

  const lignes = () =>
    runWithoutTenant('contrôle', () =>
      prisma.db.journalAudit.findMany({ orderBy: { occurredAt: 'asc' } }),
    );

  const compter = () => runWithoutTenant('contrôle', () => prisma.db.journalAudit.count({}));

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);
    await runWithoutTenant('amorçage', () =>
      prisma.db.user.createMany({
        data: [
          {
            id: UTILISATEUR_A,
            tenantId: TENANT_A,
            email: 'alice@entreprise-a.tn',
            passwordHash: 'x',
          },
          {
            id: UTILISATEUR_B,
            tenantId: TENANT_B,
            email: 'bob@entreprise-b.tn',
            passwordHash: 'x',
          },
        ],
      }),
    );
  });

  beforeEach(async () => {
    await runWithoutTenant('nettoyage', () => viderLeJournal(prisma));
  });

  afterAll(async () => {
    registerAuditSink(undefined);
    await resetDatabase(prisma);
    await prisma.onModuleDestroy();
  });

  // -------------------------------------------------------------------------
  // CA-1
  // -------------------------------------------------------------------------

  describe('contenu d’une entrée (CA-1)', () => {
    it('consigne acteur, horodatage, tenant, ressource, action et valeurs', async () => {
      const avant = new Date();

      await runWithTenant(
        TENANT_A,
        () =>
          audit.consigner({
            resourceType: 'employe',
            resourceId: 'emp-42',
            action: AUDIT_ACTIONS.MODIFIER,
            before: { poste: 'Développeuse' },
            after: { poste: 'Développeuse senior' },
            reason: 'promotion annuelle',
            ipAddress: '10.0.0.7',
          }),
        { userId: UTILISATEUR_A, roles: ['hr_manager'] },
      );

      const [entree] = await lignes();

      expect(entree).toMatchObject({
        tenantId: TENANT_A,
        actorUserId: UTILISATEUR_A,
        actorRoles: ['hr_manager'],
        resourceType: 'employe',
        resourceId: 'emp-42',
        action: 'modifier',
        before: { poste: 'Développeuse' },
        after: { poste: 'Développeuse senior' },
        reason: 'promotion annuelle',
        ipAddress: '10.0.0.7',
      });
      expect(entree?.occurredAt.getTime()).toBeGreaterThanOrEqual(avant.getTime() - 1000);
    });

    it('écrit l’entrée sous le tenant en portée, même si l’appelant en nomme un autre', async () => {
      await runWithTenant(TENANT_A, () =>
        audit.consigner({
          resourceType: 'employe',
          action: AUDIT_ACTIONS.CREER,
          tenantId: TENANT_B,
        }),
      );

      expect((await lignes())[0]?.tenantId).toBe(TENANT_A);
    });

    it('ne laisse pas consigner hors de toute portée', async () => {
      await expect(
        audit.consigner({ resourceType: 'employe', action: AUDIT_ACTIONS.CREER }),
      ).rejects.toThrow(/portée tenant/);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2
  // -------------------------------------------------------------------------

  describe('immuabilité (CA-2)', () => {
    const uneEntree = async () => {
      await runWithTenant(TENANT_A, () =>
        audit.consigner({
          resourceType: 'role',
          resourceId: 'r-1',
          action: AUDIT_ACTIONS.MODIFIER,
        }),
      );
      const [entree] = await lignes();
      return entree!;
    };

    it('refuse la modification par le client Prisma', async () => {
      const entree = await uneEntree();

      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.journalAudit.update({
            where: { id: entree.id },
            data: { action: AUDIT_ACTIONS.CREER },
          }),
        ),
      ).rejects.toBeInstanceOf(AuditImmutableError);
    });

    it('refuse la suppression par le client Prisma', async () => {
      await uneEntree();

      await expect(
        runWithTenant(TENANT_A, () => prisma.db.journalAudit.deleteMany({})),
      ).rejects.toBeInstanceOf(AuditImmutableError);
    });

    it('refuse la modification en SQL direct : le déclencheur tient, pas seulement le code', async () => {
      await uneEntree();

      await expect(
        prisma.db.$executeRawUnsafe(`UPDATE "journal_audit" SET action = 'creer'`),
      ).rejects.toThrow(/ajout seul/);
      expect((await lignes())[0]?.action).toBe('modifier');
    });

    it('refuse la suppression et le vidage en SQL direct', async () => {
      await uneEntree();

      await expect(prisma.db.$executeRawUnsafe(`DELETE FROM "journal_audit"`)).rejects.toThrow(
        /ajout seul/,
      );
      await expect(prisma.db.$executeRawUnsafe(`TRUNCATE "journal_audit"`)).rejects.toThrow(
        /ajout seul/,
      );
      expect(await compter()).toBe(1);
    });

    it('refuse la suppression du compte qui a agi : la trace survit au compte', async () => {
      await runWithTenant(
        TENANT_A,
        () => audit.consigner({ resourceType: 'role', action: AUDIT_ACTIONS.MODIFIER }),
        { userId: UTILISATEUR_A },
      );

      await expect(
        runWithoutTenant('contrôle', () => prisma.db.user.delete({ where: { id: UTILISATEUR_A } })),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // CA-3
  // -------------------------------------------------------------------------

  describe('champs sensibles (CA-3)', () => {
    beforeEach(async () => {
      await runWithTenant(TENANT_A, () =>
        audit.consigner({
          resourceType: 'employe',
          resourceId: 'emp-42',
          action: AUDIT_ACTIONS.MODIFIER,
          before: { poste: 'Développeuse', salaire: 2400 },
          after: { poste: 'Développeuse senior', salaire: 2900 },
          sensitiveFields: ['salaire'],
        }),
      );
    });

    it('enregistre la valeur : un journal qui ne la garde pas ne prouve rien', async () => {
      expect((await lignes())[0]?.after).toEqual({ poste: 'Développeuse senior', salaire: 2900 });
    });

    it('la masque pour qui n’a pas la permission de voir le champ', async () => {
      const { items } = await runWithTenant(TENANT_A, () => audit.rechercher({}, PAGE));

      expect(items[0]?.after).toEqual({ poste: 'Développeuse senior', salaire: VALEUR_MASQUEE });
    });

    it('la rend à qui l’a', async () => {
      const { items } = await runWithTenant(TENANT_A, () =>
        audit.rechercher({}, PAGE, droitsSalaire()),
      );

      expect(items[0]?.after).toEqual({ poste: 'Développeuse senior', salaire: 2900 });
    });
  });

  // -------------------------------------------------------------------------
  // CA-4
  // -------------------------------------------------------------------------

  describe('transaction (CA-4)', () => {
    it('ne laisse aucune entrée lorsque l’opération métier échoue', async () => {
      await expect(
        runWithTenant(TENANT_A, () =>
          prisma.db.$transaction(async (tx) => {
            await audit.consigner(
              { resourceType: 'employe', resourceId: 'emp-1', action: AUDIT_ACTIONS.CREER },
              tx,
            );
            throw new Error('échec métier');
          }),
        ),
      ).rejects.toThrow('échec métier');

      expect(await compter()).toBe(0);
    });

    it('conserve l’entrée lorsque l’opération aboutit', async () => {
      await runWithTenant(TENANT_A, () =>
        prisma.db.$transaction(async (tx) => {
          await tx.user.update({
            where: { id: UTILISATEUR_A },
            data: { lastLoginAt: new Date() },
          });
          await audit.consigner(
            { resourceType: 'compte', resourceId: UTILISATEUR_A, action: AUDIT_ACTIONS.MODIFIER },
            tx,
          );
        }),
      );

      expect(await compter()).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5
  // -------------------------------------------------------------------------

  describe('accès refusé (CA-5)', () => {
    it('consigne une tentative d’accès à la ressource d’une autre entreprise', async () => {
      const resultat = await runWithTenant(
        TENANT_A,
        () => prisma.db.user.findUnique({ where: { id: UTILISATEUR_B } }),
        { userId: UTILISATEUR_A },
      );

      expect(resultat).toBeNull(); // 404, jamais 403 (HRP-011)

      const [entree] = await lignes();
      expect(entree).toMatchObject({
        tenantId: TENANT_A, // l'entreprise de l'appelant, pas celle de la ressource
        actorUserId: UTILISATEUR_A,
        action: AUDIT_ACTIONS.ACCES_REFUSE,
        resourceType: 'User',
        resourceId: UTILISATEUR_B,
      });
    });

    it('ne consigne rien pour une ressource qui n’existe nulle part', async () => {
      await runWithTenant(TENANT_A, () =>
        prisma.db.user.findUnique({ where: { id: '01930000-0000-7000-8000-00000000ffff' } }),
      );

      expect(await compter()).toBe(0);
    });

    it('ne consigne rien pour une clé naturelle que chaque entreprise possède', async () => {
      // Un code de rôle système existe par construction dans toutes les
      // entreprises (HRP-018). Le chercher dans la sienne et ne pas l'y
      // trouver n'est pas une tentative d'intrusion : c'est le provisionnement
      // qui s'apprête à le créer. Signaler ces cas remplissait le journal de
      // huit fausses alertes par entreprise initialisée.
      await runWithoutTenant('amorçage', () =>
        prisma.db.role.create({
          data: {
            tenantId: TENANT_B,
            code: 'manager',
            label: 'Manager',
            isSystem: true,
            allowedScopes: ['EQUIPE_DIRECTE'],
            defaultScope: 'EQUIPE_DIRECTE',
          },
        }),
      );

      const vuDeA = await runWithTenant(TENANT_A, () =>
        prisma.db.role.findFirst({ where: { code: 'manager' } }),
      );

      expect(vuDeA).toBeNull();
      expect(await compter()).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Cloisonnement et raccordement
  // -------------------------------------------------------------------------

  it('cloisonne le journal : une entreprise ne lit pas les entrées d’une autre', async () => {
    await runWithTenant(TENANT_A, () =>
      audit.consigner({ resourceType: 'role', action: AUDIT_ACTIONS.MODIFIER }),
    );

    const vuDeB = await runWithTenant(TENANT_B, () => audit.rechercher({}, PAGE));

    expect(vuDeB.total).toBe(0);
  });

  it('filtre par période, acteur, ressource et action', async () => {
    await runWithTenant(
      TENANT_A,
      async () => {
        await audit.consigner({ resourceType: 'role', resourceId: 'r-1', action: 'modifier' });
        await audit.consigner({ resourceType: 'employe', resourceId: 'e-1', action: 'creer' });
      },
      { userId: UTILISATEUR_A },
    );

    const parRessource = await runWithTenant(TENANT_A, () =>
      audit.rechercher({ resourceType: 'role' }, PAGE),
    );
    const parAction = await runWithTenant(TENANT_A, () =>
      audit.rechercher({ action: 'creer' }, PAGE),
    );
    const parActeur = await runWithTenant(TENANT_A, () =>
      audit.rechercher({ actorUserId: UTILISATEUR_A }, PAGE),
    );
    const horsPeriode = await runWithTenant(TENANT_A, () =>
      audit.rechercher({ jusqua: new Date(Date.now() - 60_000) }, PAGE),
    );

    expect(parRessource.total).toBe(1);
    expect(parAction.items[0]?.resourceId).toBe('e-1');
    expect(parActeur.total).toBe(2);
    expect(horsPeriode.total).toBe(0);
  });

  it('raccorde les événements d’authentification déjà posés (HRP-013 à HRP-015)', async () => {
    audit.onModuleInit();
    try {
      auditEvent(AUDIT_EVENTS.LOGIN_FAILED, {
        tenantId: TENANT_A,
        reason: 'mot de passe inconnu',
      });
      await flushAuditEvents();
    } finally {
      registerAuditSink(undefined);
    }

    const [entree] = await lignes();
    expect(entree).toMatchObject({
      tenantId: TENANT_A,
      action: AUDIT_EVENTS.LOGIN_FAILED,
      resourceType: 'authentification',
      reason: 'mot de passe inconnu',
    });
  });
});

/** Même porte que la purge de rétention : il n'y en a pas d'autre (CA-2). */
async function viderLeJournal(prisma: PrismaService): Promise<void> {
  await prisma.db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL hrp.audit_purge = 'on'");
    await tx.$executeRawUnsafe('DELETE FROM "journal_audit"');
  });
}
