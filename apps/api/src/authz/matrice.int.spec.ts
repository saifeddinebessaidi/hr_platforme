import { Test } from '@nestjs/testing';
import {
  GARDE_DERNIER_CONFIGURATEUR,
  PERMISSIONS,
  PERMISSION_IRREPARABLE,
  REFUS_NOM_DE_ROLE,
  REFUS_ROLE_SYSTEME,
  REFUS_SENSIBLES_NON_CONFIRMEES,
  ROLES,
  type ApercuMatrice,
  type MatriceRoles,
  type RoleMatrice,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { HierarchyService } from './hierarchy.service';
import { PermissionCatalogService } from './permission-catalog.service';
import { RoleAssignmentService } from './role-assignment.service';
import { RolesService } from './roles.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Matrice rôles et permissions éditable (`HRP-098`, écran `CFG-ROL-001`).
 *
 * Montée telle qu'elle tourne : garde globale, isolation, audit. Ce qui se
 * vérifie ici et nulle part ailleurs, c'est qu'une entreprise ne peut pas se
 * fermer la porte de sa propre administration — une panne dont le seul
 * remède serait une connexion de l'éditeur à la base, c'est-à-dire
 * exactement ce que `HRP-022` promet de ne pas faire.
 */
describe('Matrice rôles et permissions', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let roles: RolesService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieAdmin = '';
  let cookieAuditeur = '';
  let cookieSalarie = '';
  let administrateur = '';

  const matrice = async (cookie = cookieAdmin): Promise<MatriceRoles> => {
    const reponse = await request(app.getHttpServer())
      .get(url('/roles/matrice'))
      .set('Cookie', cookie)
      .expect(200);
    return reponse.body as MatriceRoles;
  };

  const roleDe = async (code: string): Promise<RoleMatrice> => {
    const vue = await matrice();
    const role = vue.roles.find((colonne) => colonne.code === code);
    if (!role) throw new Error(`rôle ${code} absent de la matrice`);
    return role;
  };

  /** Un rôle personnalisé, dérivé d'un rôle système comme l'écran le fait. */
  const dupliquer = async (sourceCode: string, code: string, libelle: string) => {
    const source = await roleDe(sourceCode);
    const reponse = await request(app.getHttpServer())
      .post(url(`/roles/${source.id}/dupliquer`))
      .set('Cookie', cookieAdmin)
      .send({ code, libelle })
      .expect(201);
    return reponse.body as RoleMatrice;
  };

  const modifier = (roleId: string, corps: object, cookie = cookieAdmin) =>
    request(app.getHttpServer())
      .patch(url(`/roles/${roleId}/permissions`))
      .set('Cookie', cookie)
      .send(corps);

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
    roles = module.get(RolesService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());
    await runWithTenant(TENANT_B, () => module.get(RolesService).provisionSystemRoles());
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.session.deleteMany({});
      await prisma.db.roleAssignment.deleteMany({});
      await prisma.db.rolePermission.deleteMany({ where: { role: { isSystem: false } } });
      await prisma.db.role.deleteMany({ where: { isSystem: false } });
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    const creer = async (email: string, tenantId: string, role: string) => {
      const compte = await auth.createUser({ tenantId, email, password: MOT_DE_PASSE });
      await runWithTenant(tenantId, () => attributions.assignSystemRole(compte.id, role));
      return compte.id;
    };

    administrateur = await creer('admin@a.tn', TENANT_A, ROLES.TENANT_ADMIN);
    const auditeur = await creer('audit@a.tn', TENANT_A, ROLES.AUDITOR);
    const salarie = await creer('salarie@a.tn', TENANT_A, ROLES.EMPLOYEE);

    cookieAdmin = `hrp_session=${(await auth.ouvrirSession(administrateur)).token}`;
    cookieAuditeur = `hrp_session=${(await auth.ouvrirSession(auditeur)).token}`;
    cookieSalarie = `hrp_session=${(await auth.ouvrirSession(salarie)).token}`;
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // CA-1 — la matrice
  // -------------------------------------------------------------------------

  it('rend les permissions groupées par domaine et les rôles en colonnes — CA-1', async () => {
    const vue = await matrice();

    expect(vue.domaines.map((domaine) => domaine.code)).toEqual([
      'moi',
      'organisation',
      'employes',
      'conges',
      'performance',
      'postes',
      'primes',
      'rapports',
      'administration',
      'securite',
    ]);
    // Un domaine vide ne s'affiche pas, et `plateforme` n'a rien à faire
    // dans l'écran d'une entreprise cliente (`HRP-022`).
    expect(vue.domaines.every((domaine) => domaine.permissions.length > 0)).toBe(true);
    expect(vue.domaines.some((domaine) => domaine.code === 'plateforme')).toBe(false);

    const admin = vue.roles.find((role) => role.code === ROLES.TENANT_ADMIN);
    expect(admin?.systeme).toBe(true);
    expect(admin?.porteeParDefaut).toBe('ENTREPRISE');
    expect(admin?.permissions).toContain(PERMISSION_IRREPARABLE);
    // La portée est portée par l'**attribution** : la matrice la dit une fois
    // par colonne, pas dans deux cents cellules.
    expect(admin?.porteesAutorisees.length).toBeGreaterThan(0);
  });

  it('dit combien de comptes actifs portent chaque rôle — CA-5', async () => {
    const admin = await roleDe(ROLES.TENANT_ADMIN);

    expect(admin.comptesActifs).toBe(1);
    expect(admin.attributions).toBe(1);
  });

  it('marque les permissions sensibles pour que l’écran avertisse — CA-3', async () => {
    const vue = await matrice();
    const employes = vue.domaines.find((domaine) => domaine.code === 'employes');
    const salaire = employes?.permissions.find(
      (permission) => permission.code === PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
    );
    const fiche = employes?.permissions.find(
      (permission) => permission.code === PERMISSIONS.EMPLOYES_FICHE_CONSULTER,
    );

    expect(salaire?.sensible).toBe(true);
    expect(fiche?.sensible).toBe(false);
  });

  it('ouvre la lecture à l’auditeur et la ferme au salarié', async () => {
    await matrice(cookieAuditeur);

    await request(app.getHttpServer())
      .get(url('/roles/matrice'))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  it('refuse l’écriture à qui ne fait que lire', async () => {
    const role = await dupliquer(ROLES.HR_MANAGER, 'rh_local', 'RH local');

    await modifier(role.id, { permissions: [] }, cookieAuditeur).expect(403);
  });

  // -------------------------------------------------------------------------
  // CA-2 — un rôle système se duplique, il ne s'édite pas
  // -------------------------------------------------------------------------

  it('refuse de modifier un rôle système et propose de le dupliquer — CA-2', async () => {
    const admin = await roleDe(ROLES.TENANT_ADMIN);

    const refus = await modifier(admin.id, { permissions: [] }).expect(409);

    expect(refus.body.details?.[0]).toMatchObject({
      rule: REFUS_ROLE_SYSTEME,
      params: { action: 'dupliquer' },
    });
    // Refusé, donc rien n'a bougé : un refus qui réécrirait à moitié serait
    // pire que le changement qu'on refuse.
    expect((await roleDe(ROLES.TENANT_ADMIN)).permissions).toEqual(admin.permissions);
  });

  it('ajuste le Responsable RH sur place, et un réalignement ne le défait pas', async () => {
    const origine = await roleDe(ROLES.HR_MANAGER);
    const retiree = PERMISSIONS.CONGES_DEMANDE_VALIDER;
    const realigner = () => runWithTenant(TENANT_A, () => roles.provisionSystemRoles());

    const ajuste = await modifier(origine.id, {
      permissions: origine.permissions.filter((code) => code !== retiree),
    }).expect(200);
    expect(ajuste.body).toMatchObject({ ajuste: true, systeme: true });

    await realigner();
    expect((await roleDe(ROLES.HR_MANAGER)).permissions).not.toContain(retiree);

    // Les droits d'origine rendus, le rôle suit de nouveau le catalogue.
    await modifier(origine.id, {
      permissions: [...origine.permissions],
      confirmerSensibles: [...origine.permissions],
    }).expect(200);
    const rendu = await roleDe(ROLES.HR_MANAGER);
    expect(rendu.ajuste).toBe(false);
    expect([...rendu.permissions].sort()).toEqual([...origine.permissions].sort());
  });

  it.each([ROLES.OWNER, ROLES.EMPLOYEE])('garde le rôle %s verrouillé', async (code) => {
    const role = await roleDe(code);
    await modifier(role.id, { permissions: [] }).expect(409);
  });

  it('refuse un nom de rôle déjà pris, aux accents et à la casse près', async () => {
    const source = await roleDe(ROLES.HR_MANAGER);
    await dupliquer(ROLES.HR_MANAGER, 'chargee_paie', 'Chargée de paie');

    const refus = await request(app.getHttpServer())
      .post(url(`/roles/${source.id}/dupliquer`))
      .set('Cookie', cookieAdmin)
      .send({ code: 'autre', libelle: 'chargee DE paie' })
      .expect(409);
    expect(refus.body.details?.[0]?.rule).toBe(REFUS_NOM_DE_ROLE);
  });

  it('duplique un rôle système en rôle personnalisé, permissions comprises — CA-2', async () => {
    const source = await roleDe(ROLES.HR_MANAGER);
    const copie = await dupliquer(ROLES.HR_MANAGER, 'rh_local', 'RH local');

    expect(copie.systeme).toBe(false);
    expect(copie.permissions).toEqual(source.permissions);
    expect(copie.porteeParDefaut).toBe(source.porteeParDefaut);
    expect(copie.comptesActifs).toBe(0);
  });

  it('refuse un code de rôle déjà pris', async () => {
    await dupliquer(ROLES.HR_MANAGER, 'rh_local', 'RH local');
    const source = await roleDe(ROLES.HR_MANAGER);

    await request(app.getHttpServer())
      .post(url(`/roles/${source.id}/dupliquer`))
      .set('Cookie', cookieAdmin)
      .send({ code: 'rh_local', libelle: 'Doublon' })
      .expect(409);
  });

  // -------------------------------------------------------------------------
  // CA-3 — les permissions sensibles se confirment
  // -------------------------------------------------------------------------

  it('refuse d’accorder une permission sensible sans la nommer — CA-3', async () => {
    const role = await dupliquer(ROLES.EMPLOYEE, 'employe_plus', 'Employé étendu');

    const refus = await modifier(role.id, {
      permissions: [...role.permissions, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER],
    }).expect(422);

    expect(refus.body.details?.[0]).toMatchObject({
      field: 'confirmerSensibles',
      rule: REFUS_SENSIBLES_NON_CONFIRMEES,
    });
    expect((await roleDe('employe_plus')).permissions).not.toContain(
      PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
    );
  });

  it('l’accorde quand elle est nommée — CA-3', async () => {
    const role = await dupliquer(ROLES.EMPLOYEE, 'employe_plus', 'Employé étendu');

    await modifier(role.id, {
      permissions: [...role.permissions, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER],
      confirmerSensibles: [PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER],
    }).expect(200);

    expect((await roleDe('employe_plus')).permissions).toContain(
      PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
    );
  });

  /*
   * Retirer une sensible ne se confirme pas : refermer une porte ne met
   * personne en danger, et une confirmation demandée des deux côtés est une
   * case qu'on coche sans lire.
   */
  it('ne réclame aucune confirmation pour retirer une sensible — CA-3', async () => {
    const role = await dupliquer(ROLES.HR_MANAGER, 'rh_local', 'RH local');
    const sans = role.permissions.filter((code) => code !== PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);

    await modifier(role.id, { permissions: sans }).expect(200);
  });

  // -------------------------------------------------------------------------
  // CA-4 — l'entreprise reste administrable
  // -------------------------------------------------------------------------

  it('refuse de retirer la dernière capacité de configurer les rôles — CA-4', async () => {
    // Le rôle système étant inéditable, le cas se construit comme en vrai :
    // un rôle personnalisé qui porte la clé, et qui est le seul à la porter.
    const copie = await dupliquer(ROLES.TENANT_ADMIN, 'admin_local', 'Admin local');
    await runWithTenant(TENANT_A, () => attributions.assignSystemRole(administrateur, copie.code));
    await runWithoutTenant('amorçage (test)', () =>
      prisma.db.roleAssignment.deleteMany({
        where: { userId: administrateur, role: { isSystem: true } },
      }),
    );

    const refus = await modifier(copie.id, {
      permissions: copie.permissions.filter((code) => code !== PERMISSION_IRREPARABLE),
    }).expect(409);

    expect(refus.body.details?.[0]?.rule).toBe(GARDE_DERNIER_CONFIGURATEUR);
    expect((await roleDe('admin_local')).permissions).toContain(PERMISSION_IRREPARABLE);
  });

  /*
   * L'invariant porte sur la **population**, pas sur l'acteur : un rôle que
   * personne n'occupe ne rouvre rien, et le compter ferait passer pour
   * administrable une entreprise qui ne l'est plus (`HRP-024`).
   */
  it('ne compte pas un rôle que personne ne porte — CA-4', async () => {
    const copie = await dupliquer(ROLES.TENANT_ADMIN, 'admin_local', 'Admin local');
    await runWithTenant(TENANT_A, () => attributions.assignSystemRole(administrateur, copie.code));
    await runWithoutTenant('amorçage (test)', () =>
      prisma.db.roleAssignment.deleteMany({
        where: { userId: administrateur, role: { isSystem: true } },
      }),
    );
    // Un second rôle qui porte la clé, mais que personne n'occupe.
    await dupliquer(ROLES.TENANT_ADMIN, 'admin_vide', 'Admin sans titulaire');

    await modifier(copie.id, {
      permissions: copie.permissions.filter((code) => code !== PERMISSION_IRREPARABLE),
    }).expect(409);
  });

  // -------------------------------------------------------------------------
  // CA-5 — l'aperçu
  // -------------------------------------------------------------------------

  it('annonce l’impact sans rien écrire — CA-5', async () => {
    const role = await dupliquer(ROLES.EMPLOYEE, 'employe_plus', 'Employé étendu');

    const reponse = await request(app.getHttpServer())
      .post(url(`/roles/${role.id}/permissions/apercu`))
      .set('Cookie', cookieAdmin)
      .send({
        permissions: [...role.permissions, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER],
      })
      .expect(200);

    const apercu = reponse.body as ApercuMatrice;
    expect(apercu.ajoutees.map((ligne) => ligne.code)).toEqual([
      PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
    ]);
    expect(apercu.retirees).toEqual([]);
    expect(apercu.aConfirmer).toEqual([PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER]);
    expect(apercu.verrouillerait).toBe(false);
    expect(apercu.comptesConcernes).toBe(0);

    // Il n'écrit rien : c'est le point d'un aperçu.
    expect((await roleDe('employe_plus')).permissions).toEqual(role.permissions);
  });

  it('annonce le verrouillage avant qu’on l’enregistre — CA-5', async () => {
    const copie = await dupliquer(ROLES.TENANT_ADMIN, 'admin_local', 'Admin local');
    await runWithTenant(TENANT_A, () => attributions.assignSystemRole(administrateur, copie.code));
    await runWithoutTenant('amorçage (test)', () =>
      prisma.db.roleAssignment.deleteMany({
        where: { userId: administrateur, role: { isSystem: true } },
      }),
    );

    const reponse = await request(app.getHttpServer())
      .post(url(`/roles/${copie.id}/permissions/apercu`))
      .set('Cookie', cookieAdmin)
      .send({ permissions: [] })
      .expect(200);

    expect((reponse.body as ApercuMatrice).verrouillerait).toBe(true);
  });

  // -------------------------------------------------------------------------
  // CA-6 — l'effet est immédiat
  // -------------------------------------------------------------------------

  /*
   * `CA-6` n'est pas un mécanisme, c'est une conséquence : les droits sont
   * recalculés à chaque requête (`HRP-024`). Ce test le fige, parce que
   * c'est précisément le genre de propriété qu'un cache ajouté plus tard
   * casserait sans que rien d'autre ne le dise (`HRP-096`).
   */
  it('prend effet à la requête suivante, sans reconnexion — CA-6', async () => {
    const copie = await dupliquer(ROLES.EMPLOYEE, 'employe_plus', 'Employé étendu');
    const compte = await auth.createUser({
      tenantId: TENANT_A,
      email: 'etendu@a.tn',
      password: MOT_DE_PASSE,
    });
    await runWithTenant(TENANT_A, () => attributions.assignSystemRole(compte.id, copie.code));
    const cookie = `hrp_session=${(await auth.ouvrirSession(compte.id)).token}`;

    // La même session, avant et après : aucun jeton n'est renouvelé.
    await request(app.getHttpServer()).get(url('/roles/matrice')).set('Cookie', cookie).expect(403);

    await modifier(copie.id, {
      permissions: [...copie.permissions, PERMISSIONS.ADMINISTRATION_ROLE_CONSULTER],
    }).expect(200);

    await request(app.getHttpServer()).get(url('/roles/matrice')).set('Cookie', cookie).expect(200);
  });

  // -------------------------------------------------------------------------
  // CA-7 — l'audit
  // -------------------------------------------------------------------------

  it('consigne le rôle, la portée, l’avant et l’après — CA-7', async () => {
    const role = await dupliquer(ROLES.EMPLOYEE, 'employe_plus', 'Employé étendu');

    await modifier(role.id, {
      permissions: [...role.permissions, PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER],
      confirmerSensibles: [PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER],
    }).expect(200);

    const entrees = await runWithTenant(TENANT_A, () =>
      prisma.db.journalAudit.findMany({
        where: { resourceType: AUDIT_RESOURCES.ROLE, action: AUDIT_ACTIONS.MODIFIER },
      }),
    );

    expect(entrees).toHaveLength(1);
    const apres = entrees[0]?.after as Record<string, unknown>;
    expect(apres.code).toBe('employe_plus');
    expect(apres.portee).toBeDefined();
    expect(String(apres.ajoutees)).toContain(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);
    expect(String(apres.sensiblesAccordees)).toContain(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER);
  });

  /*
   * Rien n'a changé : rien à consigner. Une ligne « modifié » sans différence
   * ferait croire à un geste qui n'a pas eu lieu (`HRP-039`).
   */
  it('ne consigne rien quand rien n’a changé — CA-7', async () => {
    const role = await dupliquer(ROLES.EMPLOYEE, 'employe_plus', 'Employé étendu');

    await modifier(role.id, { permissions: role.permissions }).expect(200);

    const entrees = await runWithTenant(TENANT_A, () =>
      prisma.db.journalAudit.count({
        where: { resourceType: AUDIT_RESOURCES.ROLE, action: AUDIT_ACTIONS.MODIFIER },
      }),
    );
    expect(entrees).toBe(0);
  });

  // -------------------------------------------------------------------------
  // CA-8 — un rôle attribué ne se supprime pas
  // -------------------------------------------------------------------------

  it('refuse de supprimer un rôle encore attribué — CA-8', async () => {
    const copie = await dupliquer(ROLES.EMPLOYEE, 'employe_plus', 'Employé étendu');
    await runWithTenant(TENANT_A, () => attributions.assignSystemRole(administrateur, copie.code));

    await request(app.getHttpServer())
      .delete(url(`/roles/${copie.id}`))
      .set('Cookie', cookieAdmin)
      .expect(409);
  });

  it('supprime un rôle personnalisé que personne ne porte — CA-8', async () => {
    const copie = await dupliquer(ROLES.EMPLOYEE, 'employe_plus', 'Employé étendu');

    await request(app.getHttpServer())
      .delete(url(`/roles/${copie.id}`))
      .set('Cookie', cookieAdmin)
      .expect(204);

    expect((await matrice()).roles.some((role) => role.code === 'employe_plus')).toBe(false);
  });

  it('refuse de supprimer un rôle système — CA-2', async () => {
    const admin = await roleDe(ROLES.TENANT_ADMIN);

    await request(app.getHttpServer())
      .delete(url(`/roles/${admin.id}`))
      .set('Cookie', cookieAdmin)
      .expect(409);
  });

  // -------------------------------------------------------------------------
  // Isolation et cloisonnement
  // -------------------------------------------------------------------------

  it('ne montre que les rôles de son entreprise', async () => {
    const vue = await matrice();
    const codes = vue.roles.map((role) => role.code);

    expect(new Set(codes).size).toBe(codes.length);
  });

  it('répond 404 sur un rôle d’une autre entreprise — HRP-011', async () => {
    const etranger = await runWithTenant(TENANT_B, () =>
      prisma.db.role.findFirst({ where: { code: ROLES.EMPLOYEE }, select: { id: true } }),
    );

    await modifier(etranger?.id ?? '00000000-0000-4000-8000-000000000000', {
      permissions: [],
    }).expect(404);
  });
});
