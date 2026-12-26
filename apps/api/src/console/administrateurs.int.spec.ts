import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CHAMPS_ADMINISTRATEUR_ENTREPRISE,
  GARDE_DERNIER_PROPRIETAIRE,
  REFUS_COMPTE_DESACTIVE,
  REFUS_SEUL_ADMINISTRATEUR,
  ROLES,
  ROLES_ADMINISTRATEUR_PRINCIPAL,
  type AdministrateurEntreprise,
} from '@hrp/shared';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { HierarchyService } from '../authz/hierarchy.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';

/** Console opérateur — désigner et retirer les administrateurs d'un client. */
describe('Console opérateur — administrateurs d’une entreprise', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const MOTIF = 'A quitté l’entreprise en décembre';
  const chemin = (tenantId = TENANT_A) =>
    `/${API_PREFIX}/console/entreprises/${tenantId}/administrateurs`;

  let operateur = '';
  let proprietaire = '';
  let salarie = '';
  let cookieOperateur = '';
  let cookieProprietaire = '';

  const lister = async (): Promise<AdministrateurEntreprise[]> =>
    (await request(app.getHttpServer()).get(chemin()).set('Cookie', cookieOperateur).expect(200))
      .body as AdministrateurEntreprise[];

  const designer = (email: string, tenantId = TENANT_A) =>
    request(app.getHttpServer())
      .post(chemin(tenantId))
      .set('Cookie', cookieOperateur)
      .send({ email });

  const retirer = (userId: string, motif = MOTIF) =>
    request(app.getHttpServer())
      .delete(`${chemin()}/${userId}`)
      .set('Cookie', cookieOperateur)
      .send({ motif });

  const rolesDe = (userId: string): Promise<string[]> =>
    runWithTenant(TENANT_A, async () =>
      (
        await prisma.db.roleAssignment.findMany({
          where: { userId },
          select: { role: { select: { code: true } } },
        })
      )
        .map((attribution) => attribution.role.code)
        .sort(),
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(HierarchyService)
      .useValue({ perimetre: async () => [] })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.invitation.deleteMany({});
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.user.deleteMany({});
    });

    const creer = async (tenantId: string | null, email: string) =>
      (await auth.createUser({ tenantId, email, password: MOT_DE_PASSE })).id;
    operateur = await creer(null, 'ops@hrp.tn');
    proprietaire = await creer(TENANT_A, 'patron@a.tn');
    salarie = await creer(TENANT_A, 'rh@a.tn');
    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(proprietaire, ROLES.OWNER);
      await attributions.assignSystemRole(salarie, ROLES.HR_MANAGER);
    });
    cookieOperateur = `hrp_session=${(await auth.ouvrirSession(operateur)).token}`;
    cookieProprietaire = `hrp_session=${(await auth.ouvrirSession(proprietaire)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  it('refuse les trois gestes à un Propriétaire d’entreprise, et sans session', async () => {
    const serveur = app.getHttpServer();
    const http = [
      request(serveur).get(chemin()),
      request(serveur).post(chemin()).send({ email: 'x@a.tn' }),
      request(serveur).delete(`${chemin()}/${salarie}`).send({ motif: MOTIF }),
    ];
    for (const appel of http)
      expect((await appel.set('Cookie', cookieProprietaire)).status).toBe(403);
    expect((await request(serveur).get(chemin())).status).toBe(401);
  });

  it('ne rend que les comptes d’administration, et que les champs du contrat', async () => {
    const comptes = await lister();

    expect(comptes.map((compte) => compte.email)).toEqual(['patron@a.tn']);
    expect(Object.keys(comptes[0]!).sort()).toEqual([...CHAMPS_ADMINISTRATEUR_ENTREPRISE].sort());
  });

  it('invite une adresse inconnue avec les deux rôles, puis renvoie le lien', async () => {
    const reponse = await designer('Nouveau@a.tn').expect(200);
    const invite = (reponse.body as AdministrateurEntreprise[]).find(
      (compte) => compte.email === 'nouveau@a.tn',
    )!;
    expect(invite.statut).toBe('INVITED');
    expect([...invite.roles].sort()).toEqual([...ROLES_ADMINISTRATEUR_PRINCIPAL].sort());
    expect(invite.invitationExpireLe).not.toBeNull();

    await designer('nouveau@a.tn').expect(200);
    const invitations = await runWithTenant(TENANT_A, async () =>
      prisma.db.invitation.findMany({ where: { userId: invite.id }, select: { usedAt: true } }),
    );
    // Un seul lien vit à la fois (`HRP-023`).
    expect(invitations.filter((invitation) => invitation.usedAt === null)).toHaveLength(1);
    expect(await lister()).toHaveLength(2);
  });

  it('ajoute les rôles à un compte actif sans lui retirer les siens, et le consigne', async () => {
    await designer('rh@a.tn').expect(200);

    expect(await rolesDe(salarie)).toEqual(
      [ROLES.HR_MANAGER, ...ROLES_ADMINISTRATEUR_PRINCIPAL].sort(),
    );
    const entree = await runWithTenant(TENANT_A, async () =>
      prisma.db.journalAudit.findFirst({ where: { resourceId: salarie } }),
    );
    expect(entree?.actorUserId).toBe(operateur);
    expect(entree?.after).toMatchObject({ operateurId: operateur });
  });

  it('refuse un compte désactivé par l’entreprise, sans rien écrire', async () => {
    await runWithTenant(TENANT_A, async () =>
      prisma.db.user.update({ where: { id: salarie }, data: { status: 'DISABLED' } }),
    );

    const refus = await designer('rh@a.tn').expect(409);
    expect(refus.body.details[0].rule).toBe(REFUS_COMPTE_DESACTIVE);
    expect(await rolesDe(salarie)).toEqual([ROLES.HR_MANAGER]);
  });

  it('retire un administrateur : ses autres rôles restent, le motif est au journal', async () => {
    await designer('rh@a.tn').expect(200);
    await retirer(proprietaire).expect(200);

    expect(await rolesDe(proprietaire)).toEqual([]);
    expect((await lister()).map((compte) => compte.email)).toEqual(['rh@a.tn']);
    const entree = await runWithTenant(TENANT_A, async () =>
      prisma.db.journalAudit.findFirst({ where: { resourceId: proprietaire } }),
    );
    expect(entree?.reason).toBe(MOTIF);

    await designer('patron@a.tn').expect(200);
    await retirer(salarie).expect(200);
    expect(await rolesDe(salarie)).toEqual([ROLES.HR_MANAGER]);
  });

  it('refuse de retirer le seul administrateur, et le dernier actif', async () => {
    const seul = await retirer(proprietaire).expect(409);
    expect(seul.body.details[0].rule).toBe(REFUS_SEUL_ADMINISTRATEUR);

    // Le remplaçant est invité, pas encore là : l'ancien reste.
    await designer('nouveau@a.tn').expect(200);
    const dernier = await retirer(proprietaire).expect(409);
    expect(dernier.body.details[0].rule).toBe(GARDE_DERNIER_PROPRIETAIRE);
    expect(await rolesDe(proprietaire)).toEqual([ROLES.OWNER]);
  });

  it('laisse toujours un administrateur quand deux retraits se croisent', async () => {
    await designer('rh@a.tn').expect(200);

    const statuts = (await Promise.all([retirer(proprietaire), retirer(salarie)])).map(
      (reponse) => reponse.status,
    );

    expect(statuts.sort()).toEqual([200, 409]);
    expect(await lister()).toHaveLength(1);
  });

  it('retirer un invité ferme son lien', async () => {
    await designer('nouveau@a.tn').expect(200);
    const invite = (await lister()).find((compte) => compte.statut === 'INVITED')!;
    await retirer(invite.id).expect(200);

    const ouvertes = await runWithTenant(TENANT_A, async () =>
      prisma.db.invitation.count({ where: { userId: invite.id, usedAt: null } }),
    );
    expect(ouvertes).toBe(0);
  });

  it('valide la saisie, et répond 404 hors de l’entreprise ou de ses administrateurs', async () => {
    await designer('pas-une-adresse').expect(422);
    await retirer(proprietaire, 'court').expect(422);
    await retirer(salarie).expect(404);
    await designer('x@a.tn', '01930000-0000-7000-8000-00000000dead').expect(404);
  });

  it('refuse d’écrire pendant une bascule d’hébergement', async () => {
    const mode = (hostingMode: 'MIGRATING' | 'SHARED') =>
      runWithoutTenant('bascule (test)', async () =>
        prisma.db.tenant.update({
          where: { id: TENANT_A },
          data: { hostingMode, databaseKey: hostingMode === 'MIGRATING' ? 'essai' : null },
        }),
      );
    await mode('MIGRATING');
    try {
      const refus = await designer('nouveau@a.tn').expect(409);
      expect(refus.body.details[0].rule).toBe('entreprise-en-bascule');
    } finally {
      await mode('SHARED');
    }
  });

  it('résume le parc en quatre nombres', async () => {
    const reponse = await request(app.getHttpServer())
      .get(`/${API_PREFIX}/console/entreprises/synthese`)
      .set('Cookie', cookieOperateur)
      .expect(200);

    expect(reponse.body).toMatchObject({ suspendues: 0 });
    expect(reponse.body.total).toBe(reponse.body.actives);
    expect(Object.keys(reponse.body).sort()).toEqual(
      ['actives', 'creeesCeMois', 'suspendues', 'total'].sort(),
    );
  });
});
