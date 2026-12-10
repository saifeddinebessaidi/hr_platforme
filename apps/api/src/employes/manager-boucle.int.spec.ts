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
  resetDatabase,
  seedTenants,
  viderLHistorique,
  viderLeJournalDAudit,
} from '../../test/db';

/**
 * Refus d'une hiérarchie circulaire (HRP-037, `RG-EMP-02`, `TST-007`).
 *
 * La règle elle-même est éprouvée sans base (`common/hierarchie.spec.ts`) :
 * ce qui se joue ici est ce que la fonction pure ne peut pas dire — que la
 * chaîne est bien lue **dans la transaction d'écriture**, que le refus nomme
 * les personnes, et que deux réorganisations concurrentes ne referment pas la
 * boucle à deux (`CA-5`).
 */
describe('Lien manager — refus de boucle', () => {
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

  let siteId = '';
  let departementId = '';

  /** Crée `n` dossiers, et les enchaîne : le premier est le manager du second… */
  const chaineDe = async (longueur: number): Promise<EmployeFiche[]> => {
    const dossiers: EmployeFiche[] = [];
    for (let rang = 0; rang < longueur; rang += 1) {
      const employe = await employes.creer({
        matricule: `e-${String(rang).padStart(3, '0')}`,
        prenom: `Prenom${String(rang)}`,
        nom: `Nom${String(rang)}`,
        emailPro: `e${String(rang)}@a.tn`,
        poste: 'Poste',
        departementId,
        siteId,
        dateEmbauche: '2026-03-01',
        ...(rang > 0 ? { managerId: dossiers[rang - 1]?.id } : {}),
      });
      dossiers.push(employe);
    }
    return dossiers;
  };

  const journal = () =>
    runWithoutTenant('lecture du journal (test)', () =>
      prisma.db.journalAudit.findMany({
        where: { resourceType: AUDIT_RESOURCES.EMPLOYE, action: AUDIT_ACTIONS.ACCES_REFUSE },
        orderBy: { occurredAt: 'asc' },
      }),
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
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);

    await chezA(async () => {
      const site = await structure.creerSite({
        code: 'tunis',
        nom: 'Siège',
        pays: 'TN',
        ville: 'Tunis',
        fuseau: 'Africa/Tunis',
      });
      const departement = await structure.creerDepartement({ code: 'tech', nom: 'Technique' });
      siteId = site.id;
      departementId = departement.id;
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.onModuleDestroy?.();
  });

  // -------------------------------------------------------------------------
  // CA-1 — boucle directe
  // -------------------------------------------------------------------------

  it('CA-1 (CA-ORG-03) — refuse la boucle directe en nommant les deux personnes', async () => {
    const [a, b] = await chezA(() => chaineDe(2));

    await expect(chezA(() => employes.modifier(a!.id, { managerId: b!.id }))).rejects.toMatchObject(
      {
        code: ERROR_CODES.CONFLICT,
        details: [
          {
            field: 'managerId',
            rule: REFUS_EMPLOYE.BOUCLE_MANAGER,
            // Le message est composé côté web à partir de ce chemin : « relation
            // circulaire détectée » n'aiderait personne à corriger.
            params: { chemin: 'Prenom1 Nom1 → Prenom0 Nom0', longueur: 2 },
          },
        ],
      },
    );

    // Rien n'a été écrit : le refus précède l'enregistrement, il ne le défait pas.
    await expect(chezA(() => employes.lire(a!.id))).resolves.toMatchObject({ managerId: null });
  });

  it('consigne la tentative refusée', async () => {
    const [a, b] = await chezA(() => chaineDe(2));
    await expect(chezA(() => employes.modifier(a!.id, { managerId: b!.id }))).rejects.toThrow();

    const entrees = await journal();
    expect(entrees).toHaveLength(1);
    expect(entrees[0]?.resourceId).toBe(a!.id);
    expect(entrees[0]?.after).toMatchObject({
      regle: REFUS_EMPLOYE.BOUCLE_MANAGER,
      managerPropose: b!.id,
    });
  });

  // -------------------------------------------------------------------------
  // CA-2 — boucle indirecte
  // -------------------------------------------------------------------------

  it('CA-2 — refuse la boucle à travers une chaîne A → B → C → D', async () => {
    const chaine = await chezA(() => chaineDe(4));
    const a = chaine[0]!;
    const d = chaine[3]!;

    await expect(chezA(() => employes.modifier(a.id, { managerId: d.id }))).rejects.toMatchObject({
      details: [
        { field: 'managerId', rule: REFUS_EMPLOYE.BOUCLE_MANAGER, params: { longueur: 4 } },
      ],
    });
  });

  it('laisse passer un rattachement qui ne referme rien', async () => {
    const chaine = await chezA(() => chaineDe(4));
    const a = chaine[0]!;
    const d = chaine[3]!;

    // D sous A : A est déjà son ancêtre, mais par l'autre bout — aucune boucle.
    await expect(chezA(() => employes.modifier(d.id, { managerId: a.id }))).resolves.toMatchObject({
      managerId: a.id,
    });
  });

  it('laisse toujours détacher un employé de son manager', async () => {
    const [a, b] = await chezA(() => chaineDe(2));

    await expect(chezA(() => employes.modifier(b!.id, { managerId: null }))).resolves.toMatchObject(
      { managerId: null },
    );
    expect(a).toBeDefined();
  });

  // -------------------------------------------------------------------------
  // CA-3 — auto-référence
  // -------------------------------------------------------------------------

  it('CA-3 — refuse qu’un employé soit son propre manager', async () => {
    const [a] = await chezA(() => chaineDe(1));

    await expect(chezA(() => employes.modifier(a!.id, { managerId: a!.id }))).rejects.toMatchObject(
      {
        details: [{ field: 'managerId', rule: REFUS_EMPLOYE.MANAGER_SOI_MEME }],
      },
    );
  });

  // -------------------------------------------------------------------------
  // CA-4 — dix niveaux, sous 100 ms
  // -------------------------------------------------------------------------

  it('CA-4 — tranche une hiérarchie de dix niveaux en moins de 100 ms', async () => {
    const chaine = await chezA(() => chaineDe(10));
    const racine = chaine[0]!;
    const feuille = chaine[9]!;

    const debut = Date.now();
    await expect(
      chezA(() => employes.modifier(racine.id, { managerId: feuille.id })),
    ).rejects.toMatchObject({ code: ERROR_CODES.CONFLICT });
    const duree = Date.now() - debut;

    // Le seuil porte sur la vérification, pas sur la machine : il est tenu
    // avec une marge confortable, et un dépassement signalerait une remontée
    // qui a cessé d'utiliser l'index `(tenant_id, manager_id)` (`NFR-PER-02`).
    expect(duree).toBeLessThan(100);
  });

  // -------------------------------------------------------------------------
  // CA-5 — deux modifications concurrentes
  // -------------------------------------------------------------------------

  it('CA-5 — refuse la seconde de deux modifications concurrentes', async () => {
    // A et B sans lien : prises isolément, les deux écritures sont légitimes.
    // C'est leur simultanéité qui referme la boucle.
    const [a, b] = await chezA(() =>
      chaineDe(1).then(async (premiers) => {
        const second = await employes.creer({
          matricule: 'e-100',
          prenom: 'Prenom1',
          nom: 'Nom1',
          emailPro: 'e100@a.tn',
          poste: 'Poste',
          departementId,
          siteId,
          dateEmbauche: '2026-03-01',
        });
        return [premiers[0]!, second];
      }),
    );

    const resultats = await Promise.allSettled([
      chezA(() => employes.modifier(a.id, { managerId: b.id })),
      chezA(() => employes.modifier(b.id, { managerId: a.id })),
    ]);

    const tenues = resultats.filter((resultat) => resultat.status === 'fulfilled');
    const refusees = resultats.filter((resultat) => resultat.status === 'rejected');

    expect(tenues).toHaveLength(1);
    expect(refusees).toHaveLength(1);

    // Et la base ne porte pas de boucle : c'est la seule conclusion qui compte.
    const finaux = await chezA(() => employes.lister());
    const managers = new Map(finaux.map((ligne) => [ligne.id, ligne.managerId]));
    expect([managers.get(a.id), managers.get(b.id)].filter(Boolean)).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // Profondeur anormale
  // -------------------------------------------------------------------------

  it('refuse une chaîne qui dépasse la profondeur admise, plutôt que de conclure', async () => {
    // Cinquante-et-un niveaux : au-delà de `PROFONDEUR_MAX`, la remontée
    // cesse de chercher. « Pas de boucle » serait alors une conclusion
    // qu'elle n'autorise pas — d'où un refus, et non un laissez-passer.
    const chaine = await chezA(() => chaineDe(52));
    const racine = chaine[0]!;
    const feuille = chaine[51]!;

    await expect(
      chezA(() => employes.modifier(racine.id, { managerId: feuille.id })),
    ).rejects.toMatchObject({
      code: ERROR_CODES.CONFLICT,
      details: [{ field: 'managerId', rule: REFUS_EMPLOYE.HIERARCHIE_ANORMALE }],
    });
  }, 30_000);

  it('ne tourne pas en rond sur une boucle déjà présente en données', async () => {
    const chaine = await chezA(() => chaineDe(3));

    // Une boucle posée directement en base, comme un import brutal la
    // laisserait. La vérification doit terminer — une règle d'intégrité ne
    // doit pas être ce qui fait tourner le serveur en rond.
    await runWithoutTenant('écriture directe (test)', () =>
      prisma.db.$executeRawUnsafe(
        'UPDATE "employee" SET "manager_id" = $1::uuid WHERE "id" = $2::uuid',
        chaine[2]!.id,
        chaine[0]!.id,
      ),
    );

    await expect(
      chezA(() => employes.modifier(chaine[1]!.id, { managerId: chaine[2]!.id })),
    ).rejects.toMatchObject({
      details: [{ field: 'managerId', rule: REFUS_EMPLOYE.BOUCLE_MANAGER }],
    });
  });
});
