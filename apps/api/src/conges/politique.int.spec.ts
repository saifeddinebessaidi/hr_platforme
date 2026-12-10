import { ERROR_CODES, REFUS_CONGES, droitAnnuelDemiJournees, versionApplicable } from '@hrp/shared';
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

/**
 * Politique de congés (HRP-056).
 *
 * Éprouvée **sur PostgreSQL** : ce qui se joue ici — le versionnement d'une
 * règle, le refus de supprimer un type cité, l'invisibilité d'un calendrier
 * d'une autre entreprise, les contraintes `CHECK` et le déclencheur
 * d'immuabilité — est tenu par la base autant que par le service. Une version
 * simulée en mémoire ne dirait rien d'aucun des quatre.
 */
describe('Politique de congés — intégration', () => {
  const prisma = new PrismaService();
  const audit = new AuditService(prisma);
  const politique = new PolitiqueCongesService(prisma, audit);

  const chezA = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_A, action);
  const chezB = <T>(action: () => Promise<T>): Promise<T> => runWithTenant(TENANT_B, action);

  const CONGE_PAYE = {
    code: 'cp',
    libelle: 'Congé payé',
    couleur: '#2E7D32',
    decompteLeSolde: true,
    justificatifRequis: false,
    visibleDesCollegues: true,
    reportable: true,
    plafondReportDemiJournees: 10,
    modeDecompte: 'OUVRE' as const,
  };

  beforeAll(async () => {
    await resetDatabase(prisma);
    await seedTenants(prisma);
  });

  beforeEach(async () => {
    await runWithoutTenant('réinitialisation de la politique de congés', async () => {
      await prisma.db.leaveAccrualRule.deleteMany({});
      await prisma.db.leaveType.deleteMany({});
      await prisma.db.site.deleteMany({});
      await prisma.db.holiday.deleteMany({});
      await prisma.db.holidayCalendar.deleteMany({});
    });
    await viderLeJournalDAudit(prisma);
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  // -------------------------------------------------------------------------
  // Types de congé
  // -------------------------------------------------------------------------

  describe('types de congé', () => {
    it('règle les cinq indicateurs indépendamment les uns des autres (CA-1)', async () => {
      const paye = await chezA(() => politique.creerType(CONGE_PAYE));
      const sansSolde = await chezA(() =>
        politique.creerType({
          ...CONGE_PAYE,
          code: 'SANS_SOLDE',
          libelle: 'Congé sans solde',
          decompteLeSolde: false,
          justificatifRequis: true,
          visibleDesCollegues: false,
          reportable: false,
          plafondReportDemiJournees: null,
          modeDecompte: 'CALENDAIRE',
        }),
      );

      expect(paye).toMatchObject({
        code: 'CP',
        decompteLeSolde: true,
        justificatifRequis: false,
        visibleDesCollegues: true,
        reportable: true,
        plafondReportDemiJournees: 10,
        modeDecompte: 'OUVRE',
      });
      expect(sansSolde).toMatchObject({
        decompteLeSolde: false,
        justificatifRequis: true,
        visibleDesCollegues: false,
        reportable: false,
        plafondReportDemiJournees: null,
        modeDecompte: 'CALENDAIRE',
      });
    });

    it('refuse un plafond de report sans report, au vu du type fusionné', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));

      // Retirer le report sans toucher au plafond : la requête est valide, le
      // résultat ne le serait pas.
      await expect(
        chezA(() => politique.modifierType(type.id, { reportable: false })),
      ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED });

      const corrige = await chezA(() =>
        politique.modifierType(type.id, { reportable: false, plafondReportDemiJournees: null }),
      );
      expect(corrige.reportable).toBe(false);
    });

    it('refuse deux types au même code dans la même entreprise, jamais entre deux', async () => {
      await chezA(() => politique.creerType(CONGE_PAYE));

      await expect(chezA(() => politique.creerType(CONGE_PAYE))).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
      });
      await expect(chezB(() => politique.creerType(CONGE_PAYE))).resolves.toMatchObject({
        code: 'CP',
      });
    });

    it('ne laisse pas voir le type d’une autre entreprise — 404, jamais 403', async () => {
      const type = await chezB(() => politique.creerType(CONGE_PAYE));

      await expect(
        chezA(() => politique.modifierType(type.id, { libelle: 'Volé' })),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
      await expect(chezA(() => politique.listerTypes())).resolves.toEqual([]);
    });

    it('refuse la suppression d’un type cité, et n’offre que l’archivage (CA-4)', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));
      await chezA(() =>
        politique.enregistrerRegle({
          typeCongeId: type.id,
          cible: 'TOUS',
          mode: 'FORFAIT_ANNUEL',
          valeurDemiJournees: 44,
          bareme: [],
          dateEffet: '2026-01-01',
        }),
      );

      await expect(chezA(() => politique.supprimerType(type.id))).rejects.toMatchObject({
        code: ERROR_CODES.CONFLICT,
        details: [expect.objectContaining({ rule: REFUS_CONGES.TYPE_REFERENCE })],
      });

      const archive = await chezA(() => politique.changerStatutType(type.id, 'ARCHIVED'));
      expect(archive.statut).toBe('ARCHIVED');
      // Archivé, il sort des listes de saisie — et reste lisible par ce qui le cite.
      await expect(chezA(() => politique.listerTypes())).resolves.toEqual([]);
      await expect(chezA(() => politique.listerTypes(true))).resolves.toHaveLength(1);
    });

    it('supprime un type que rien ne cite', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));
      await expect(chezA(() => politique.supprimerType(type.id))).resolves.toBeUndefined();
      await expect(chezA(() => politique.listerTypes(true))).resolves.toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Règles d'acquisition
  // -------------------------------------------------------------------------

  describe('règles d’acquisition', () => {
    const regleDe = (typeCongeId: string, dateEffet: string, valeur: number) => ({
      typeCongeId,
      cible: 'TOUS' as const,
      mode: 'FORFAIT_ANNUEL' as const,
      valeurDemiJournees: valeur,
      bareme: [],
      dateEffet,
    });

    it('crée une version et conserve la précédente (CA-2)', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));

      const v1 = await chezA(() => politique.enregistrerRegle(regleDe(type.id, '2026-01-01', 40)));
      const v2 = await chezA(() => politique.enregistrerRegle(regleDe(type.id, '2026-09-01', 44)));

      expect(v1.version).toBe(1);
      expect(v2.version).toBe(2);

      const versions = await chezA(() => politique.listerRegles(type.id));
      expect(versions).toHaveLength(2);

      // Ce qui a été acquis en mars se lit toujours avec la règle de mars.
      await expect(
        chezA(() => politique.regleApplicable(type.id, 'TOUS', null, '2026-03-15')),
      ).resolves.toMatchObject({ version: 1, valeurDemiJournees: 40 });
      await expect(
        chezA(() => politique.regleApplicable(type.id, 'TOUS', null, '2026-10-01')),
      ).resolves.toMatchObject({ version: 2, valeurDemiJournees: 44 });
    });

    it('refuse en base toute réécriture d’une version (CA-2)', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));
      const v1 = await chezA(() => politique.enregistrerRegle(regleDe(type.id, '2026-01-01', 40)));

      // Le service n'expose aucun `modifierRegle` ; le déclencheur tient la
      // règle même pour qui passerait par le client Prisma.
      await expect(
        runWithoutTenant('réécriture interdite', () =>
          prisma.db.leaveAccrualRule.update({
            where: { id: v1.id },
            data: { valueHalfDays: 99 },
          }),
        ),
      ).rejects.toThrow(/versionn/i);
    });

    it('numérote les versions par population visée', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));
      const site = await chezA(() =>
        prisma.db.site.create({ data: { tenantId: TENANT_A, ...colonnesSite() } }),
      );

      await chezA(() => politique.enregistrerRegle(regleDe(type.id, '2026-01-01', 40)));
      const propre = await chezA(() =>
        politique.enregistrerRegle({
          ...regleDe(type.id, '2026-01-01', 48),
          cible: 'SITE',
          cibleId: site.id,
        }),
      );

      // La règle du site part de 1 : les versions se comptent par couple
      // (type, population), sinon une population héritée des numéros d'une
      // autre n'aurait plus d'historique lisible.
      expect(propre.version).toBe(1);
    });

    it('refuse une population d’une autre entreprise — 404', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));
      const siteB = await chezB(() =>
        prisma.db.site.create({ data: { tenantId: TENANT_B, ...colonnesSite() } }),
      );

      await expect(
        chezA(() =>
          politique.enregistrerRegle({
            ...regleDe(type.id, '2026-01-01', 40),
            cible: 'SITE',
            cibleId: siteB.id,
          }),
        ),
      ).rejects.toMatchObject({ code: ERROR_CODES.NOT_FOUND });
    });

    it('tient le barème d’ancienneté d’un bout à l’autre (CA-5)', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));
      await chezA(() =>
        politique.enregistrerRegle({
          typeCongeId: type.id,
          cible: 'TOUS',
          mode: 'ANCIENNETE',
          valeurDemiJournees: 0,
          bareme: [
            { ansMin: 0, demiJournees: 40 },
            { ansMin: 5, demiJournees: 44 },
          ],
          dateEffet: '2026-01-01',
        }),
      );

      const regle = await chezA(() =>
        politique.regleApplicable(type.id, 'TOUS', null, '2026-06-30'),
      );

      // Le barème relu de la base, et non celui qu'on vient d'écrire : c'est
      // le passage par `jsonb` qui est éprouvé ici.
      expect(
        droitAnnuelDemiJournees(regle!, { dateEmbauche: '2018-04-01', ala: '2026-06-30' }),
      ).toBe(44);
      expect(
        droitAnnuelDemiJournees(regle!, { dateEmbauche: '2024-04-01', ala: '2026-06-30' }),
      ).toBe(40);
    });

    it('refuse en base une règle incohérente, même écrite sans passer par le service', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));

      // Une règle « pour tous » qui vise une entité, et un barème hors du mode
      // ancienneté : deux `CHECK`, posés parce que l'écran n'est pas le seul
      // chemin d'écriture.
      await expect(
        runWithoutTenant('écriture directe', () =>
          prisma.db.leaveAccrualRule.create({
            data: {
              tenantId: TENANT_A,
              leaveTypeId: type.id,
              target: 'TOUS',
              targetId: TENANT_A,
              mode: 'FORFAIT_ANNUEL',
              valueHalfDays: 40,
              version: 1,
              effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
            },
          }),
        ),
      ).rejects.toThrow();

      await expect(
        runWithoutTenant('écriture directe', () =>
          prisma.db.leaveAccrualRule.create({
            data: {
              tenantId: TENANT_A,
              leaveTypeId: type.id,
              target: 'TOUS',
              mode: 'FORFAIT_ANNUEL',
              valueHalfDays: 40,
              seniorityScale: [{ ansMin: 0, demiJournees: 40 }],
              version: 1,
              effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
            },
          }),
        ),
      ).rejects.toThrow();
    });

    it('choisit la même version que la fonction pure partagée', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));
      await chezA(() => politique.enregistrerRegle(regleDe(type.id, '2026-01-01', 40)));
      await chezA(() => politique.enregistrerRegle(regleDe(type.id, '2026-09-01', 44)));

      const versions = await chezA(() => politique.listerRegles(type.id));
      expect(versionApplicable(versions, '2026-03-15')?.version).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // Calendriers de jours fériés
  // -------------------------------------------------------------------------

  describe('calendriers de jours fériés', () => {
    const JOURS = [
      { date: '2026-01-01', libelle: 'Jour de l’An', chome: true },
      { date: '2026-03-20', libelle: 'Fête de l’Indépendance', chome: true },
    ];

    it('soumet les employés d’un site à son calendrier, et pas ceux d’un autre (CA-3)', async () => {
      const tunisien = await chezA(() =>
        politique.creerCalendrier({ code: 'TN', nom: 'Tunisie', pays: 'TN' }),
      );
      const francais = await chezA(() =>
        politique.creerCalendrier({ code: 'FR', nom: 'France', pays: 'FR' }),
      );
      await chezA(() => politique.definirLesJours(tunisien.id, { jours: JOURS }));
      await chezA(() =>
        politique.definirLesJours(francais.id, {
          jours: [{ date: '2026-07-14', libelle: 'Fête nationale', chome: true }],
        }),
      );

      const tunis = await chezA(() =>
        prisma.db.site.create({
          data: { tenantId: TENANT_A, ...colonnesSite(), holidayCalendarId: tunisien.id },
        }),
      );
      const paris = await chezA(() =>
        prisma.db.site.create({
          data: {
            tenantId: TENANT_A,
            ...colonnesSite('PARIS', 'Europe/Paris', 'FR'),
            holidayCalendarId: francais.id,
          },
        }),
      );

      await expect(chezA(() => politique.calendrierDuSite(tunis.id))).resolves.toMatchObject({
        code: 'TN',
        jours: [
          expect.objectContaining({ date: '2026-01-01' }),
          expect.objectContaining({ date: '2026-03-20' }),
        ],
      });
      await expect(chezA(() => politique.calendrierDuSite(paris.id))).resolves.toMatchObject({
        code: 'FR',
        jours: [expect.objectContaining({ date: '2026-07-14' })],
      });
    });

    it('rend `null` pour un site sans calendrier, et 404 pour un site d’une autre entreprise', async () => {
      const site = await chezA(() =>
        prisma.db.site.create({ data: { tenantId: TENANT_A, ...colonnesSite() } }),
      );

      await expect(chezA(() => politique.calendrierDuSite(site.id))).resolves.toBeNull();
      await expect(chezB(() => politique.calendrierDuSite(site.id))).rejects.toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
      });
    });

    it('réécrit les jours en entier, jamais par delta', async () => {
      const calendrier = await chezA(() =>
        politique.creerCalendrier({ code: 'TN', nom: 'Tunisie', pays: 'TN' }),
      );
      await chezA(() => politique.definirLesJours(calendrier.id, { jours: JOURS }));

      const apres = await chezA(() =>
        politique.definirLesJours(calendrier.id, { jours: [JOURS[0]!] }),
      );
      expect(apres.jours).toHaveLength(1);
    });

    it('refuse deux fois le même jour dans un calendrier', async () => {
      const calendrier = await chezA(() =>
        politique.creerCalendrier({ code: 'TN', nom: 'Tunisie', pays: 'TN' }),
      );

      await expect(
        chezA(() =>
          politique.definirLesJours(calendrier.id, {
            jours: [JOURS[0]!, { ...JOURS[0]!, libelle: 'Doublon' }],
          }),
        ),
      ).rejects.toMatchObject({
        code: ERROR_CODES.VALIDATION_FAILED,
        details: [expect.objectContaining({ rule: REFUS_CONGES.JOUR_EN_DOUBLE })],
      });
    });

    it('refuse la suppression d’un calendrier suivi par un site', async () => {
      const calendrier = await chezA(() =>
        politique.creerCalendrier({ code: 'TN', nom: 'Tunisie', pays: 'TN' }),
      );
      await chezA(() =>
        prisma.db.site.create({
          data: { tenantId: TENANT_A, ...colonnesSite(), holidayCalendarId: calendrier.id },
        }),
      );

      await expect(chezA(() => politique.supprimerCalendrier(calendrier.id))).rejects.toMatchObject(
        {
          code: ERROR_CODES.CONFLICT,
          details: [expect.objectContaining({ rule: REFUS_CONGES.CALENDRIER_REFERENCE })],
        },
      );
    });
  });

  // -------------------------------------------------------------------------
  // Journal d'audit
  // -------------------------------------------------------------------------

  describe('journal d’audit', () => {
    const entrees = (tenantId: string) =>
      runWithTenant(tenantId, () => audit.rechercher({}, { page: 1, pageSize: 50 }));

    it('consigne la création d’un type, son archivage et chaque version de règle', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));
      await chezA(() =>
        politique.enregistrerRegle({
          typeCongeId: type.id,
          cible: 'TOUS',
          mode: 'FORFAIT_ANNUEL',
          valeurDemiJournees: 40,
          bareme: [],
          dateEffet: '2026-01-01',
        }),
      );
      await chezA(() => politique.changerStatutType(type.id, 'ARCHIVED'));

      const journal = await entrees(TENANT_A);
      const actions = journal.items
        .filter((entree) =>
          ([AUDIT_RESOURCES.TYPE_CONGE, AUDIT_RESOURCES.REGLE_ACQUISITION] as string[]).includes(
            entree.resourceType,
          ),
        )
        .map((entree) => `${entree.resourceType}:${entree.action}`);

      expect(actions).toEqual(
        expect.arrayContaining([
          `${AUDIT_RESOURCES.TYPE_CONGE}:${AUDIT_ACTIONS.CREER}`,
          `${AUDIT_RESOURCES.REGLE_ACQUISITION}:${AUDIT_ACTIONS.CREER}`,
          `${AUDIT_RESOURCES.TYPE_CONGE}:${AUDIT_ACTIONS.ARCHIVER}`,
        ]),
      );
    });

    it('consigne une version de règle comme une création, sans « avant »', async () => {
      const type = await chezA(() => politique.creerType(CONGE_PAYE));
      await chezA(() =>
        politique.enregistrerRegle({
          typeCongeId: type.id,
          cible: 'TOUS',
          mode: 'FORFAIT_ANNUEL',
          valeurDemiJournees: 40,
          bareme: [],
          dateEffet: '2026-01-01',
        }),
      );

      const journal = await entrees(TENANT_A);
      const entree = journal.items.find(
        (item) => item.resourceType === AUDIT_RESOURCES.REGLE_ACQUISITION,
      )!;

      // Rien n'a changé sur la version précédente : elle n'a pas bougé. Un
      // « avant » la ferait passer pour modifiée.
      expect(entree.before).toBeNull();
      expect(entree.after).toMatchObject({ version: 1 });
    });
  });
});

/** Un site minimal, les colonnes que la table exige. */
function colonnesSite(code = 'TUNIS', fuseau = 'Africa/Tunis', pays = 'TN') {
  return { code, name: code, country: pays, city: code, timeZone: fuseau };
}
