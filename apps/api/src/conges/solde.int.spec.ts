import { ERROR_CODES, REFUS_SOLDE } from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import {
  TENANT_A,
  TENANT_B,
  resetDatabase,
  seedTenants,
  viderLeJournalDAudit,
} from '../../test/db';
import { PolitiqueCongesService } from './politique.service';
import { SoldeCongesService } from './solde.service';

/**
 * Moteur de calcul des soldes (HRP-058, `RG-CON-02`).
 *
 * Éprouvé **sur PostgreSQL** : ce qui se joue ici — l'idempotence par clé
 * unique, le refus de réécrire un mouvement, et surtout le contrôle
 * transactionnel sous deux demandes simultanées (`CA-3`) — n'existe pas en
 * mémoire. Une version simulée dirait que tout va bien.
 */
describe('Soldes de congés — intégration', () => {
  const prisma = new PrismaService();
  const audit = new AuditService(prisma);
  const politique = new PolitiqueCongesService(prisma, audit);
  const soldes = new SoldeCongesService(prisma, audit);

  const chezA = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_A, action);
  const chezB = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_B, action);

  const CONGE_PAYE = {
    code: 'CP',
    libelle: 'Congé payé',
    couleur: '#2e7d32',
    decompteLeSolde: true,
    justificatifRequis: false,
    visibleDesCollegues: true,
    reportable: false,
    modeDecompte: 'OUVRE' as const,
  };

  let typeId = '';
  let employeId = '';
  let siteId = '';
  let departementId = '';

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);
  });

  beforeEach(async () => {
    await runWithoutTenant('réinitialisation des soldes', async () => {
      await prisma.db.leaveBalanceMovement.deleteMany({});
      await prisma.db.leaveRequest.deleteMany({});
      await prisma.db.leaveAccrualRule.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.grade.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);

    const type = await chezA(() => politique.creerType(CONGE_PAYE));
    typeId = type.id;

    await chezA(async () => {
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
      siteId = site.id;

      const departement = await prisma.db.department.create({
        data: { tenantId: TENANT_A, code: 'DIR', name: 'Direction' },
        select: { id: true },
      });
      departementId = departement.id;

      employeId = (await creerDossier('A-001', '2020-01-01')).id;
    });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  const creerDossier = (matricule: string, embauche: string, sortie?: string) =>
    prisma.db.employee.create({
      data: {
        tenantId: TENANT_A,
        employeeNumber: matricule,
        firstName: 'Témoin',
        lastName: matricule,
        workEmail: `${matricule.toLowerCase()}@a.tn`,
        jobTitle: 'Poste',
        siteId,
        departmentId: departementId,
        status: sortie ? 'LEFT' : 'ACTIVE',
        hireDate: new Date(`${embauche}T00:00:00.000Z`),
        ...(sortie
          ? {
              departureDate: new Date(`${sortie}T00:00:00.000Z`),
              departureProcessedAt: new Date(`${sortie}T00:00:00.000Z`),
            }
          : {}),
      },
      select: { id: true },
    });

  /**
   * Une demande réelle derrière un identifiant de mouvement.
   *
   * Depuis `HRP-060`, `leave_balance_movement.request_id` porte une clé
   * étrangère : un identifiant inventé ne passe plus, et c'est voulu — un
   * mouvement doit pouvoir dire de quelle demande il vient.
   */
  const creerDemande = async (id: string, cible = employeId): Promise<string> => {
    await chezA(() =>
      prisma.db.leaveRequest.create({
        data: {
          id,
          tenantId: TENANT_A,
          employeeId: cible,
          leaveTypeId: typeId,
          startDate: new Date('2026-02-02T00:00:00.000Z'),
          endDate: new Date('2026-02-06T00:00:00.000Z'),
          halfDays: 10,
        },
        select: { id: true },
      }),
    );
    return id;
  };

  /** Pose un droit par un ajustement : plus court qu'une règle et une tâche. */
  const crediter = (quantite: number, cible = employeId) =>
    chezA(() =>
      soldes.ajuster(
        cible,
        { typeCongeId: typeId, quantiteDemiJournees: quantite, motif: 'Solde initial de test' },
        null,
      ),
    );

  const regleDe = (valeur: number, dateEffet = '2026-01-01', mode = 'FORFAIT_ANNUEL') => ({
    typeCongeId: typeId,
    cible: 'TOUS' as const,
    mode,
    valeurDemiJournees: valeur,
    bareme: [],
    dateEffet,
  });

  // -------------------------------------------------------------------------
  // CA-1, CA-2, CA-4 — la formule et son explication
  // -------------------------------------------------------------------------

  describe('lecture du solde', () => {
    it('rend les quatre valeurs de RG-CON-02 — CA-1', async () => {
      await crediter(44);
      await creerDemande('01940000-0000-7000-8000-0000000000d1');
      await creerDemande('01940000-0000-7000-8000-0000000000d2');
      await chezA(() =>
        soldes.reserver({
          employeId,
          typeCongeId: typeId,
          quantiteDemiJournees: 6,
          dateEffet: '2026-06-01',
          demandeId: '01940000-0000-7000-8000-0000000000d1',
        }),
      );
      await chezA(() => soldes.consommer('01940000-0000-7000-8000-0000000000d1'));
      await chezA(() =>
        soldes.reserver({
          employeId,
          typeCongeId: typeId,
          quantiteDemiJournees: 10,
          dateEffet: '2026-07-01',
          demandeId: '01940000-0000-7000-8000-0000000000d2',
        }),
      );

      const [solde] = await chezA(() => soldes.soldes(employeId));

      // 22 jours acquis, 3 pris, 5 en attente → 14 disponibles.
      expect(solde).toMatchObject({
        acquisDemiJournees: 44,
        prisDemiJournees: 6,
        enAttenteDemiJournees: 10,
        disponibleDemiJournees: 28,
        fige: false,
      });
    });

    it('restitue les jours d’une demande refusée — CA-2', async () => {
      await crediter(44);
      const demandeId = await creerDemande('01940000-0000-7000-8000-0000000000d3');
      await chezA(() =>
        soldes.reserver({
          employeId,
          typeCongeId: typeId,
          quantiteDemiJournees: 4,
          dateEffet: '2026-06-01',
          demandeId,
        }),
      );

      const avant = await chezA(() => soldes.soldes(employeId));
      expect(avant[0]?.disponibleDemiJournees).toBe(40);

      await chezA(() => soldes.liberer(demandeId));

      const apres = await chezA(() => soldes.soldes(employeId));
      expect(apres[0]).toMatchObject({ enAttenteDemiJournees: 0, disponibleDemiJournees: 44 });
    });

    it('ne libère pas deux fois la même réservation', async () => {
      await crediter(44);
      const demandeId = await creerDemande('01940000-0000-7000-8000-0000000000d4');
      await chezA(() =>
        soldes.reserver({
          employeId,
          typeCongeId: typeId,
          quantiteDemiJournees: 4,
          dateEffet: '2026-06-01',
          demandeId,
        }),
      );

      expect(await chezA(() => soldes.liberer(demandeId))).toBe(4);
      expect(await chezA(() => soldes.liberer(demandeId))).toBe(0);
      expect((await chezA(() => soldes.soldes(employeId)))[0]?.disponibleDemiJournees).toBe(44);
    });

    it('explique le solde par ses mouvements — CA-4', async () => {
      await crediter(44);
      await creerDemande('01940000-0000-7000-8000-0000000000d5');
      await chezA(() =>
        soldes.reserver({
          employeId,
          typeCongeId: typeId,
          quantiteDemiJournees: 2,
          dateEffet: '2026-06-01',
          demandeId: '01940000-0000-7000-8000-0000000000d5',
        }),
      );

      const mouvements = await chezA(() => soldes.mouvements(employeId));

      expect(mouvements.map((mouvement) => mouvement.nature)).toEqual(
        expect.arrayContaining(['AJUSTEMENT', 'RESERVATION']),
      );
      expect(mouvements.find((mouvement) => mouvement.nature === 'AJUSTEMENT')?.motif).toBe(
        'Solde initial de test',
      );
    });

    it('refuse de réécrire un mouvement, même par le client Prisma', async () => {
      await crediter(44);
      const [mouvement] = await chezA(() => soldes.mouvements(employeId));

      await expect(
        runWithoutTenant('réécriture interdite', () =>
          prisma.db.leaveBalanceMovement.update({
            where: { id: mouvement!.id },
            data: { quantityHalfDays: 999 },
          }),
        ),
      ).rejects.toThrow(/ajout seul/i);
    });

    it('ne laisse pas voir le dossier d’une autre entreprise — 404', async () => {
      await expect(chezB(() => soldes.soldes(employeId))).rejects.toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
      });
    });
  });

  // -------------------------------------------------------------------------
  // CA-3 — le contrôle est transactionnel
  // -------------------------------------------------------------------------

  describe('concurrence', () => {
    it('refuse la seconde de deux demandes simultanées qui dépassent ensemble — CA-3', async () => {
      await crediter(10);

      const reserver = (demandeId: string) =>
        chezA(() =>
          soldes.reserver({
            employeId,
            typeCongeId: typeId,
            quantiteDemiJournees: 6,
            dateEffet: '2026-06-01',
            demandeId,
          }),
        );

      await creerDemande('01940000-0000-7000-8000-0000000000e1');
      await creerDemande('01940000-0000-7000-8000-0000000000e2');

      const resultats = await Promise.allSettled([
        reserver('01940000-0000-7000-8000-0000000000e1'),
        reserver('01940000-0000-7000-8000-0000000000e2'),
      ]);

      // Une seule passe : le verrou sérialise la lecture du disponible et
      // l'écriture de la réservation. Sans lui, les deux liraient 10.
      expect(resultats.filter((resultat) => resultat.status === 'fulfilled')).toHaveLength(1);
      const refus = resultats.find((resultat) => resultat.status === 'rejected');
      expect((refus as PromiseRejectedResult).reason).toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [expect.objectContaining({ rule: REFUS_SOLDE.SOLDE_INSUFFISANT })],
      });

      const [solde] = await chezA(() => soldes.soldes(employeId));
      expect(solde?.disponibleDemiJournees).toBe(4);
    });

    it('nomme le disponible réel dans le refus', async () => {
      await crediter(6);

      await creerDemande('01940000-0000-7000-8000-0000000000e3');
      await expect(
        chezA(() =>
          soldes.reserver({
            employeId,
            typeCongeId: typeId,
            quantiteDemiJournees: 10,
            dateEffet: '2026-06-01',
            demandeId: '01940000-0000-7000-8000-0000000000e3',
          }),
        ),
      ).rejects.toMatchObject({
        details: [
          expect.objectContaining({
            params: { disponibleDemiJournees: 6, demandeDemiJournees: 10 },
          }),
        ],
      });
    });
  });

  // -------------------------------------------------------------------------
  // CA-5, CA-7 — la tâche d'acquisition
  // -------------------------------------------------------------------------

  describe('acquisition', () => {
    it('écrit une acquisition par mois, de façon idempotente — CA-5', async () => {
      await chezA(() => politique.enregistrerRegle(regleDe(4, '2026-01-01', 'MENSUEL')));

      expect(await chezA(() => soldes.acquerir('2026-03-10'))).toBe(1);
      // Rejouée le même mois : rien de plus. La clé unique tranche, pas un drapeau.
      expect(await chezA(() => soldes.acquerir('2026-03-20'))).toBe(0);
      expect(await chezA(() => soldes.acquerir('2026-04-01'))).toBe(1);

      const [solde] = await chezA(() => soldes.soldes(employeId, '2026-04-30'));
      expect(solde?.acquisDemiJournees).toBe(8);
    });

    it('proratise l’acquisition annuelle sur les mois de présence — CA-7', async () => {
      await chezA(() => politique.enregistrerRegle(regleDe(44, '2026-01-01')));
      const tardif = await chezA(() => creerDossier('A-002', '2026-04-15'));

      await chezA(() => soldes.acquerir('2026-06-01'));

      // Embauché en avril : neuf mois sur douze de 44 demi-journées → 33.
      const [sien] = await chezA(() => soldes.soldes(tardif.id, '2026-06-01'));
      expect(sien?.acquisDemiJournees).toBe(33);

      const [ancien] = await chezA(() => soldes.soldes(employeId, '2026-06-01'));
      expect(ancien?.acquisDemiJournees).toBe(44);
    });

    it('n’acquiert rien pour un dossier parti — CA-8', async () => {
      await chezA(() => politique.enregistrerRegle(regleDe(44, '2026-01-01')));
      const parti = await chezA(() => creerDossier('A-003', '2020-01-01', '2026-03-31'));

      await chezA(() => soldes.acquerir('2026-06-01'));

      const [sien] = await chezA(() => soldes.soldes(parti.id, '2026-06-01'));
      expect(sien).toMatchObject({ acquisDemiJournees: 0, arreteAu: '2026-03-31', fige: true });
    });

    it('fige le solde d’un parti à sa date de départ — CA-8', async () => {
      const parti = await chezA(() => creerDossier('A-004', '2020-01-01', '2026-03-31'));
      await chezA(() =>
        soldes.ajuster(
          parti.id,
          {
            typeCongeId: typeId,
            quantiteDemiJournees: 20,
            motif: 'Droit acquis avant le départ',
            dateEffet: '2026-01-15',
          },
          null,
        ),
      );

      await chezA(() =>
        soldes.ajuster(
          parti.id,
          {
            typeCongeId: typeId,
            quantiteDemiJournees: 10,
            motif: 'Écriture posée après le départ',
            dateEffet: '2026-05-01',
          },
          null,
        ),
      );

      // L'ajustement postérieur au départ existe en base mais ne compte pas :
      // le solde est arrêté au jour de la sortie.
      const [solde] = await chezA(() => soldes.soldes(parti.id, '2026-06-01'));
      expect(solde).toMatchObject({ disponibleDemiJournees: 20, arreteAu: '2026-03-31' });
    });

    it('refuse de réserver sur un dossier parti', async () => {
      const parti = await chezA(() => creerDossier('A-005', '2020-01-01', '2026-03-31'));

      await creerDemande('01940000-0000-7000-8000-0000000000e4', parti.id);
      await expect(
        chezA(() =>
          soldes.reserver({
            employeId: parti.id,
            typeCongeId: typeId,
            quantiteDemiJournees: 2,
            dateEffet: '2026-06-01',
            demandeId: '01940000-0000-7000-8000-0000000000e4',
          }),
        ),
      ).rejects.toMatchObject({
        details: [expect.objectContaining({ rule: REFUS_SOLDE.SOLDE_FIGE })],
      });
    });
  });

  // -------------------------------------------------------------------------
  // CA-6 — la clôture de l'année
  // -------------------------------------------------------------------------

  describe('clôture de l’année', () => {
    it('perd le reliquat d’un type non reportable, et le consigne — CA-6', async () => {
      await crediter(20);

      expect(await chezA(() => soldes.cloturerLAnnee(2026))).toBe(1);

      const mouvements = await chezA(() => soldes.mouvements(employeId));
      const perte = mouvements.find((mouvement) => mouvement.nature === 'PERTE');
      expect(perte).toMatchObject({ quantiteDemiJournees: -20, dateEffet: '2026-12-31' });

      const [solde] = await chezA(() => soldes.soldes(employeId, '2027-01-01'));
      expect(solde?.disponibleDemiJournees).toBe(0);
    });

    it('ne perd que l’excédent au-delà du plafond — CA-6', async () => {
      await chezA(() =>
        politique.modifierType(typeId, { reportable: true, plafondReportDemiJournees: 10 }),
      );
      await crediter(26);

      await chezA(() => soldes.cloturerLAnnee(2026));

      // 13 jours au 31 décembre, 5 jours de plafond : 8 jours perdus.
      const [solde] = await chezA(() => soldes.soldes(employeId, '2027-01-01'));
      expect(solde?.disponibleDemiJournees).toBe(10);
    });

    it('ne perd rien quand le report est sans plafond', async () => {
      await chezA(() => politique.modifierType(typeId, { reportable: true }));
      await crediter(26);

      expect(await chezA(() => soldes.cloturerLAnnee(2026))).toBe(0);
      expect(
        (await chezA(() => soldes.soldes(employeId, '2027-01-01')))[0]?.disponibleDemiJournees,
      ).toBe(26);
    });

    it('est rejouable : une clôture déjà faite n’enlève rien de plus', async () => {
      await crediter(20);

      expect(await chezA(() => soldes.cloturerLAnnee(2026))).toBe(1);
      expect(await chezA(() => soldes.cloturerLAnnee(2026))).toBe(0);
      expect(
        (await chezA(() => soldes.soldes(employeId, '2027-01-01')))[0]?.disponibleDemiJournees,
      ).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Ajustement manuel
  // -------------------------------------------------------------------------

  describe('ajustement manuel', () => {
    it('exige un motif et le consigne au journal d’audit', async () => {
      await expect(
        chezA(() =>
          soldes.ajuster(
            employeId,
            { typeCongeId: typeId, quantiteDemiJournees: 4, motif: 'bref' },
            null,
          ),
        ),
      ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED });

      await crediter(4);

      const journal = await chezA(() => audit.rechercher({}, { page: 1, pageSize: 50 }));
      const entree = journal.items.find(
        (item) => item.resourceType === AUDIT_RESOURCES.SOLDE_CONGE,
      );

      expect(entree?.action).toBe(AUDIT_ACTIONS.AJUSTER);
      expect(entree?.after).toMatchObject({ motif: 'Solde initial de test' });
    });

    it('refuse en base un mouvement dont le signe contredit la nature', async () => {
      await expect(
        runWithoutTenant('écriture directe', () =>
          prisma.db.leaveBalanceMovement.create({
            data: {
              tenantId: TENANT_A,
              employeeId: employeId,
              leaveTypeId: typeId,
              nature: 'ACQUISITION',
              quantityHalfDays: -4,
              effectiveOn: new Date('2026-01-01T00:00:00.000Z'),
            },
          }),
        ),
      ).rejects.toThrow();
    });
  });
});
