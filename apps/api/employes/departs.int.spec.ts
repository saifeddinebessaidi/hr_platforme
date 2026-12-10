import { ERROR_CODES, REFUS_EMPLOYE, type EmployeFiche } from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { SessionService } from '../auth/session.service';
import { AbonnementService } from '../console/abonnement.service';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { StructureService } from '../organisation/structure.service';
import { DesactivationService } from '../users/desactivation.service';
import { DepartsWorker } from './departs.worker';
import { ChampsService } from '../organisation/champs.service';
import { HistoriqueService } from './historique.service';
import { NotificationService } from '../notifications/notification.service';
import { MailService } from '../mail/mail.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { ChecklistService } from './checklist.service';
import { EvenementsDossierService } from './evenements';
import { EmployesService } from './employes.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  viderLHistorique,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Lien compte ↔ employé, et désactivation au départ (HRP-038, `RG-EMP-03`,
 * `TST-028`).
 *
 * Ce qui s'éprouve ici ne s'éprouve nulle part ailleurs : qu'un départ saisi
 * **à l'avance** laisse l'accès ouvert jusqu'au jour dit, qu'il le ferme
 * **ce jour-là** par le chemin unique de `HRP-025`, que trois jours d'arrêt
 * se rattrapent en une passe, et que personne n'est réaffecté dans le dos des
 * RH.
 */
describe('Départs et comptes — intégration', () => {
  const prisma = new PrismaService();
  const audit = new AuditService(prisma);
  const sessions = new SessionService(prisma);
  const abonnement = new AbonnementService(prisma, sessions, audit);
  const champs = new ChampsService(prisma, audit);
  const historique = new HistoriqueService(prisma);
  const checklists = new ChecklistService(
    prisma,
    audit,
    new NotificationService(prisma, new RoleAssignmentService(prisma), new MailService(prisma)),
  );
  const employes = new EmployesService(
    prisma,
    audit,
    abonnement,
    champs,
    historique,
    checklists,
    new EvenementsDossierService(),
  );
  const structure = new StructureService(prisma, audit);
  const desactivations = new DesactivationService(prisma, sessions);
  const worker = new DepartsWorker(
    prisma,
    audit,
    desactivations,
    employes,
    checklists,
    new EvenementsDossierService(),
  );

  const chezA = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_A, action);
  const chezB = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_B, action);

  const LE_15 = new Date('2026-06-15T09:00:00.000Z');
  const LE_18 = new Date('2026-06-18T09:00:00.000Z');
  /**
   * Comptes créés directement en base plutôt que par `AuthService` : ce qui
   * s'éprouve ici est le **cycle de vie** d'un compte, pas sa création, et
   * monter le service d'authentification et ses quatre dépendances ferait
   * dépendre cette suite d'un domaine qu'elle ne teste pas.
   */
  const creerCompte = (email: string, tenantId = TENANT_A) =>
    runWithoutTenant('création de compte (test)', () =>
      prisma.db.user.create({
        data: { tenantId, email, passwordHash: 'argon2-factice-pour-les-tests', status: 'ACTIVE' },
        select: { id: true },
      }),
    );

  let siteA = '';
  let departementA = '';

  const creerDossier = (surcharge: Record<string, unknown> = {}) =>
    employes.creer({
      matricule: 'e-001',
      prenom: 'Amina',
      nom: 'Ben Salah',
      emailPro: 'amina@a.tn',
      poste: 'Développeuse',
      departementId: departementA,
      siteId: siteA,
      dateEmbauche: '2026-01-01',
      ...surcharge,
    } as Parameters<typeof employes.creer>[0]);

  /** Un dossier, son compte, et une session ouverte. */
  const avecCompte = async (
    surcharge: Record<string, unknown> = {},
    email = 'amina@compte.tn',
  ): Promise<{ employe: EmployeFiche; userId: string; token: string }> => {
    const compte = await creerCompte(email);
    const employe = await creerDossier(surcharge);
    await employes.lierCompte(employe.id, compte.id);
    const { token } = await sessions.issue(compte.id);
    return { employe, userId: compte.id, token };
  };

  const partirLe = (id: string, date: string) =>
    employes.changerStatut(id, { statut: 'NOTICE', dateSortie: date });

  const journalDe = (resourceType: string) =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({ where: { resourceType }, orderBy: { occurredAt: 'asc' } }),
    );

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);
  });

  beforeEach(async () => {
    await viderLHistorique(prisma);
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.employeeSalary.deleteMany({});
      await prisma.db.department.updateMany({ where: {}, data: { managerEmployeeId: null } });
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null, userId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.session.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
    await runWithoutTenant('réamorçage (test)', () => prisma.db.user.deleteMany({}));

    await chezA(async () => {
      const site = await structure.creerSite({
        code: 'tunis',
        nom: 'Siège',
        pays: 'TN',
        ville: 'Tunis',
        fuseau: 'Africa/Tunis',
      });
      const departement = await structure.creerDepartement({ code: 'tech', nom: 'Technique' });
      siteA = site.id;
      departementA = departement.id;
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy?.();
  });

  // -------------------------------------------------------------------------
  // CA-1 — la fiche montre son compte
  // -------------------------------------------------------------------------

  describe('CA-1 — lien compte ↔ dossier', () => {
    it('rend le compte lié et son statut', async () => {
      const { employe, userId } = await chezA(() => avecCompte());

      const avecLien = await chezA(() => employes.lireAvecCompte(employe.id));
      expect(avecLien.compte).toMatchObject({ id: userId, email: 'amina@compte.tn' });
      expect(avecLien.employe.userId).toBe(userId);
    });

    it('rend `null` quand aucun compte n’est rattaché — un cas normal', async () => {
      const employe = await chezA(() => creerDossier());

      const avecLien = await chezA(() => employes.lireAvecCompte(employe.id));
      expect(avecLien.compte).toBeNull();
    });

    it('refuse de rattacher un compte déjà pris par un autre dossier', async () => {
      const { userId } = await chezA(() => avecCompte());
      const autre = await chezA(() => creerDossier({ matricule: 'e-002', emailPro: 'autre@a.tn' }));

      await expect(chezA(() => employes.lierCompte(autre.id, userId))).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [{ field: 'userId', rule: REFUS_EMPLOYE.COMPTE_DEJA_LIE }],
      });
    });

    it('refuse un compte d’une autre entreprise — 404, puis la base', async () => {
      const etranger = await creerCompte('b@b.tn', TENANT_B);
      const employe = await chezA(() => creerDossier());

      await expect(chezA(() => employes.lierCompte(employe.id, etranger.id))).rejects.toMatchObject(
        { code: ERROR_CODES.NOT_FOUND },
      );

      // Le déclencheur refuse ce que l'application ne pouvait déjà pas faire :
      // un tel lien donnerait au titulaire la portée `PROPRE` sur un dossier
      // qui n'est pas le sien.
      await expect(
        runWithoutTenant('écriture directe (test)', () =>
          prisma.db.$executeRawUnsafe(
            'UPDATE "employee" SET "user_id" = $1::uuid WHERE "id" = $2::uuid',
            etranger.id,
            employe.id,
          ),
        ),
      ).rejects.toThrow();
    });

    it('délie sans rien supprimer', async () => {
      const { employe, userId } = await chezA(() => avecCompte());

      const delie = await chezA(() => employes.delierCompte(employe.id));
      expect(delie.compte).toBeNull();

      // Ni le compte ni le dossier n'ont disparu.
      await expect(chezA(() => employes.lire(employe.id))).resolves.toMatchObject({
        userId: null,
      });
      await expect(
        runWithoutTenant('lecture (test)', () =>
          prisma.db.user.findUnique({ where: { id: userId }, select: { status: true } }),
        ),
      ).resolves.toMatchObject({ status: 'ACTIVE' });
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — un départ futur ne coupe rien
  // -------------------------------------------------------------------------

  describe('CA-3 — un départ saisi à l’avance laisse l’accès ouvert', () => {
    it('ne touche ni le statut ni le compte avant la date', async () => {
      const { employe, userId } = await chezA(() => avecCompte());
      await chezA(() => partirLe(employe.id, '2026-06-30'));

      const rapport = await worker.traiterLesDepartsEchus(LE_15);
      expect(rapport.traites).toBe(0);

      await expect(chezA(() => employes.lire(employe.id))).resolves.toMatchObject({
        statut: 'NOTICE',
        dateSortie: '2026-06-30',
      });
      await expect(
        runWithoutTenant('lecture (test)', () =>
          prisma.db.user.findUnique({ where: { id: userId }, select: { status: true } }),
        ),
      ).resolves.toMatchObject({ status: 'ACTIVE' });
    });

    it('laisse la session ouverte jusqu’au jour dit', async () => {
      const { employe, token } = await chezA(() => avecCompte());
      await chezA(() => partirLe(employe.id, '2026-06-30'));
      await worker.traiterLesDepartsEchus(LE_15);

      await expect(sessions.validate(token, LE_15)).resolves.not.toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 / TST-028 — le jour du départ
  // -------------------------------------------------------------------------

  describe('CA-2 (TST-028) — le jour du départ', () => {
    it('passe à parti, désactive le compte et révoque les sessions', async () => {
      const { employe, userId, token } = await chezA(() => avecCompte());
      await chezA(() => partirLe(employe.id, '2026-06-15'));

      const rapport = await worker.traiterLesDepartsEchus(LE_15);

      expect(rapport).toMatchObject({ traites: 1, comptesCoupes: 1 });
      await expect(chezA(() => employes.lire(employe.id))).resolves.toMatchObject({
        statut: 'LEFT',
      });
      await expect(
        runWithoutTenant('lecture (test)', () =>
          prisma.db.user.findUnique({ where: { id: userId }, select: { status: true } }),
        ),
      ).resolves.toMatchObject({ status: 'DISABLED' });
      await expect(sessions.validate(token, LE_15)).resolves.toBeNull();
    });

    it('le masque de l’annuaire par défaut', async () => {
      const { employe } = await chezA(() => avecCompte());
      await chezA(() => partirLe(employe.id, '2026-06-15'));
      await worker.traiterLesDepartsEchus(LE_15);

      await expect(chezA(() => employes.lister())).resolves.toEqual([]);
      await expect(chezA(() => employes.lister({ inclurePartis: true }))).resolves.toHaveLength(1);
    });

    it('consigne le changement sans attribuer le geste à personne', async () => {
      const { employe } = await chezA(() => avecCompte());
      await chezA(() => partirLe(employe.id, '2026-06-15'));
      await worker.traiterLesDepartsEchus(LE_15);

      const entrees = (await journalDe(AUDIT_RESOURCES.EMPLOYE)).filter(
        (entree) => entree.action === AUDIT_ACTIONS.CHANGER_STATUT,
      );
      const automatique = entrees.at(-1);

      expect(automatique?.after).toMatchObject({ statut: 'LEFT', compteDesactive: true });
      // Aucun acteur : le départ était déjà décidé, personne ne l'applique.
      // Y mettre le dernier utilisateur passé lui attribuerait un geste qu'il
      // n'a pas fait.
      expect(automatique?.actorUserId).toBeNull();
      expect(automatique?.reason).toBe('tâche quotidienne des départs');
      expect(automatique?.tenantId).toBe(TENANT_A);
    });

    it('consigne aussi le constat de la coupure, côté compte', async () => {
      const { employe } = await chezA(() => avecCompte());
      await chezA(() => partirLe(employe.id, '2026-06-15'));
      await worker.traiterLesDepartsEchus(LE_15);

      const constat = (await journalDe(AUDIT_RESOURCES.COMPTE)).find(
        (entree) => entree.action === AUDIT_ACTIONS.ACCES_REFUSE,
      );
      expect(constat?.after).toMatchObject({ sessionsFermees: 1, employeId: employe.id });
      expect(constat?.reason).toBe('départ échu');
    });

    it('traite un dossier sans compte, sans se plaindre', async () => {
      const employe = await chezA(() => creerDossier());
      await chezA(() => partirLe(employe.id, '2026-06-15'));

      const rapport = await worker.traiterLesDepartsEchus(LE_15);
      expect(rapport).toMatchObject({ traites: 1, comptesCoupes: 0 });
    });

    it('est idempotente : un second passage ne retraite rien', async () => {
      const { employe } = await chezA(() => avecCompte());
      await chezA(() => partirLe(employe.id, '2026-06-15'));

      await worker.traiterLesDepartsEchus(LE_15);
      const second = await worker.traiterLesDepartsEchus(LE_15);

      expect(second.traites).toBe(0);
      // Et le journal ne porte qu'un seul départ automatique.
      const automatiques = (await journalDe(AUDIT_RESOURCES.EMPLOYE)).filter(
        (entree) => entree.reason === 'tâche quotidienne des départs',
      );
      expect(automatiques).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — rattrapage
  // -------------------------------------------------------------------------

  describe('CA-4 — rattrapage des exécutions manquées', () => {
    it('traite trois jours de départs en une passe', async () => {
      for (const [rang, jour] of ['2026-06-15', '2026-06-16', '2026-06-17'].entries()) {
        const employe = await chezA(() =>
          creerDossier({ matricule: `e-10${String(rang)}`, emailPro: `e${String(rang)}@a.tn` }),
        );
        await chezA(() => partirLe(employe.id, jour));
      }

      // La tâche n'a pas tourné pendant trois jours. La sélection est « date
      // échue », pas « date du jour » : c'est ce qui fait le rattrapage.
      const rapport = await worker.traiterLesDepartsEchus(LE_18);

      expect(rapport.traites).toBe(3);
      await expect(chezA(() => employes.lister())).resolves.toEqual([]);
    });

    it('ne traite pas un départ encore à venir dans le même lot', async () => {
      const echu = await chezA(() => creerDossier({ matricule: 'e-201', emailPro: 'x@a.tn' }));
      const futur = await chezA(() => creerDossier({ matricule: 'e-202', emailPro: 'y@a.tn' }));
      await chezA(() => partirLe(echu.id, '2026-06-15'));
      await chezA(() => partirLe(futur.id, '2026-07-31'));

      const rapport = await worker.traiterLesDepartsEchus(LE_18);

      expect(rapport.employes).toEqual([echu.id]);
      await expect(chezA(() => employes.lire(futur.id))).resolves.toMatchObject({
        statut: 'NOTICE',
      });
    });

    it('traite les départs de plusieurs entreprises dans la même passe', async () => {
      const chezEux = await chezB(async () => {
        const site = await structure.creerSite({
          code: 'sfax',
          nom: 'Sfax',
          pays: 'TN',
          ville: 'Sfax',
          fuseau: 'Africa/Tunis',
        });
        const departement = await structure.creerDepartement({ code: 'ops', nom: 'Ops' });
        const employe = await employes.creer({
          matricule: 'b-001',
          prenom: 'Karim',
          nom: 'B',
          emailPro: 'karim@b.tn',
          poste: 'Poste',
          departementId: departement.id,
          siteId: site.id,
          dateEmbauche: '2026-01-01',
        });
        await employes.changerStatut(employe.id, { statut: 'NOTICE', dateSortie: '2026-06-15' });
        return employe;
      });

      const chezNous = await chezA(() => creerDossier());
      await chezA(() => partirLe(chezNous.id, '2026-06-15'));

      const rapport = await worker.traiterLesDepartsEchus(LE_15);
      expect(rapport.traites).toBe(2);

      // Chaque entrée d'audit part dans le journal de **son** entreprise : une
      // entrée posée hors portée serait une entrée de plateforme dans le
      // journal d'un client (`HRP-022`).
      const entrees = await journalDe(AUDIT_RESOURCES.EMPLOYE);
      const tenants = new Set(entrees.map((entree) => entree.tenantId));
      expect(tenants).toEqual(new Set([TENANT_A, TENANT_B]));
      expect(chezEux.id).toBeDefined();
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — les orphelins sont signalés, jamais réaffectés
  // -------------------------------------------------------------------------

  describe('CA-5 — collaborateurs sans manager', () => {
    it('les signale sans les réaffecter', async () => {
      const manager = await chezA(() =>
        creerDossier({ matricule: 'm-001', emailPro: 'manager@a.tn' }),
      );
      const collaborateur = await chezA(() =>
        creerDossier({ matricule: 'e-002', emailPro: 'collab@a.tn', managerId: manager.id }),
      );
      await chezA(() => partirLe(manager.id, '2026-06-15'));

      const rapport = await worker.traiterLesDepartsEchus(LE_15);

      expect(rapport.sansManager).toEqual([
        expect.objectContaining({ employeId: collaborateur.id, ancienManagerId: manager.id }),
      ]);

      // **Rien n'a été réaffecté** : la hiérarchie est une décision humaine.
      await expect(chezA(() => employes.lire(collaborateur.id))).resolves.toMatchObject({
        managerId: manager.id,
      });
    });

    it('signale aussi un dossier qui n’a jamais eu de manager', async () => {
      const orphelin = await chezA(() => creerDossier());

      await expect(chezA(() => employes.collaborateursSansManager())).resolves.toEqual([
        expect.objectContaining({ employeId: orphelin.id, ancienManagerId: null }),
      ]);
    });

    it('cesse de signaler dès que la réaffectation est faite', async () => {
      const manager = await chezA(() =>
        creerDossier({ matricule: 'm-001', emailPro: 'manager@a.tn' }),
      );
      const remplacant = await chezA(() =>
        creerDossier({ matricule: 'm-002', emailPro: 'remplacant@a.tn' }),
      );
      const collaborateur = await chezA(() =>
        creerDossier({ matricule: 'e-002', emailPro: 'collab@a.tn', managerId: manager.id }),
      );
      await chezA(() => partirLe(manager.id, '2026-06-15'));
      await worker.traiterLesDepartsEchus(LE_15);

      await chezA(() => employes.modifier(collaborateur.id, { managerId: remplacant.id }));

      // Le rapport est **dérivé**, jamais stocké : il n'y a rien à effacer, il
      // se recalcule juste.
      const restants = await chezA(() => employes.collaborateursSansManager());
      expect(restants.map((ligne) => ligne.employeId)).not.toContain(collaborateur.id);
    });

    it('ne franchit pas la frontière d’entreprise', async () => {
      await chezA(() => creerDossier());

      await expect(chezB(() => employes.collaborateursSansManager())).resolves.toEqual([]);
    });
  });
});
