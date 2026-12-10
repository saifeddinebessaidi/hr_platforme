import { ERROR_CODES, REFUS_EMPLOYE, type EmployeFiche } from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { SessionService } from '../auth/session.service';
import { AbonnementService } from '../console/abonnement.service';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { StructureService } from '../organisation/structure.service';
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
 * Le dossier employé (HRP-036).
 *
 * Éprouvé **sur PostgreSQL**, parce que c'est la base qui tient l'essentiel :
 * l'unicité par entreprise (`CA-4`), le refus d'effacer une entité citée
 * (`HRP-033`, CA-2 — qui ne devient vrai qu'aujourd'hui, avec de vrais
 * employés), et les contraintes qui interdisent qu'un dossier se contredise.
 * Une version simulée en mémoire ne dirait rien d'aucune des trois.
 *
 * La machine à états, elle, s'éprouve sans base : `employe.schema.test.ts`.
 */
describe('Dossier employé — intégration', () => {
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

  const chezA = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_A, action);
  const chezB = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_B, action);

  /** Rattachements d'une entreprise, recréés à chaque test. */
  interface Socle {
    siteId: string;
    departementId: string;
    gradeId: string;
  }

  let socleA: Socle;

  const poserLeSocle = async (): Promise<Socle> => {
    const site = await structure.creerSite({
      code: 'tunis',
      nom: 'Siège',
      pays: 'TN',
      ville: 'Tunis',
      fuseau: 'Africa/Tunis',
    });
    const departement = await structure.creerDepartement({ code: 'tech', nom: 'Technique' });
    const grade = await structure.creerGrade({ code: 'g1', nom: 'Junior', niveau: 1 });
    return { siteId: site.id, departementId: departement.id, gradeId: grade.id };
  };

  const dossier = (socle: Socle, surcharge: Record<string, unknown> = {}) => ({
    matricule: 'e-001',
    prenom: 'Amina',
    nom: 'Ben Salah',
    emailPro: 'amina@a.tn',
    poste: 'Développeuse',
    departementId: socle.departementId,
    siteId: socle.siteId,
    dateEmbauche: '2026-03-01',
    ...surcharge,
  });

  const creer = (socle: Socle, surcharge: Record<string, unknown> = {}) =>
    employes.creer(dossier(socle, surcharge) as Parameters<typeof employes.creer>[0]);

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
      await prisma.db.employee.updateMany({ where: {}, data: { managerId: null } });
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.updateMany({ where: {}, data: { parentId: null } });
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.grade.deleteMany({});
      await prisma.db.tenant.updateMany({ where: {}, data: { maxEmployees: null } });
    });
    await viderLeJournalDAudit(prisma);
    socleA = await chezA(poserLeSocle);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy?.();
  });

  // -------------------------------------------------------------------------
  // CA-1 — un statut, au plus un manager
  // -------------------------------------------------------------------------

  describe('CA-1 — un seul statut, au plus un manager', () => {
    it('naît en pré-intégration, sans manager et sans compte', async () => {
      const employe = await chezA(() => creer(socleA));

      expect(employe.statut).toBe('PRE_ONBOARDING');
      expect(employe.managerId).toBeNull();
      expect(employe.dateSortie).toBeNull();
      // Le lien au compte est `HRP-038` : il ne se pose pas à la création.
      expect(employe.userId).toBeNull();
    });

    it('normalise le matricule et consigne la création', async () => {
      const employe = await chezA(() => creer(socleA));
      expect(employe.matricule).toBe('E-001');

      const journal = await journalDe(AUDIT_RESOURCES.EMPLOYE);
      expect(journal).toHaveLength(1);
      expect(journal[0]?.action).toBe(AUDIT_ACTIONS.CREER);
      expect(journal[0]?.resourceId).toBe(employe.id);
    });

    it('refuse en base qu’un employé soit son propre manager', async () => {
      const employe = await chezA(() => creer(socleA));

      // Par l'application d'abord…
      await expect(
        chezA(() => employes.modifier(employe.id, { managerId: employe.id })),
      ).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [{ field: 'managerId', rule: REFUS_EMPLOYE.MANAGER_SOI_MEME }],
      });

      // …et par la base, qui n'est pas obligée de croire l'application.
      await expect(
        runWithoutTenant('écriture directe (test)', () =>
          prisma.db.$executeRawUnsafe(
            'UPDATE "employee" SET "manager_id" = "id" WHERE "id" = $1::uuid',
            employe.id,
          ),
        ),
      ).rejects.toThrow();
    });

    it('refuse en base un manager d’une autre entreprise', async () => {
      const socleB = await chezB(poserLeSocle);
      const chezEux = await chezB(() => creer(socleB, { matricule: 'b-001', emailPro: 'b@b.tn' }));
      const chezNous = await chezA(() => creer(socleA));

      // L'extension d'isolation le rend déjà introuvable par l'application —
      // d'où le 404. Le déclencheur est là pour ne pas avoir à le croire.
      await expect(
        chezA(() => employes.modifier(chezNous.id, { managerId: chezEux.id })),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });

      await expect(
        runWithoutTenant('écriture directe (test)', () =>
          prisma.db.$executeRawUnsafe(
            'UPDATE "employee" SET "manager_id" = $1::uuid WHERE "id" = $2::uuid',
            chezEux.id,
            chezNous.id,
          ),
        ),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — transitions
  // -------------------------------------------------------------------------

  describe('CA-2 — transitions de statut', () => {
    const activer = (id: string) => employes.changerStatut(id, { statut: 'ACTIVE' });

    it('avance dans le cycle et consigne chaque pas à part', async () => {
      const employe = await chezA(() => creer(socleA));

      await chezA(() => activer(employe.id));
      await chezA(() => employes.changerStatut(employe.id, { statut: 'NOTICE' }));
      const parti = await chezA(() =>
        employes.changerStatut(employe.id, { statut: 'LEFT', dateSortie: '2026-09-30' }),
      );

      expect(parti.statut).toBe('LEFT');
      expect(parti.dateSortie).toBe('2026-09-30');

      const changements = (await journalDe(AUDIT_RESOURCES.EMPLOYE)).filter(
        (entree) => entree.action === AUDIT_ACTIONS.CHANGER_STATUT,
      );
      expect(changements).toHaveLength(3);
      expect(changements[2]?.after).toMatchObject({ statut: 'LEFT', dateSortie: '2026-09-30' });
    });

    it('refuse « parti » vers « actif », en nommant ce qui reste possible', async () => {
      const employe = await chezA(() => creer(socleA));
      await chezA(() =>
        employes.changerStatut(employe.id, { statut: 'LEFT', dateSortie: '2026-04-30' }),
      );

      await expect(chezA(() => activer(employe.id))).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [
          {
            field: 'statut',
            rule: REFUS_EMPLOYE.TRANSITION_REFUSEE,
            params: { depuis: 'LEFT', possibles: '' },
          },
        ],
      });
    });

    it('ne laisse pas la base porter un départ sans date', async () => {
      const employe = await chezA(() => creer(socleA));

      await expect(
        runWithoutTenant('écriture directe (test)', () =>
          prisma.db.$executeRawUnsafe(
            `UPDATE "employee" SET "status" = 'LEFT' WHERE "id" = $1::uuid`,
            employe.id,
          ),
        ),
      ).rejects.toThrow();
    });

    it('admet en revanche une date de départ **prévue** sur un dossier en cours', async () => {
      // L'implication inverse a été levée par `HRP-038` : un départ se saisit
      // à l'avance, et c'est cette date que la tâche quotidienne compare au
      // jour courant pour couper les accès le moment venu.
      const employe = await chezA(() => creer(socleA));
      await chezA(() => employes.changerStatut(employe.id, { statut: 'ACTIVE' }));

      await expect(
        chezA(() =>
          employes.changerStatut(employe.id, { statut: 'NOTICE', dateSortie: '2026-09-30' }),
        ),
      ).resolves.toMatchObject({ statut: 'NOTICE', dateSortie: '2026-09-30' });
    });

    it('réembauche par un nouveau dossier relié au précédent', async () => {
      const premier = await chezA(() => creer(socleA));
      await chezA(() =>
        employes.changerStatut(premier.id, { statut: 'LEFT', dateSortie: '2026-04-30' }),
      );

      const second = await chezA(() =>
        creer(socleA, {
          matricule: 'e-002',
          emailPro: 'amina2@a.tn',
          dateEmbauche: '2027-01-05',
          reembaucheDeId: premier.id,
        }),
      );

      expect(second.reembaucheDeId).toBe(premier.id);
      expect(second.statut).toBe('PRE_ONBOARDING');
      // Le dossier précédent n'a pas bougé : c'est ce qui distingue une
      // réembauche d'un retour en arrière.
      await expect(chezA(() => employes.lire(premier.id))).resolves.toMatchObject({
        statut: 'LEFT',
      });
    });

    it('refuse de réembaucher quelqu’un qui n’est pas parti', async () => {
      const premier = await chezA(() => creer(socleA));

      await expect(
        chezA(() =>
          creer(socleA, {
            matricule: 'e-002',
            emailPro: 'autre@a.tn',
            reembaucheDeId: premier.id,
          }),
        ),
      ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — l'annuaire
  // -------------------------------------------------------------------------

  describe('CA-3 — un parti ne paraît pas dans l’annuaire', () => {
    it('le masque par défaut et le retrouve sur demande', async () => {
      const reste = await chezA(() => creer(socleA));
      const part = await chezA(() => creer(socleA, { matricule: 'e-002', emailPro: 'parti@a.tn' }));
      await chezA(() =>
        employes.changerStatut(part.id, { statut: 'LEFT', dateSortie: '2026-04-30' }),
      );

      const annuaire = await chezA(() => employes.lister());
      expect(annuaire.map((ligne: EmployeFiche) => ligne.id)).toEqual([reste.id]);

      const complet = await chezA(() => employes.lister({ inclurePartis: true }));
      expect(complet).toHaveLength(2);
    });

    it('ne supprime rien : le dossier reste lisible par son identifiant', async () => {
      const employe = await chezA(() => creer(socleA));
      await chezA(() =>
        employes.changerStatut(employe.id, { statut: 'LEFT', dateSortie: '2026-04-30' }),
      );

      await expect(chezA(() => employes.lire(employe.id))).resolves.toMatchObject({
        id: employe.id,
        statut: 'LEFT',
      });
    });

    it('ne compte pas un parti dans l’effectif de l’offre', async () => {
      const employe = await chezA(() => creer(socleA));
      await expect(chezA(() => employes.compterEffectif())).resolves.toBe(1);

      await chezA(() =>
        employes.changerStatut(employe.id, { statut: 'LEFT', dateSortie: '2026-04-30' }),
      );
      await expect(chezA(() => employes.compterEffectif())).resolves.toBe(0);
    });

    it('refuse la création au-delà du plafond de l’offre (HRP-021)', async () => {
      await runWithoutTenant('offre (test)', () =>
        prisma.db.tenant.update({ where: { id: TENANT_A }, data: { maxEmployees: 1 } }),
      );

      await chezA(() => creer(socleA));
      await expect(
        chezA(() => creer(socleA, { matricule: 'e-002', emailPro: 'autre@a.tn' })),
      ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });
    });
  });

  // -------------------------------------------------------------------------
  // CA-4 — unicité par entreprise
  // -------------------------------------------------------------------------

  describe('CA-4 — le matricule est unique dans l’entreprise, pas sur la plateforme', () => {
    it('laisse deux entreprises porter le même matricule', async () => {
      const socleB = await chezB(poserLeSocle);

      await expect(chezA(() => creer(socleA))).resolves.toMatchObject({ matricule: 'E-001' });
      await expect(chezB(() => creer(socleB, { emailPro: 'amina@b.tn' }))).resolves.toMatchObject({
        matricule: 'E-001',
      });
    });

    it('refuse le doublon dans la même entreprise, en nommant le champ', async () => {
      await chezA(() => creer(socleA));

      await expect(chezA(() => creer(socleA, { emailPro: 'autre@a.tn' }))).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [{ field: 'matricule', rule: REFUS_EMPLOYE.MATRICULE_EN_DOUBLE }],
      });

      await expect(chezA(() => creer(socleA, { matricule: 'e-002' }))).rejects.toMatchObject({
        details: [{ field: 'emailPro', rule: REFUS_EMPLOYE.EMAIL_PRO_EN_DOUBLE }],
      });
    });

    it('ignore la casse du matricule, comme les codes de structure', async () => {
      await chezA(() => creer(socleA));
      await expect(
        chezA(() => creer(socleA, { matricule: 'E-001', emailPro: 'autre@a.tn' })),
      ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });
    });
  });

  // -------------------------------------------------------------------------
  // CA-5 — rattachement archivé
  // -------------------------------------------------------------------------

  describe('CA-5 — un rattachement archivé est refusé', () => {
    it('refuse un département archivé, et le dit', async () => {
      await chezA(() => structure.changerStatutDepartement(socleA.departementId, 'ARCHIVED'));

      await expect(chezA(() => creer(socleA))).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [{ field: 'departementId', rule: REFUS_EMPLOYE.RATTACHEMENT_ARCHIVE }],
      });
    });

    it('refuse aussi un site et un grade archivés', async () => {
      await chezA(() => structure.changerStatutSite(socleA.siteId, 'ARCHIVED'));
      await expect(chezA(() => creer(socleA))).rejects.toMatchObject({
        details: [{ field: 'siteId', rule: REFUS_EMPLOYE.RATTACHEMENT_ARCHIVE }],
      });
      await chezA(() => structure.changerStatutSite(socleA.siteId, 'ACTIVE'));

      await chezA(() => structure.changerStatutGrade(socleA.gradeId, 'ARCHIVED'));
      await expect(chezA(() => creer(socleA, { gradeId: socleA.gradeId }))).rejects.toMatchObject({
        details: [{ field: 'gradeId', rule: REFUS_EMPLOYE.RATTACHEMENT_ARCHIVE }],
      });
    });

    it('refuse de muter un employé vers un département archivé', async () => {
      const employe = await chezA(() => creer(socleA));
      const ancien = await chezA(() => structure.creerDepartement({ code: 'old', nom: 'Ancien' }));
      await chezA(() => structure.changerStatutDepartement(ancien.id, 'ARCHIVED'));

      await expect(
        chezA(() => employes.modifier(employe.id, { departementId: ancien.id })),
      ).rejects.toMatchObject({
        details: [{ field: 'departementId', rule: REFUS_EMPLOYE.RATTACHEMENT_ARCHIVE }],
      });
    });

    it('laisse un employé rattaché à un département qu’on archive **ensuite**', async () => {
      // L'archivage retire de la saisie, il ne délie rien (`HRP-033`, CA-2).
      const employe = await chezA(() => creer(socleA));
      await chezA(() => structure.changerStatutDepartement(socleA.departementId, 'ARCHIVED'));

      await expect(chezA(() => employes.lire(employe.id))).resolves.toMatchObject({
        departementId: socleA.departementId,
      });
    });
  });

  // -------------------------------------------------------------------------
  // HRP-033, CA-2 — le refus de suppression devient vrai aujourd'hui
  // -------------------------------------------------------------------------

  describe('refus de supprimer une entité citée (HRP-033, CA-2)', () => {
    it('refuse désormais de supprimer un département peuplé', async () => {
      // Jusqu'ici ce refus s'éprouvait sur une table témoin, faute d'employés.
      // Il s'éprouve maintenant sur la vraie.
      await chezA(() => creer(socleA));

      await expect(
        chezA(() => structure.supprimerDepartement(socleA.departementId)),
      ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });
      await expect(chezA(() => structure.supprimerSite(socleA.siteId))).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
      });
    });

    it('compte les employés d’un département pour l’avertissement d’archivage', async () => {
      await chezA(() => creer(socleA));
      await chezA(() => creer(socleA, { matricule: 'e-002', emailPro: 'autre@a.tn' }));

      await expect(
        chezA(() => structure.effectifDepartement(socleA.departementId)),
      ).resolves.toMatchObject({ employes: 2 });
    });
  });

  // -------------------------------------------------------------------------
  // Manager et salaire
  // -------------------------------------------------------------------------

  describe('changement de manager', () => {
    it('sort par sa propre entrée d’audit, en plus de la modification', async () => {
      const manager = await chezA(() =>
        creer(socleA, { matricule: 'm-001', emailPro: 'manager@a.tn' }),
      );
      const employe = await chezA(() =>
        creer(socleA, { matricule: 'e-002', emailPro: 'employe@a.tn' }),
      );

      await chezA(() => employes.modifier(employe.id, { managerId: manager.id, poste: 'Lead' }));

      const entrees = await journalDe(AUDIT_RESOURCES.EMPLOYE);
      const actions = entrees.map((entree) => entree.action);
      expect(actions).toContain(AUDIT_ACTIONS.MODIFIER);
      expect(actions).toContain(AUDIT_ACTIONS.CHANGER_MANAGER);

      const changement = entrees.find((entree) => entree.action === AUDIT_ACTIONS.CHANGER_MANAGER);
      expect(changement?.before).toEqual({ managerId: null });
      expect(changement?.after).toEqual({ managerId: manager.id });
    });

    it('ne consigne pas de changement quand le manager ne change pas', async () => {
      const employe = await chezA(() => creer(socleA));
      await chezA(() => employes.modifier(employe.id, { poste: 'Lead' }));

      const entrees = await journalDe(AUDIT_RESOURCES.EMPLOYE);
      expect(entrees.map((entree) => entree.action)).not.toContain(AUDIT_ACTIONS.CHANGER_MANAGER);
    });
  });

  describe('salaire — table séparée', () => {
    it('ne sort jamais avec la fiche', async () => {
      const employe = await chezA(() => creer(socleA));
      await chezA(() => employes.definirSalaire(employe.id, '2500.00', 'TND', '2026-03-01'));

      const fiche = (await chezA(() => employes.lire(employe.id))) as unknown as Record<
        string,
        unknown
      >;
      expect(fiche['salaire']).toBeUndefined();
      expect(JSON.stringify(fiche)).not.toContain('2500');
    });

    it('se lit par un appel séparé, et se met à jour', async () => {
      const employe = await chezA(() => creer(socleA));
      await expect(chezA(() => employes.lireSalaire(employe.id))).resolves.toBeNull();

      await chezA(() => employes.definirSalaire(employe.id, '2500.00', 'TND', '2026-03-01'));
      await expect(chezA(() => employes.lireSalaire(employe.id))).resolves.toMatchObject({
        montant: '2500.00',
        devise: 'TND',
      });

      await chezA(() => employes.definirSalaire(employe.id, '2800.50', 'TND', '2027-01-01'));
      await expect(chezA(() => employes.lireSalaire(employe.id))).resolves.toMatchObject({
        montant: '2800.50',
      });
    });

    it('consigne le montant en champ sensible, pour qu’il soit masqué à la lecture', async () => {
      const employe = await chezA(() => creer(socleA));
      await chezA(() => employes.definirSalaire(employe.id, '2500.00', 'TND', '2026-03-01'));

      const entrees = await journalDe(AUDIT_RESOURCES.SALAIRE);
      expect(entrees).toHaveLength(1);
      expect(entrees[0]?.sensitiveFields).toEqual(['salaire']);
      // Stocké, pas effacé : un journal qui n'aurait pas gardé le montant ne
      // prouverait rien le jour où la question se pose (`HRP-026`, CA-3).
      expect(entrees[0]?.after).toMatchObject({ salaire: '2500.00' });
    });

    it('refuse un montant négatif, au niveau de la base', async () => {
      const employe = await chezA(() => creer(socleA));
      await chezA(() => employes.definirSalaire(employe.id, '2500.00', 'TND', '2026-03-01'));

      await expect(
        runWithoutTenant('écriture directe (test)', () =>
          prisma.db.$executeRawUnsafe(
            'UPDATE "employee_salary" SET "amount" = -1 WHERE "employee_id" = $1::uuid',
            employe.id,
          ),
        ),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // Rythme de travail (HRP-059)
  // -------------------------------------------------------------------------

  describe('rythme de travail', () => {
    it('donne à un dossier qui naît la semaine de cinq jours pleins', async () => {
      const cree = await chezA(() => creer(socleA));
      expect(cree.rythmeTravail).toEqual([2, 2, 2, 2, 2, 0, 0]);
    });

    it('accepte un mi-temps et le rend à la lecture', async () => {
      const cree = await chezA(() => creer(socleA, { rythmeTravail: [2, 2, 0, 2, 1, 0, 0] }));
      const relu = await chezA(() => employes.lire(cree.id));

      expect(relu.rythmeTravail).toEqual([2, 2, 0, 2, 1, 0, 0]);
    });

    it('refuse une semaine qui n’a pas sept jours', async () => {
      // Le service valide sa propre entrée : le contrôleur n'est pas le seul
      // chemin d'écriture (`HRP-036`).
      await expect(chezA(() => creer(socleA, { rythmeTravail: [2, 2, 2] }))).rejects.toMatchObject({
        code: ERROR_CODES.VALIDATION_FAILED,
      });
    });

    it('refuse une semaine entièrement chômée', async () => {
      await expect(
        chezA(() => creer(socleA, { rythmeTravail: [0, 0, 0, 0, 0, 0, 0] })),
      ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED });
    });

    it('refuse en base une semaine corrompue, l’écran n’étant pas le seul chemin', async () => {
      const cree = await chezA(() => creer(socleA));

      await expect(
        runWithoutTenant('contrainte (test)', () =>
          prisma.db.$executeRawUnsafe(
            `UPDATE "employee" SET "work_pattern" = ARRAY[9,2,2,2,2,0,0]::SMALLINT[] WHERE id = $1::uuid`,
            cree.id,
          ),
        ),
      ).rejects.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // Isolation
  // -------------------------------------------------------------------------

  describe('isolation', () => {
    it('rend introuvable — 404, jamais 403 — le dossier d’une autre entreprise', async () => {
      const socleB = await chezB(poserLeSocle);
      const chezEux = await chezB(() => creer(socleB, { emailPro: 'b@b.tn' }));

      await expect(chezA(() => employes.lire(chezEux.id))).rejects.toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
      });
      await expect(chezA(() => employes.lister())).resolves.toEqual([]);
    });
  });
});
