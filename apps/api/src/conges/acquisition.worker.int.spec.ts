import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { AppModule } from '../app.module';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_A, resetDatabase, seedTenants } from '../../test/db';
import { AcquisitionWorker } from './acquisition.worker';
import { PolitiqueCongesService } from './politique.service';
import { SoldeCongesService } from './solde.service';

/**
 * Tâche d'acquisition et clôture de l'année (HRP-058, `CA-5`, `CA-6`).
 *
 * Ce qui se vérifie ici : la tâche **parcourt les entreprises** et pose les
 * mouvements dans la portée de chacune. Le détail du calcul est éprouvé par
 * `solde.int.spec.ts` ; ce qui reste est le passage transverse, qu'aucun test
 * de service ne couvre.
 */
describe('Tâche d’acquisition — intégration', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let worker: AcquisitionWorker;
  let politique: PolitiqueCongesService;
  let soldes: SoldeCongesService;

  let typeId = '';
  let employeId = '';

  beforeAll(async () => {
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await module.init();

    prisma = module.get(PrismaService);
    worker = module.get(AcquisitionWorker);
    politique = module.get(PolitiqueCongesService);
    soldes = module.get(SoldeCongesService);

    await resetDatabase(prisma);
    await seedTenants(prisma);
  });

  beforeEach(async () => {
    await runWithoutTenant('réamorçage (test)', async () => {
      await prisma.db.leaveBalanceMovement.deleteMany({});
      await prisma.db.leaveAccrualRule.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.employee.deleteMany({});
      await prisma.db.department.deleteMany({});
      await prisma.db.site.deleteMany({});
    });

    await runWithTenant(TENANT_A, async () => {
      const type = await politique.creerType({
        code: 'CP',
        libelle: 'Congé payé',
        couleur: '#2e7d32',
        decompteLeSolde: true,
        justificatifRequis: false,
        visibleDesCollegues: true,
        reportable: false,
        modeDecompte: 'OUVRE',
      });
      typeId = type.id;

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
        data: { tenantId: TENANT_A, code: 'DIR', name: 'Direction' },
        select: { id: true },
      });

      employeId = (
        await prisma.db.employee.create({
          data: {
            tenantId: TENANT_A,
            employeeNumber: 'A-001',
            firstName: 'Témoin',
            lastName: 'Un',
            workEmail: 'temoin@a.tn',
            jobTitle: 'Poste',
            siteId: site.id,
            departmentId: departement.id,
            status: 'ACTIVE',
            hireDate: new Date('2020-01-01T00:00:00.000Z'),
          },
          select: { id: true },
        })
      ).id;
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await module.close();
  });

  it('ne visite que les entreprises qui ont une règle', async () => {
    // Aucune règle : rien à parcourir, et surtout aucun effectif déroulé pour
    // n'écrire rien.
    await expect(worker.executer(new Date('2026-03-10T06:00:00.000Z'))).resolves.toEqual({
      acquisitions: 0,
      pertes: 0,
    });
  });

  it('acquiert dans la portée de chaque entreprise, et se rejoue sans doubler', async () => {
    await runWithTenant(TENANT_A, () =>
      politique.enregistrerRegle({
        typeCongeId: typeId,
        cible: 'TOUS',
        mode: 'MENSUEL',
        valeurDemiJournees: 4,
        bareme: [],
        dateEffet: '2026-01-01',
      }),
    );

    const premier = await worker.executer(new Date('2026-03-10T06:00:00.000Z'));
    expect(premier.acquisitions).toBe(1);

    const second = await worker.executer(new Date('2026-03-11T06:00:00.000Z'));
    expect(second.acquisitions).toBe(0);

    const [solde] = await runWithTenant(TENANT_A, () => soldes.soldes(employeId, '2026-03-31'));
    expect(solde?.acquisDemiJournees).toBe(4);
  });

  it('clôture l’année précédente au premier passage de la nouvelle — CA-6', async () => {
    await runWithTenant(TENANT_A, async () => {
      await politique.enregistrerRegle({
        typeCongeId: typeId,
        cible: 'TOUS',
        mode: 'FORFAIT_ANNUEL',
        valeurDemiJournees: 44,
        bareme: [],
        dateEffet: '2026-01-01',
      });
      await soldes.acquerir('2026-01-05');
    });

    const rapport = await worker.executer(new Date('2027-01-02T06:00:00.000Z'));

    // Le type n'est pas reportable : tout le reliquat de 2026 est perdu, et
    // l'acquisition de 2027 est écrite dans le même passage.
    expect(rapport).toEqual({ acquisitions: 1, pertes: 1 });

    const [solde] = await runWithTenant(TENANT_A, () => soldes.soldes(employeId, '2027-01-02'));
    expect(solde?.disponibleDemiJournees).toBe(44);
  });
});
