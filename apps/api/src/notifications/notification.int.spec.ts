import {
  NOTIFICATION_RESSOURCE_INDISPONIBLE,
  NOTIFICATION_TYPES,
  ROLES,
  SCOPES,
  notificationDefinition,
  type PaginationQuery,
} from '@hrp/shared';
import { TENANT_A, TENANT_B, resetDatabase, seedTenants } from '../../test/db';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationService } from './notification.service';
import { MailService } from '../mail/mail.service';

/**
 * Service de notifications, éprouvé sur la base (HRP-028).
 *
 * Les deux règles qui méritent une vraie base : la déduplication, portée par
 * un index partiel (`CA-4`), et le filtrage sur permission, qui lit les
 * attributions réelles (`CA-2`).
 */

const PAGE: PaginationQuery = { page: 1, pageSize: 25 };
const DEMANDE = 'demande-0001';

describe('Notifications — intégration', () => {
  const prisma = new PrismaService();
  const attributions = new RoleAssignmentService(prisma);
  const roles = new RolesService(prisma, new AuditService(prisma));
  const catalogue = new PermissionCatalogService(prisma);
  let notifications: NotificationService;

  /** Manager : détient `conges.demande.valider`. */
  let manager: string;
  /** Employé sans attribution : n'a que les droits implicites. */
  let employe: string;
  /** Compte de l'entreprise voisine. */
  let voisin: string;

  const compter = () => runWithoutTenant('contrôle', () => prisma.db.notification.count({}));

  const envoyerDemandeAValider = (destinataires: readonly string[], resourceId = DEMANDE) =>
    runWithTenant(TENANT_A, () =>
      notifications.envoyer({
        type: NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER,
        destinataires,
        variables: { demandeur: 'Alice', debut: '2026-12-01', fin: '2026-12-05' },
        resourceId,
      }),
    );

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);
    await catalogue.synchronize();

    const creer = (tenantId: string, email: string) =>
      runWithoutTenant('amorçage', () =>
        prisma.db.user.create({
          data: { tenantId, email, passwordHash: 'x', status: 'ACTIVE' },
          select: { id: true },
        }),
      );

    manager = (await creer(TENANT_A, 'manager@a.tn')).id;
    employe = (await creer(TENANT_A, 'employe@a.tn')).id;
    voisin = (await creer(TENANT_B, 'manager@b.tn')).id;

    await runWithTenant(TENANT_A, () => roles.provisionSystemRoles());
    await runWithTenant(TENANT_B, () => roles.provisionSystemRoles());

    const roleManager = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.MANAGER));
    await runWithTenant(TENANT_A, () =>
      attributions.assign({
        userId: manager,
        roleId: roleManager.id,
        scope: SCOPES.EQUIPE_DIRECTE,
      }),
    );
  });

  beforeEach(async () => {
    notifications = new NotificationService(prisma, attributions, new MailService(prisma));
    await runWithoutTenant('nettoyage', () => prisma.db.notification.deleteMany({}));
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy();
  });

  // -------------------------------------------------------------------------
  // CA-1 et CA-3
  // -------------------------------------------------------------------------

  describe('émission (CA-1, CA-3)', () => {
    it('crée une notification non lue pour chaque destinataire habilité', async () => {
      const rapport = await envoyerDemandeAValider([manager]);

      expect(rapport.delivrees).toBe(1);
      expect(await runWithTenant(TENANT_A, () => notifications.compterNonLues(manager))).toBe(1);
    });

    it('porte une clé de traduction et des variables, jamais une phrase', async () => {
      await envoyerDemandeAValider([manager]);

      const [ligne] = await runWithoutTenant('contrôle', () => prisma.db.notification.findMany({}));

      expect(ligne?.messageKey).toBe(
        notificationDefinition(NOTIFICATION_TYPES.CONGES_DEMANDE_A_VALIDER).messageKey,
      );
      expect(ligne?.variables).toEqual({
        demandeur: 'Alice',
        debut: '2026-12-01',
        fin: '2026-12-05',
      });

      // Aucune colonne de texte : la phrase n'a nulle part où aller.
      expect(Object.keys(ligne ?? {})).not.toContain('message');
    });

    it('reprend le type de ressource du catalogue', async () => {
      await envoyerDemandeAValider([manager]);

      const [ligne] = await runWithoutTenant('contrôle', () => prisma.db.notification.findMany({}));

      expect(ligne?.resourceType).toBe('demande_conge');
      expect(ligne?.resourceId).toBe(DEMANDE);
    });

    it('n’écrit rien sans destinataire', async () => {
      const rapport = await envoyerDemandeAValider([]);

      expect(rapport.delivrees).toBe(0);
      expect(await compter()).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // CA-2
  // -------------------------------------------------------------------------

  describe('permission du destinataire (CA-2)', () => {
    it('n’avertit pas un compte qui n’a pas la permission visée', async () => {
      const rapport = await envoyerDemandeAValider([employe]);

      expect(rapport.delivrees).toBe(0);
      expect(rapport.sansPermission).toBe(1);
      expect(await compter()).toBe(0);
    });

    it('n’avertit que les habilités dans une population mêlée', async () => {
      const rapport = await envoyerDemandeAValider([manager, employe]);

      expect(rapport.delivrees).toBe(1);
      expect(rapport.sansPermission).toBe(1);

      const lignes = await runWithoutTenant('contrôle', () =>
        prisma.db.notification.findMany({ select: { recipientUserId: true } }),
      );
      expect(lignes.map((ligne) => ligne.recipientUserId)).toEqual([manager]);
    });

    it('avertit l’employé des notifications dont il détient la permission', async () => {
      const rapport = await runWithTenant(TENANT_A, () =>
        notifications.envoyer({
          type: NOTIFICATION_TYPES.CONGES_DEMANDE_VALIDEE,
          destinataires: [employe],
          variables: { decision: 'acceptée', debut: '2026-12-01', fin: '2026-12-05' },
          resourceId: DEMANDE,
        }),
      );

      expect(rapport.delivrees).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4
  // -------------------------------------------------------------------------

  describe('rejeu (CA-4)', () => {
    it('ne crée qu’une notification pour deux émissions du même événement', async () => {
      await envoyerDemandeAValider([manager]);
      const rejeu = await envoyerDemandeAValider([manager]);

      expect(rejeu.delivrees).toBe(0);
      expect(rejeu.dedupliquees).toBe(1);
      expect(await compter()).toBe(1);
    });

    it('absorbe deux émissions simultanées', async () => {
      const [un, deux] = await Promise.all([
        envoyerDemandeAValider([manager]),
        envoyerDemandeAValider([manager]),
      ]);

      expect(un.delivrees + deux.delivrees).toBe(1);
      expect(await compter()).toBe(1);
    });

    it('distingue deux ressources différentes', async () => {
      await envoyerDemandeAValider([manager], 'demande-0001');
      await envoyerDemandeAValider([manager], 'demande-0002');

      expect(await compter()).toBe(2);
    });

    it('réavertit une fois la première lue : l’événement suivant mérite d’être dit', async () => {
      await envoyerDemandeAValider([manager]);
      await runWithTenant(TENANT_A, () => notifications.toutMarquerLu(manager));

      const seconde = await envoyerDemandeAValider([manager]);

      expect(seconde.delivrees).toBe(1);
      expect(await compter()).toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  // CA-5
  // -------------------------------------------------------------------------

  describe('ouverture (CA-5)', () => {
    const premiere = async () => {
      await envoyerDemandeAValider([manager]);
      const [ligne] = await runWithoutTenant('contrôle', () => prisma.db.notification.findMany({}));
      return ligne!;
    };

    it('marque la notification lue', async () => {
      const ligne = await premiere();

      await runWithTenant(TENANT_A, () => notifications.ouvrir(ligne.id, manager));

      expect(await runWithTenant(TENANT_A, () => notifications.compterNonLues(manager))).toBe(0);
    });

    it('annonce une ressource disparue au lieu d’échouer', async () => {
      const ligne = await premiere();
      notifications.enregistrerResolveur('demande_conge', () => Promise.resolve(false));

      const ouverte = await runWithTenant(TENANT_A, () => notifications.ouvrir(ligne.id, manager));

      expect(ouverte.accessible).toBe(false);
      expect(ouverte.messageIndisponible).toBe(NOTIFICATION_RESSOURCE_INDISPONIBLE);
    });

    it('annonce l’indisponibilité quand un résolveur tombe en panne', async () => {
      const ligne = await premiere();
      notifications.enregistrerResolveur('demande_conge', () =>
        Promise.reject(new Error('base injoignable')),
      );

      const ouverte = await runWithTenant(TENANT_A, () => notifications.ouvrir(ligne.id, manager));

      expect(ouverte.accessible).toBe(false);
    });

    it('annonce l’indisponibilité quand le destinataire a perdu la permission', async () => {
      const ligne = await premiere();

      const [attribution] = await runWithTenant(TENANT_A, () =>
        prisma.db.roleAssignment.findMany({ where: { userId: manager } }),
      );
      await runWithTenant(TENANT_A, () => attributions.revoke(attribution!.id));

      const ouverte = await runWithTenant(TENANT_A, () => notifications.ouvrir(ligne.id, manager));

      expect(ouverte.accessible).toBe(false);

      // Remise en place pour les tests suivants.
      const roleManager = await runWithTenant(TENANT_A, () => roles.byCode(ROLES.MANAGER));
      await runWithTenant(TENANT_A, () =>
        attributions.assign({
          userId: manager,
          roleId: roleManager.id,
          scope: SCOPES.EQUIPE_DIRECTE,
        }),
      );
    });

    it('conserve la notification même indisponible : la faire disparaître serait pire', async () => {
      const ligne = await premiere();
      notifications.enregistrerResolveur('demande_conge', () => Promise.resolve(false));

      await runWithTenant(TENANT_A, () => notifications.ouvrir(ligne.id, manager));

      expect(await compter()).toBe(1);
    });

    it('renvoie 404 pour la notification d’un autre compte', async () => {
      const ligne = await premiere();

      await expect(
        runWithTenant(TENANT_A, () => notifications.ouvrir(ligne.id, employe)),
      ).rejects.toBeInstanceOf(ApiException);
    });
  });

  // -------------------------------------------------------------------------
  // Cloisonnement
  // -------------------------------------------------------------------------

  it('cloisonne les notifications entre entreprises', async () => {
    await envoyerDemandeAValider([manager]);

    const vuDeB = await runWithTenant(TENANT_B, () => notifications.lister(manager, PAGE));
    const compteurVoisin = await runWithTenant(TENANT_B, () =>
      notifications.compterNonLues(voisin),
    );

    expect(vuDeB.total).toBe(0);
    expect(compteurVoisin).toBe(0);
  });
});
