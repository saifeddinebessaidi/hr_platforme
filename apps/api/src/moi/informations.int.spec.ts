import { Test } from '@nestjs/testing';
import {
  MOTIFS_LECTURE_SEULE,
  PERMISSIONS,
  ROLES,
  SCOPES,
  type EmployeFiche,
  type MesInformations,
  type SectionMesInformations,
} from '@hrp/shared';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { PermissionCatalogService } from '../authz/permission-catalog.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { RolesService } from '../authz/roles.service';
import { API_PREFIX } from '../common/api.constants';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { runWithTenant } from '../common/tenant/tenant-context';
import { ChampsService } from '../organisation/champs.service';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants, viderLeJournalDAudit } from '../../test/db';

/**
 * Mes informations — `EMP-ESP-002` (HRP-070, `EXI-ESP-02`, `RG-EMP-04`,
 * `TST-002`).
 *
 * Le test central est `TST-002`, et il ne porte pas sur le formulaire : une
 * requête directe modifiant le poste doit être **refusée par le serveur**,
 * consignée, et ne rien avoir changé. Tout le reste de ce fichier décrit
 * l'écran ; celui-là décrit la seule chose qui protège.
 */
describe('Mes informations — EMP-ESP-002', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let attributions: RoleAssignmentService;
  let champs: ChampsService;

  const MOT_DE_PASSE = 'mot-de-passe-de-test-valide';
  const url = (chemin: string) => `/${API_PREFIX}${chemin}`;

  let cookieSalarie = '';
  let cookieRh = '';
  let cookieAise = '';
  let compteSalarie = '';
  let dossierSalarie = '';
  let champTshirt = '';

  /** Ce qu'une entreprise ouvre couramment à ses salariés (`CA-1`). */
  const OUVERTS = [
    'telephone',
    'adresse',
    'codePostal',
    'ville',
    'contactUrgenceNom',
    'contactUrgenceLien',
    'contactUrgenceTelephone',
  ];

  const cookie = async (userId: string): Promise<string> =>
    `hrp_session=${(await auth.ouvrirSession(userId)).token}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.init();

    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    attributions = module.get(RoleAssignmentService);
    champs = module.get(ChampsService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
    await module.get(PermissionCatalogService).synchronize();
    await runWithTenant(TENANT_A, () => module.get(RolesService).provisionSystemRoles());

    const creer = async (email: string) =>
      (await auth.createUser({ tenantId: TENANT_A, email, password: MOT_DE_PASSE })).id;

    compteSalarie = await creer('salarie@a.tn');
    const compteRh = await creer('rh@a.tn');
    const compteAise = await creer('aise@a.tn');

    await runWithTenant(TENANT_A, async () => {
      await attributions.assignSystemRole(compteSalarie, ROLES.EMPLOYEE);
      await attributions.assignSystemRole(compteRh, ROLES.HR_MANAGER);
      await attributions.assignSystemRole(compteAise, ROLES.EMPLOYEE);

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
        data: { tenantId: TENANT_A, code: 'PROD', name: 'Produit' },
        select: { id: true },
      });

      const dossier = async (matricule: string, userId: string) =>
        (
          await prisma.db.employee.create({
            data: {
              tenantId: TENANT_A,
              employeeNumber: matricule,
              firstName: 'Témoin',
              lastName: matricule,
              workEmail: `${matricule.toLowerCase()}@a.tn`,
              jobTitle: 'Ingénieure',
              siteId: site.id,
              departmentId: departement.id,
              status: 'ACTIVE' as never,
              hireDate: new Date('2020-01-01T00:00:00.000Z'),
              userId,
            },
            select: { id: true },
          })
        ).id;

      dossierSalarie = await dossier('A-001', compteSalarie);
      const dossierAise = await dossier('A-002', compteAise);

      await prisma.db.employeeSalary.create({
        data: {
          tenantId: TENANT_A,
          employeeId: dossierAise,
          amount: '4200.00',
          currency: 'TND',
          effectiveFrom: new Date('2020-01-01T00:00:00.000Z'),
        },
      });

      // Deux champs déclarés : l'un ouvert à l'employé, l'autre non (`CA-5`).
      champTshirt = (
        await champs.creerChamp({
          code: 'TAILLE_TSHIRT',
          libelle: 'Taille de t-shirt',
          type: 'LIST',
          obligatoire: false,
          sensible: false,
          modifiableParEmploye: true,
          valeursPossibles: ['S', 'M', 'L'],
          ordre: 0,
        })
      ).id;
      await champs.creerChamp({
        code: 'NIVEAU_HABILITATION',
        libelle: 'Niveau d’habilitation',
        type: 'TEXT',
        obligatoire: false,
        sensible: false,
        modifiableParEmploye: false,
        ordre: 1,
      });

      await champs.definirChampsModifiables(OUVERTS);

      /*
       * `CA-7` — « si la politique de l'entreprise l'autorise ».
       *
       * Aucun rôle système ne porte `employes.salaire.consulter` (`HRP-018`,
       * moindre privilège) : la politique qui l'autorise est donc, par
       * construction, un **rôle personnalisé** (`HRP-098`). C'est lui qu'il
       * faut éprouver, et non une permission que personne ne détient.
       */
      const role = await prisma.db.role.create({
        data: {
          tenantId: TENANT_A,
          code: 'salaire-visible',
          label: 'Salarié voyant son salaire',
          isSystem: false,
          allowedScopes: [SCOPES.PROPRE],
          defaultScope: SCOPES.PROPRE,
        },
        select: { id: true },
      });
      await prisma.db.rolePermission.create({
        data: {
          tenantId: TENANT_A,
          roleId: role.id,
          permissionCode: PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER,
        },
      });
      await attributions.assign({ userId: compteAise, roleId: role.id, scope: SCOPES.PROPRE });
    });

    cookieSalarie = await cookie(compteSalarie);
    cookieRh = await cookie(compteRh);
    cookieAise = await cookie(compteAise);
  });

  afterAll(async () => {
    await viderLeJournalDAudit(prisma);
    await resetDatabase(prisma);
    await app.close();
  });

  const lire = async (cookieAppelant = cookieSalarie): Promise<MesInformations<EmployeFiche>> =>
    (
      await request(app.getHttpServer())
        .get(url('/moi/informations'))
        .set('Cookie', cookieAppelant)
        .expect(200)
    ).body as MesInformations<EmployeFiche>;

  const ecrire = async (
    corps: Record<string, unknown>,
    attendu = 200,
    cookieAppelant = cookieSalarie,
  ) =>
    request(app.getHttpServer())
      .patch(url('/moi/informations'))
      .set('Cookie', cookieAppelant)
      .send(corps)
      .expect(attendu);

  const champDe = (sections: readonly SectionMesInformations[], cle: string) => {
    const trouve = sections.flatMap((section) => section.champs).find((c) => c.cle === cle);
    if (!trouve) throw new Error(`champ absent : ${cle}`);
    return trouve;
  };

  // -------------------------------------------------------------------------
  // CA-1, CA-3 — ce qui s'ouvre, ce qui ne s'ouvre pas, et pourquoi
  // -------------------------------------------------------------------------

  it('ouvre les coordonnées et ferme la place dans l’entreprise — CA-1', async () => {
    const { sections } = await lire();

    for (const cle of OUVERTS) {
      expect(champDe(sections, cle).modifiable).toBe(true);
    }
    for (const cle of ['poste', 'manager', 'departement', 'grade', 'statut']) {
      expect(champDe(sections, cle).modifiable).toBe(false);
    }
  });

  it('dit pourquoi un champ est en lecture seule — CA-3', async () => {
    const { sections } = await lire();

    // Réservé par la documentation produit : aucune configuration ne l'ouvre.
    expect(champDe(sections, 'poste').motif).toBe(MOTIFS_LECTURE_SEULE.RESERVE_RH);
    // Ouvrable, mais cette entreprise ne l'a pas ouvert.
    expect(champDe(sections, 'telephonePersonnel').motif).toBe(MOTIFS_LECTURE_SEULE.NON_OUVERT);
  });

  it('montre l’ensemble du dossier, coordonnées comprises — EXI-ESP-02', async () => {
    const { employe, rattachements } = await lire();

    // Les rattachements arrivent en **libellés** : un identifiant affiché à
    // son titulaire ne lui apprendrait rien.
    expect(rattachements).toEqual({
      departement: 'Produit',
      site: 'Tunis',
      grade: null,
      manager: null,
    });

    // Sur **son propre** dossier, l'employé lit ses coordonnées : c'est la
    // relation qui autorise, pas `employes.coordonnees.consulter`, qui règle
    // la lecture du dossier d'autrui (`HRP-040`).
    expect(employe.coordonneesLisibles).toBe(true);
    expect(employe.matricule).toBe('A-001');
    expect(employe.poste).toBe('Ingénieure');
  });

  // -------------------------------------------------------------------------
  // CA-2 — TST-002, le cœur du ticket
  // -------------------------------------------------------------------------

  it('refuse une requête directe modifiant le poste — CA-2, TST-002', async () => {
    await viderLeJournalDAudit(prisma);

    const reponse = await ecrire({ poste: 'Directeur général' }, 403);
    expect(reponse.body).toMatchObject({
      code: 'FORBIDDEN',
      details: [{ field: 'poste', rule: 'champ-reserve-rh' }],
    });

    // Rien n'a bougé.
    const { employe } = await lire();
    expect(employe.poste).toBe('Ingénieure');

    // Et la tentative est consignée, en nommant le champ tenté.
    const refus = await runWithTenant(TENANT_A, () =>
      prisma.db.journalAudit.findFirst({
        where: { resourceType: AUDIT_RESOURCES.EMPLOYE, action: AUDIT_ACTIONS.ACCES_REFUSE },
        orderBy: { occurredAt: 'desc' },
      }),
    );
    expect(refus).not.toBeNull();
    expect((refus?.after as { champs?: string[] } | null)?.champs).toEqual(['poste']);
  });

  it('refuse aussi un champ personnalisé que l’entreprise n’a pas ouvert — CA-2', async () => {
    await ecrire({ champsPersonnalises: { NIVEAU_HABILITATION: 'secret' } }, 403);
  });

  it('refuse un identifiant d’employé dans le corps — RG-SEC-02', async () => {
    await ecrire({ employeId: dossierSalarie, telephone: '+216 20 000 001' }, 403);
  });

  // -------------------------------------------------------------------------
  // CA-4, CA-6 — l'enregistrement
  // -------------------------------------------------------------------------

  it('enregistre un téléphone et consigne l’avant / après — CA-4', async () => {
    await viderLeJournalDAudit(prisma);
    await ecrire({ telephone: '+216 20 123 456' });

    const entree = await runWithTenant(TENANT_A, () =>
      prisma.db.journalAudit.findFirst({
        where: { resourceType: AUDIT_RESOURCES.EMPLOYE, action: AUDIT_ACTIONS.MODIFIER },
        orderBy: { occurredAt: 'desc' },
      }),
    );

    expect((entree?.after as { telephone?: string } | null)?.telephone).toBe('+216 20 123 456');
    expect(entree?.before).toHaveProperty('telephone');
    // L'acteur est l'employé lui-même : c'est lui qui a fait la requête.
    expect(entree?.actorUserId).toBe(compteSalarie);
  });

  it('rend la vue complète, sans second appel', async () => {
    const corps = (await ecrire({ ville: 'Sfax' })).body as MesInformations<EmployeFiche>;

    expect(corps.employe.ville).toBe('Sfax');
    expect(corps.sections.length).toBeGreaterThan(0);
  });

  it('est immédiatement visible des RH — CA-6', async () => {
    await ecrire({ contactUrgenceNom: 'Amine Jaziri', contactUrgenceTelephone: '+216 55 000 000' });

    const fiche = (
      await request(app.getHttpServer())
        .get(url(`/employes/${dossierSalarie}`))
        .set('Cookie', cookieRh)
        .expect(200)
    ).body as { employe: EmployeFiche };

    expect(fiche.employe.contactUrgenceNom).toBe('Amine Jaziri');
  });

  // -------------------------------------------------------------------------
  // CA-5 — les champs personnalisés
  // -------------------------------------------------------------------------

  it('valide une valeur de champ personnalisé selon son type — CA-5', async () => {
    await ecrire({ champsPersonnalises: { TAILLE_TSHIRT: 'M' } });
    const { employe } = await lire();
    expect(employe.champsPersonnalises['TAILLE_TSHIRT']).toBe('M');

    // Hors de la liste déclarée : refusé — et c'est un 422, la valeur étant
    // mal formée et non le champ interdit.
    await ecrire({ champsPersonnalises: { TAILLE_TSHIRT: 'XXL' } }, 422);

    // La valeur précédente n'a pas bougé.
    const apres = await lire();
    expect(apres.employe.champsPersonnalises['TAILLE_TSHIRT']).toBe('M');
  });

  it('porte le type et les valeurs admises dans le formulaire — CA-5', async () => {
    const { sections } = await lire();
    const champ = champDe(sections, 'TAILLE_TSHIRT');

    expect(champ).toMatchObject({
      modifiable: true,
      type: 'LIST',
      valeursPossibles: ['S', 'M', 'L'],
      libelle: 'Taille de t-shirt',
    });
    expect(champTshirt).toBeTruthy();
  });

  // -------------------------------------------------------------------------
  // CA-7 — le salaire
  // -------------------------------------------------------------------------

  it('ne fait jamais voyager le salaire avec la fiche — CA-7', async () => {
    const { employe } = await lire();
    expect(employe).not.toHaveProperty('salaire');

    const aise = await lire(cookieAise);
    // Même pour qui a le droit de le lire : il se demande, il ne s'obtient
    // pas par un appel écrit pour autre chose (`HRP-039`).
    expect(aise.employe).not.toHaveProperty('salaire');
  });

  it('refuse `/moi/salaire` à qui la politique ne l’autorise pas — CA-7', async () => {
    await request(app.getHttpServer())
      .get(url('/moi/salaire'))
      .set('Cookie', cookieSalarie)
      .expect(403);
  });

  it('le rend à qui la politique l’autorise — CA-7', async () => {
    const reponse = await request(app.getHttpServer())
      .get(url('/moi/salaire'))
      .set('Cookie', cookieAise)
      .expect(200);

    expect((reponse.body as { salaire: { montant: string } | null }).salaire?.montant).toBe(
      '4200.00',
    );
  });
});
