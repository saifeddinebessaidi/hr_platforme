import { Test } from '@nestjs/testing';
import { ERROR_CODES, ROLES, type TravailEnAttente } from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { HierarchyService } from '../authz/hierarchy.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';
import { InvitationService } from './invitation.service';
import { COLLECTEURS_REAFFECTATION, type CollecteurDeReaffectation } from './desactivation.service';

/**
 * Coupure d'un accès utilisateur (HRP-025).
 *
 * Deux promesses s'y éprouvent, et elles tirent en sens contraire :
 *
 *  • **la coupure est immédiate et complète** — session, invitation, jeton de
 *    réinitialisation. N'en fermer que deux sur trois, c'est n'en fermer
 *    aucune : le compte se rouvre par la porte restée entrebâillée ;
 *  • **rien n'est supprimé** — le compte, ses rôles et tout ce qu'il a
 *    produit survivent, parce qu'un départ ne doit pas réécrire l'histoire de
 *    l'entreprise.
 *
 * Le recensement de `CA-5` est éprouvé sur un **collecteur témoin** : aucun
 * domaine n'a encore de valideur (`HRP-056`), mais la chaîne entière — de
 * l'appel au signalement à l'écran, en passant par le journal — doit être
 * vérifiée avant que le premier arrive, pas après.
 */

const TRAVAUX_TEMOINS: TravailEnAttente[] = [];

/** Collecteur témoin : il tient lieu du domaine congés tant qu'il n'existe pas. */
class CollecteurTemoin implements CollecteurDeReaffectation {
  readonly domaine = 'cobaye';

  enAttentePour(): Promise<readonly TravailEnAttente[]> {
    return Promise.resolve(TRAVAUX_TEMOINS);
  }
}

/** Collecteur en panne : il ne doit jamais empêcher une coupure. */
class CollecteurEnPanne implements CollecteurDeReaffectation {
  readonly domaine = 'cobaye-en-panne';

  enAttentePour(): Promise<readonly TravailEnAttente[]> {
    return Promise.reject(new Error('module indisponible'));
  }
}

describe('Coupure d’un accès utilisateur', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let audit: AuditService;
  let invitations: InvitationService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let proprietaire: string;
  let salarie: string;
  let cookieProprietaire: string;

  const couper = (id: string, corps: object = { statut: 'DISABLED' }) =>
    request(app.getHttpServer())
      .patch(url(`/utilisateurs/${id}/statut`))
      .set('Cookie', cookieProprietaire)
      .send(corps);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      // Le point d'extension de `CA-5`, éprouvé par un témoin et un domaine
      // en panne : la coupure ne doit dépendre de la santé d'aucun des deux.
      .overrideProvider(COLLECTEURS_REAFFECTATION)
      .useValue([new CollecteurTemoin(), new CollecteurEnPanne()])
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    audit = module.get(AuditService);
    invitations = module.get(InvitationService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    TRAVAUX_TEMOINS.length = 0;

    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.emailMessage.deleteMany({});
      await prisma.db.invitation.deleteMany({});
      await prisma.db.passwordResetToken.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    proprietaire = (
      await auth.createUser({ tenantId: TENANT_A, email: 'proprio@a.tn', password: MOT_DE_PASSE })
    ).id;
    salarie = (
      await auth.createUser({ tenantId: TENANT_A, email: 'salarie@a.tn', password: MOT_DE_PASSE })
    ).id;

    const attributions = app.get(RoleAssignmentService);
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(proprietaire, ROLES.OWNER);
      await attributions.assignSystemRole(salarie, ROLES.MANAGER);
    });

    cookieProprietaire = `hrp_session=${(await auth.ouvrirSession(proprietaire)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // ---------------------------------------------------------------------------
  // CA-1 — toutes les sessions, dans la seconde
  // ---------------------------------------------------------------------------
  describe('CA-1 — toutes les sessions tombent', () => {
    it('ferme les trois sessions ouvertes d’un même compte', async () => {
      const cookies = await Promise.all(
        [0, 1, 2].map(async () => `hrp_session=${(await auth.ouvrirSession(salarie)).token}`),
      );

      for (const cookie of cookies) {
        const avant = await request(app.getHttpServer())
          .get(url('/moi/contexte'))
          .set('Cookie', cookie);
        expect(avant.status).toBe(200);
      }

      const debut = Date.now();
      expect((await couper(salarie)).status).toBe(200);
      // « Dans la seconde » : la coupure est synchrone, pas confiée à une
      // tâche de fond qui passerait toutes les cinq minutes.
      expect(Date.now() - debut).toBeLessThan(1000);

      for (const cookie of cookies) {
        const apres = await request(app.getHttpServer())
          .get(url('/moi/contexte'))
          .set('Cookie', cookie);
        // 401 et non 403 : il manque une session, pas un droit.
        expect(apres.status).toBe(401);
      }

      const vivantes = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.session.count({ where: { userId: salarie, revokedAt: null } }),
      );
      expect(vivantes).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-3 — l'invitation en attente, et le jeton de réinitialisation
  // ---------------------------------------------------------------------------
  describe('CA-3 — les autres portes se ferment aussi', () => {
    it('refuse le lien d’invitation d’un compte coupé', async () => {
      const envoyees = await runWithTenant(TENANT_A, () =>
        invitations.inviter([{ email: 'nouveau@a.tn', roles: [] }], proprietaire),
      );
      const invite = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.user.findFirstOrThrow({
          where: { email: 'nouveau@a.tn' },
          select: { id: true },
        }),
      );
      expect(envoyees.envoyees).toHaveLength(1);

      // Le jeton en clair n'existe que dans le lien envoyé : on le relit du
      // courriel en file, comme le ferait l'invité.
      const courriel = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.emailMessage.findFirstOrThrow({
          where: { recipient: 'nouveau@a.tn' },
          select: { bodyText: true },
        }),
      );
      const jeton = /jeton=([A-Za-z0-9_-]+)/.exec(courriel.bodyText)?.[1] ?? '';
      expect(jeton).not.toBe('');

      expect((await couper(invite.id)).status).toBe(200);

      const acceptation = await request(app.getHttpServer())
        .post(url('/auth/invitation/accepter'))
        .send({ jeton, motDePasse: 'un-autre-mot-de-passe-valide' });

      expect(acceptation.status).toBe(409);
      expect(acceptation.body.code).toBe(ERROR_CODES.CONFLICT);

      // L'invitation est close, pas seulement inopérante : l'écran cesse d'en
      // proposer le renvoi.
      const ouvertes = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.invitation.count({ where: { userId: invite.id, usedAt: null } }),
      );
      expect(ouvertes).toBe(0);
    });

    it('invalide les jetons de réinitialisation en cours', async () => {
      await request(app.getHttpServer())
        .post(url('/utilisateurs/' + salarie + '/reinitialiser-mot-de-passe'))
        .set('Cookie', cookieProprietaire);

      const avant = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.passwordResetToken.count({ where: { userId: salarie, usedAt: null } }),
      );
      expect(avant).toBe(1);

      await couper(salarie);

      const apres = await runWithoutTenant('contrôle (test)', () =>
        prisma.db.passwordResetToken.count({ where: { userId: salarie, usedAt: null } }),
      );
      // Un jeton de réinitialisation vaut un mot de passe : le laisser vivre
      // rendrait la coupure réversible par courriel.
      expect(apres).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-2 et CA-4 — rien n'est perdu, tout se rouvre
  // ---------------------------------------------------------------------------
  describe('CA-2 et CA-4 — couper n’est pas supprimer', () => {
    it('conserve le compte, son nom et ce qu’il a produit', async () => {
      // Un acte du salarié, antérieur à la coupure : il doit rester lisible,
      // et continuer à le nommer.
      await runWithTenant(TENANT_A, () =>
        audit.consigner({
          resourceType: AUDIT_RESOURCES.ROLE,
          resourceId: 'r-temoin',
          action: AUDIT_ACTIONS.MODIFIER,
          actorUserId: salarie,
          after: { temoin: true },
        }),
      );

      await couper(salarie);

      const entrees = await runWithTenant(TENANT_A, () =>
        audit.rechercher({ actorUserId: salarie }, { page: 1, pageSize: 20 }),
      );
      expect(entrees.items.some((entree) => entree.resourceId === 'r-temoin')).toBe(true);

      const liste = await request(app.getHttpServer())
        .get(url('/utilisateurs?statut=DISABLED'))
        .set('Cookie', cookieProprietaire);
      const ligne = liste.body.items[0];
      expect(ligne.id).toBe(salarie);
      expect(ligne.email).toBe('salarie@a.tn');
      expect(ligne.nom).toBe('Salarie');
      // Les rôles survivent : la réactivation n'a rien à reconstituer.
      expect(ligne.roles.map((role: { code: string }) => role.code)).toEqual([ROLES.MANAGER]);
    });

    it('réactive, et le compte se reconnecte avec son mot de passe', async () => {
      await couper(salarie);

      const refusee = await request(app.getHttpServer())
        .post(url('/auth/login'))
        .send({ entreprise: 'entreprise-a', email: 'salarie@a.tn', password: MOT_DE_PASSE });
      expect(refusee.status).toBe(401);

      const reponse = await couper(salarie, { statut: 'ACTIVE' });
      expect(reponse.status).toBe(200);
      expect(reponse.body.compte.roles).toHaveLength(1);
      // Une réactivation ne laisse rien à réaffecter : elle rend, elle n'ôte rien.
      expect(reponse.body.reaffectations).toEqual([]);

      const reussie = await request(app.getHttpServer())
        .post(url('/auth/login'))
        .send({ entreprise: 'entreprise-a', email: 'salarie@a.tn', password: MOT_DE_PASSE });
      expect(reussie.status).toBe(200);
    });
  });

  // ---------------------------------------------------------------------------
  // CA-5 — ce que le compte laisse en plan
  // ---------------------------------------------------------------------------
  describe('CA-5 — le travail en attente est signalé', () => {
    it('ne signale rien quand aucun domaine n’a de valideur', async () => {
      const reponse = await couper(salarie);

      expect(reponse.status).toBe(200);
      expect(reponse.body.reaffectations).toEqual([]);
    });

    it('nomme ce qui attend, et le consigne au journal', async () => {
      TRAVAUX_TEMOINS.push({ domaine: 'cobaye', type: 'validation', nombre: 2 });

      const reponse = await couper(salarie, { statut: 'DISABLED', motif: 'Départ au 30 novembre' });

      expect(reponse.body.reaffectations).toEqual([
        { domaine: 'cobaye', type: 'validation', nombre: 2 },
      ]);

      const entrees = await runWithTenant(TENANT_A, () =>
        audit.rechercher(
          { resourceType: AUDIT_RESOURCES.COMPTE, resourceId: salarie },
          { page: 1, pageSize: 20 },
        ),
      );

      const constat = entrees.items.find((entree) => entree.action === AUDIT_ACTIONS.ACCES_REFUSE)!;
      expect(constat.after).toMatchObject({
        sessionsFermees: 0,
        invitationsAnnulees: 0,
        jetonsInvalides: 0,
        aReaffecter: ['cobaye.validation:2'],
      });
      expect(constat.reason).toBe('Départ au 30 novembre');

      // Le changement de statut est consigné **séparément** : l'intention
      // d'un côté, le constat de l'autre.
      const intention = entrees.items.find((entree) => entree.action === AUDIT_ACTIONS.MODIFIER)!;
      expect(intention.before).toEqual({ statut: 'ACTIVE' });
      expect(intention.after).toEqual({ statut: 'DISABLED' });
      expect(intention.reason).toBe('Départ au 30 novembre');
    });

    it('ignore un compteur à zéro plutôt que d’afficher « 0 élément »', async () => {
      TRAVAUX_TEMOINS.push({ domaine: 'cobaye', type: 'validation', nombre: 0 });

      const reponse = await couper(salarie);
      expect(reponse.body.reaffectations).toEqual([]);
    });

    /**
     * Couper un accès est souvent un geste d'urgence : le subordonner à la
     * santé d'un module de congés serait prendre le risque pour le confort.
     */
    it('coupe quand même si un domaine ne répond pas', async () => {
      TRAVAUX_TEMOINS.push({ domaine: 'cobaye', type: 'validation', nombre: 1 });

      const reponse = await couper(salarie);

      expect(reponse.status).toBe(200);
      expect(reponse.body.compte.statut).toBe('DISABLED');
      expect(reponse.body.reaffectations).toHaveLength(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Motif
  // ---------------------------------------------------------------------------
  describe('Motif', () => {
    it('reste facultatif : une sortie ordinaire n’a rien à justifier', async () => {
      expect((await couper(salarie)).status).toBe(200);

      const entrees = await runWithTenant(TENANT_A, () =>
        audit.rechercher(
          { resourceType: AUDIT_RESOURCES.COMPTE, resourceId: salarie },
          { page: 1, pageSize: 20 },
        ),
      );
      const intention = entrees.items.find((entree) => entree.action === AUDIT_ACTIONS.MODIFIER)!;
      expect(intention.reason).toBeNull();
    });

    it('refuse un motif plus long que le champ du journal', async () => {
      const reponse = await couper(salarie, { statut: 'DISABLED', motif: 'x'.repeat(501) });

      expect(reponse.status).toBe(422);
      expect(reponse.body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    });
  });
});
