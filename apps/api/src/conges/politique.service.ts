import { Injectable } from '@nestjs/common';
import {
  REFUS_CONGES,
  arbitrerLesCibles,
  cleLibelle,
  incoherencesDeNature,
  type NatureConge,
  creerCalendrierFeriesSchema,
  creerRegleAcquisitionSchema,
  creerTypeCongeSchema,
  definirJoursFeriesSchema,
  droitAnnuelDemiJournees,
  importerCalendrierNationalSchema,
  joursFeriesNationaux,
  modifierCalendrierFeriesSchema,
  regleApplicablePourEmploye,
  regleVisePopulation,
  modifierTypeCongeSchema,
  versionApplicable,
  type ApercuImpactRegle,
  type CalendrierFeriesFiche,
  type CibleNommee,
  type CiblePopulation,
  type CibleRegle,
  type CreerCalendrierFeriesInput,
  type CreerRegleAcquisitionInput,
  type CreerTypeCongeInput,
  type DefinirJoursFeriesInput,
  type ImportCalendrierResultat,
  type ImporterCalendrierNationalInput,
  type JourFerieFiche,
  type ModeAcquisition,
  type ModeDecompte,
  type ModifierCalendrierFeriesInput,
  type ModifierTypeCongeInput,
  type PalierAnciennete,
  type RegleAcquisitionFiche,
  type StructureStatut,
  type TypeCongeFiche,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService, type ClientAudit } from '../common/audit/audit.service';
import { annoncerCode, attribuerCode } from '../common/codes';
import { ApiException } from '../common/errors/api-exception';
import { toDetails } from '../common/pipes/zod-validation.pipe';
import { requireTenantId } from '../common/tenant/tenant-context';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { compterCitations, type TableCitante } from '../organisation/citations';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Politique de congés : types, règles d'acquisition, jours fériés (HRP-056).
 *
 * Ce service porte les **règles**, l'écran `CFG-LEA-001` (`HRP-057`) ne fera
 * que les appeler — exactement comme `StructureService` précède `HRP-034`.
 * L'import de soldes initiaux et l'assistant de mise en route écriront les
 * mêmes lignes sans repasser par un formulaire, et c'est pourquoi le service
 * **valide sa propre entrée** plutôt que de s'en remettre au contrôleur.
 *
 * Trois règles tiennent le fichier :
 *
 *  • **une règle d'acquisition ne se modifie pas, elle se versionne**
 *    (`CA-2`) ; il n'existe donc aucune méthode `modifierRegle`, et un
 *    déclencheur refuse l'`UPDATE` en base ;
 *  • **rien ne se supprime dès que c'est cité** (`CA-4`) — un type cité par
 *    des demandes s'archive, et le comptage passe par `citations.ts`, qui
 *    sait décrire une table qui n'existe pas encore ;
 *  • **un site suit le calendrier de son entreprise** (`CA-3`) : le
 *    rattachement est une clé étrangère portée par le site, et l'isolation
 *    tenant fait le reste — un calendrier d'une autre entreprise est
 *    introuvable, donc impossible à rattacher.
 */

/**
 * Qui cite un type de congé.
 *
 * `leave_request` et `leave_balance_movement` **n'existent pas encore** :
 * elles arrivent avec `HRP-061` et `HRP-058`. Décrites ici plutôt
 * qu'attendues, comme `StructureService` décrit `employee` depuis `HRP-033` —
 * le jour où elles existeront, le refus de `CA-4` marchera sans qu'une ligne
 * de ce service change.
 */
export const CITATIONS_TYPE_CONGE: readonly TableCitante[] = [
  { table: 'leave_request', column: 'leave_type_id' },
  { table: 'leave_balance_movement', column: 'leave_type_id' },
];

/** Le client de transaction, vu par ce service. */
export type ClientConges = Pick<
  PrismaService['db'],
  'leaveType' | 'leaveAccrualRule' | 'holidayCalendar' | 'holiday' | 'site' | 'journalAudit'
> &
  ClientAudit;

/** Ce que `safeParse` rend, réduit à ce que ce fichier en lit. */
type SafeParse<T> =
  { success: true; data: T } | { success: false; error: Parameters<typeof toDetails>[0] };

/** Code d'erreur PostgreSQL d'une violation d'unicité, remonté par Prisma. */
const UNICITE_VIOLEE = 'P2002';

function estViolationDUnicite(erreur: unknown): boolean {
  return (
    typeof erreur === 'object' &&
    erreur !== null &&
    (erreur as { code?: unknown }).code === UNICITE_VIOLEE
  );
}

@Injectable()
export class PolitiqueCongesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Types de congé
  // -------------------------------------------------------------------------

  async listerTypes(inclureArchives = false): Promise<TypeCongeFiche[]> {
    const lignes = await this.prisma.db.leaveType.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ name: 'asc' }],
    });
    return lignes.map(ficheType);
  }

  async creerType(saisie: unknown): Promise<TypeCongeFiche> {
    const input = this.valider<CreerTypeCongeInput>(creerTypeCongeSchema, saisie);
    const nature = input.nature ?? 'AUTRE';
    this.refuserNatureIncoherente({ ...input, nature });
    this.refuserPlafondSansReport(input.reportable, input.plafondReportDemiJournees ?? null);
    this.refuserDerogationSansPreavis(input.derogationPreavisAutorisee, input.preavisJours);

    return this.prisma.db.$transaction(async (tx) => {
      const code =
        input.code ??
        (await attribuerCode(tx, 'TYPE_CONGE', (prefixe) => this.codesDeTypes(tx, prefixe)));
      await this.refuserLibelleEnDouble(tx, input.libelle);

      const ligne = await this.creerOuRefuserLeDouble(
        () =>
          tx.leaveType.create({
            data: {
              // Écrit parce que le type Prisma l'exige ; la valeur est de
              // toute façon réécrite par l'extension d'isolation (`HRP-011`).
              tenantId: requireTenantId(),
              code,
              nature,
              annualCapHalfDays: input.plafondAnnuelDemiJournees ?? null,
              dailyCapMinutes: input.plafondJournalierMinutes ?? null,
              slotMinutes: input.creneauMinutes ?? null,
              name: input.libelle,
              color: input.couleur,
              deductsBalance: input.decompteLeSolde,
              requiresProof: input.justificatifRequis,
              visibleToColleagues: input.visibleDesCollegues,
              carryOver: input.reportable,
              carryOverCapHalfDays: input.plafondReportDemiJournees ?? null,
              countingMode: input.modeDecompte ?? 'OUVRE',
              noticeDays: input.preavisJours,
              allowsWaiver: input.derogationPreavisAutorisee,
              allowsBackdated: input.regularisationAutorisee,
            },
          }),
        `leave type code "${code}"`,
      );

      const fiche = ficheType(ligne);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.TYPE_CONGE,
        AUDIT_ACTIONS.CREER,
        fiche.id,
        null,
        fiche,
      );

      // Le type et sa règle d'acquisition naissent ensemble : un congé payé
      // sans règle laisserait tout le monde à zéro jour sans le dire.
      if (input.acquisition) {
        await this.ecrireRegle(tx, {
          typeCongeId: fiche.id,
          cible: 'TOUS',
          cibleId: null,
          mode: input.acquisition.mode,
          valeurDemiJournees: input.acquisition.valeurDemiJournees,
          bareme: [],
          dateEffet: input.acquisition.dateEffet ?? `${String(new Date().getUTCFullYear())}-01-01`,
        });
      }
      return fiche;
    });
  }

  /** Le code qu'aurait le prochain type, ou le prochain calendrier. */
  async prochainCode(nature: 'TYPE_CONGE' | 'CALENDRIER'): Promise<string> {
    return annoncerCode(nature, (prefixe) =>
      nature === 'TYPE_CONGE'
        ? this.codesDeTypes(this.prisma.db, prefixe)
        : this.codesDeCalendriers(this.prisma.db, prefixe),
    );
  }

  private async codesDeTypes(
    client: Pick<PrismaService['db'], 'leaveType'>,
    prefixe: string,
  ): Promise<string[]> {
    const lignes = await client.leaveType.findMany({
      where: { code: { startsWith: `${prefixe}-` } },
      select: { code: true },
    });
    return lignes.map((ligne) => ligne.code);
  }

  private async codesDeCalendriers(
    client: Pick<PrismaService['db'], 'holidayCalendar'>,
    prefixe: string,
  ): Promise<string[]> {
    const lignes = await client.holidayCalendar.findMany({
      where: { code: { startsWith: `${prefixe}-` } },
      select: { code: true },
    });
    return lignes.map((ligne) => ligne.code);
  }

  private async refuserLibelleEnDouble(
    client: Pick<PrismaService['db'], 'leaveType'>,
    libelle: string,
    saufId?: string,
  ): Promise<void> {
    const cle = cleLibelle(libelle);
    const types = await client.leaveType.findMany({
      select: { id: true, name: true, status: true },
    });
    const double = types.find((type) => type.id !== saufId && cleLibelle(type.name) === cle);
    if (!double) return;
    throw ApiException.conflict(`leave type "${libelle}" already exists`, [
      {
        field: 'libelle',
        rule: REFUS_CONGES.LIBELLE_EN_DOUBLE,
        params: { nom: double.name, archivee: double.status === 'ARCHIVED' ? 'oui' : 'non' },
      },
    ]);
  }

  private refuserNatureIncoherente(valeur: Parameters<typeof incoherencesDeNature>[0]): void {
    const problemes = incoherencesDeNature(valeur);
    if (problemes.length === 0) return;
    throw ApiException.validation(
      problemes.map((probleme) => ({ field: probleme.champ, rule: probleme.regle })),
    );
  }

  /**
   * Modifie un type.
   *
   * La cohérence « plafond sans report » est vérifiée sur le type **fusionné**
   * et non sur la requête : retirer le report sans toucher au plafond est une
   * modification valide dont le résultat ne le serait pas, et c'est le
   * résultat qui compte — la même raison qui fait exiger un champ personnalisé
   * obligatoire sur le dossier fusionné (`HRP-039`).
   */
  async modifierType(id: string, saisie: unknown): Promise<TypeCongeFiche> {
    const input = this.valider<ModifierTypeCongeInput>(modifierTypeCongeSchema, saisie);

    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.leaveType.findFirst({ where: { id } });
      if (!avant) throw ApiException.notFound('leave type');

      const nature = input.nature ?? avant.nature;
      const plafondAnnuel =
        input.plafondAnnuelDemiJournees === undefined
          ? avant.annualCapHalfDays
          : input.plafondAnnuelDemiJournees;
      const plafondJournalier =
        input.plafondJournalierMinutes === undefined
          ? avant.dailyCapMinutes
          : input.plafondJournalierMinutes;
      const creneau = input.creneauMinutes === undefined ? avant.slotMinutes : input.creneauMinutes;
      this.refuserNatureIncoherente({
        nature,
        decompteLeSolde: input.decompteLeSolde ?? avant.deductsBalance,
        plafondJournalierMinutes: plafondJournalier,
        creneauMinutes: creneau,
      });
      if (input.libelle !== undefined) await this.refuserLibelleEnDouble(tx, input.libelle, id);

      const reportable = input.reportable ?? avant.carryOver;
      const plafond =
        input.plafondReportDemiJournees !== undefined
          ? (input.plafondReportDemiJournees ?? null)
          : avant.carryOverCapHalfDays;
      this.refuserPlafondSansReport(reportable, plafond);
      // Sur l'**état fusionné**, comme le plafond : n'exiger la cohérence que
      // de la requête figerait les types déjà enregistrés.
      this.refuserDerogationSansPreavis(
        input.derogationPreavisAutorisee ?? avant.allowsWaiver,
        input.preavisJours ?? avant.noticeDays,
      );

      const apres = await tx.leaveType.update({
        where: { id },
        data: {
          nature,
          annualCapHalfDays: plafondAnnuel,
          dailyCapMinutes: plafondJournalier,
          slotMinutes: creneau,
          ...(input.libelle !== undefined ? { name: input.libelle } : {}),
          ...(input.couleur !== undefined ? { color: input.couleur } : {}),
          ...(input.decompteLeSolde !== undefined ? { deductsBalance: input.decompteLeSolde } : {}),
          ...(input.justificatifRequis !== undefined
            ? { requiresProof: input.justificatifRequis }
            : {}),
          ...(input.visibleDesCollegues !== undefined
            ? { visibleToColleagues: input.visibleDesCollegues }
            : {}),
          carryOver: reportable,
          carryOverCapHalfDays: plafond,
          ...(input.modeDecompte !== undefined ? { countingMode: input.modeDecompte } : {}),
          ...(input.preavisJours !== undefined ? { noticeDays: input.preavisJours } : {}),
          ...(input.derogationPreavisAutorisee !== undefined
            ? { allowsWaiver: input.derogationPreavisAutorisee }
            : {}),
          ...(input.regularisationAutorisee !== undefined
            ? { allowsBackdated: input.regularisationAutorisee }
            : {}),
        },
      });

      const fiche = ficheType(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.TYPE_CONGE,
        AUDIT_ACTIONS.MODIFIER,
        id,
        ficheType(avant),
        fiche,
      );
      return fiche;
    });
  }

  /** Archive ou réactive un type. Aucune demande passée n'est touchée (`CA-4`). */
  async changerStatutType(id: string, statut: StructureStatut): Promise<TypeCongeFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.leaveType.findFirst({ where: { id } });
      if (!avant) throw ApiException.notFound('leave type');

      const apres = await tx.leaveType.update({ where: { id }, data: { status: statut } });
      const fiche = ficheType(apres);

      await this.consigner(
        tx,
        AUDIT_RESOURCES.TYPE_CONGE,
        statut === 'ARCHIVED' ? AUDIT_ACTIONS.ARCHIVER : AUDIT_ACTIONS.MODIFIER,
        id,
        ficheType(avant),
        fiche,
      );
      return fiche;
    });
  }

  /**
   * Supprime un type **inutilisé** (`CA-4`).
   *
   * Cité par une demande ou un mouvement de solde : refus, il s'archive. Une
   * demande de l'an dernier doit rester lisible, et son type avec elle — un
   * historique dont les libellés se vident au fil des nettoyages ne vaut plus
   * comme preuve.
   */
  async supprimerType(id: string): Promise<void> {
    const type = await this.prisma.db.leaveType.findFirst({ where: { id }, select: { id: true } });
    if (!type) throw ApiException.notFound('leave type');

    const citations = await compterCitations(this.prisma, CITATIONS_TYPE_CONGE, id);
    const regles = await this.prisma.db.leaveAccrualRule.count({ where: { leaveTypeId: id } });

    if (citations + regles > 0) {
      throw ApiException.conflict(
        `leave type ${id} is referenced by ${citations + regles} record(s) and can only be archived`,
        [
          {
            field: 'id',
            rule: REFUS_CONGES.TYPE_REFERENCE,
            params: { citations, regles },
          },
        ],
      );
    }

    await this.prisma.db.$transaction(async (tx) => {
      await tx.leaveType.delete({ where: { id } });
      await this.consigner(tx, AUDIT_RESOURCES.TYPE_CONGE, AUDIT_ACTIONS.SUPPRIMER, id, null, null);
    });
  }

  // -------------------------------------------------------------------------
  // Règles d'acquisition
  // -------------------------------------------------------------------------

  /** Toutes les versions d'un type, de la plus récente à la plus ancienne. */
  async listerRegles(typeCongeId: string): Promise<RegleAcquisitionFiche[]> {
    await this.exigerType(typeCongeId);

    const lignes = await this.prisma.db.leaveAccrualRule.findMany({
      where: { leaveTypeId: typeCongeId },
      orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
    });
    return lignes.map(ficheRegle);
  }

  /**
   * La version applicable à une date, pour une population donnée (`CA-2`).
   *
   * Le choix se fait par la **fonction pure partagée** et non par un
   * `ORDER BY … LIMIT 1` : l'aperçu d'impact de `HRP-057` et le moteur de
   * soldes de `HRP-058` posent la même question sur des règles déjà chargées,
   * et deux implémentations finiraient par ne plus répondre la même chose.
   */
  async regleApplicable(
    typeCongeId: string,
    cible: CibleRegle,
    cibleId: string | null,
    ala: string,
  ): Promise<RegleAcquisitionFiche | null> {
    const versions = await this.prisma.db.leaveAccrualRule.findMany({
      where: { leaveTypeId: typeCongeId, target: cible, targetId: cibleId },
    });

    return versionApplicable(versions.map(ficheRegle), ala);
  }

  /**
   * Enregistre une règle : **toujours une version de plus** (`CA-2`).
   *
   * Il n'existe pas de « modifier une règle ». Le numéro de version est tiré
   * dans la transaction, depuis le maximum existant pour le couple (type,
   * population) ; l'unicité en base — et son index partiel pour la cible
   * `TOUS`, dont le `target_id` est nul — refuse le doublon si deux
   * enregistrements se croisent.
   */
  async enregistrerRegle(saisie: unknown): Promise<RegleAcquisitionFiche> {
    const input = this.valider<CreerRegleAcquisitionInput>(creerRegleAcquisitionSchema, saisie);
    const cibleId = input.cibleId ?? null;

    // Lus par le client filtré par entreprise : une population d'une autre
    // entreprise est invisible, donc introuvable, donc 404. La colonne
    // `target_id` ne peut pas porter de clé étrangère, visant trois tables.
    await this.exigerType(input.typeCongeId);
    if (cibleId !== null) await this.exigerCible(input.cible, cibleId);

    return this.prisma.db.$transaction((tx) => this.ecrireRegle(tx, input));
  }

  /** Ajoute une version, dans la transaction de l'appelant. */
  private async ecrireRegle(
    tx: ClientConges,
    input: CreerRegleAcquisitionInput,
  ): Promise<RegleAcquisitionFiche> {
    const cibleId = input.cibleId ?? null;
    const precedente = await tx.leaveAccrualRule.findFirst({
      where: { leaveTypeId: input.typeCongeId, target: input.cible, targetId: cibleId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });

    const ligne = await this.creerOuRefuserLeDouble(
      () =>
        tx.leaveAccrualRule.create({
          data: {
            tenantId: requireTenantId(),
            leaveTypeId: input.typeCongeId,
            target: input.cible,
            targetId: cibleId,
            mode: input.mode,
            valueHalfDays: input.valeurDemiJournees,
            seniorityScale: input.bareme,
            version: (precedente?.version ?? 0) + 1,
            effectiveFrom: new Date(`${input.dateEffet}T00:00:00.000Z`),
          },
        }),
      `leave accrual rule version for type ${input.typeCongeId}`,
    );

    const fiche = ficheRegle(ligne);
    // `before` est **nul** et non la version précédente : il ne s'est rien
    // passé sur celle-ci, elle n'a pas bougé. Le journal dit qu'une version
    // est née, ce qui est exactement ce qui a eu lieu.
    await this.consigner(
      tx,
      AUDIT_RESOURCES.REGLE_ACQUISITION,
      AUDIT_ACTIONS.CREER,
      fiche.id,
      null,
      fiche,
    );
    return fiche;
  }

  /**
   * Ce qu'une règle changerait, **sans rien écrire** (`HRP-057`, CA-1).
   *
   * Endpoint distinct de l'enregistrement et non un drapeau `simulation` : la
   * même raison que l'import en masse (`HRP-047`) — un booléen qu'on inverse
   * un jour laisse passer une écriture qu'on croyait simulée.
   *
   * La portée d'autorisation est **levée** pour compter les dossiers, comme
   * l'annuaire (`HRP-041`) : un responsable RH dont l'attribution porte sur un
   * site verrait sinon un aperçu calculé sur son seul périmètre, et
   * confirmerait une politique d'entreprise sur un échantillon. Ce qui rend
   * la levée acceptable est qu'**il ne sort d'ici aucune ligne nominative** —
   * des compteurs et deux moyennes. L'isolation par entreprise, elle, n'est
   * jamais levée.
   */
  async simulerRegle(saisie: unknown): Promise<ApercuImpactRegle> {
    const input = this.valider<CreerRegleAcquisitionInput>(creerRegleAcquisitionSchema, saisie);
    const cibleId = input.cibleId ?? null;

    await this.exigerType(input.typeCongeId);
    if (cibleId !== null) await this.exigerCible(input.cible, cibleId);

    const existantes = (
      await this.prisma.db.leaveAccrualRule.findMany({ where: { leaveTypeId: input.typeCongeId } })
    ).map(ficheRegle);

    const memeCible = existantes.filter(
      (regle) => regle.cible === input.cible && regle.cibleId === cibleId,
    );
    const proposee: RegleAcquisitionFiche = {
      id: 'simulation',
      typeCongeId: input.typeCongeId,
      cible: input.cible,
      cibleId,
      mode: input.mode,
      valeurDemiJournees: input.valeurDemiJournees,
      bareme: input.bareme,
      version: Math.max(0, ...memeCible.map((regle) => regle.version)) + 1,
      dateEffet: input.dateEffet,
    };

    const dossiers = await runWithoutAuthzScope(async () =>
      this.prisma.db.employee.findMany({
        where: { status: { not: 'LEFT' } },
        select: { hireDate: true, siteId: true, departmentId: true, gradeId: true },
      }),
    );

    const avec = [...existantes, proposee];
    let concernes = 0;
    let impactes = 0;
    let totalAvant = 0;
    let totalApres = 0;

    for (const dossier of dossiers) {
      const population = {
        siteId: dossier.siteId,
        departementId: dossier.departmentId,
        gradeId: dossier.gradeId,
      };
      if (!regleVisePopulation(proposee, population)) continue;
      concernes += 1;

      const contexte = { dateEmbauche: jourIso(dossier.hireDate), ala: input.dateEffet };
      const avant = regleApplicablePourEmploye(existantes, population, input.dateEffet);
      const apres = regleApplicablePourEmploye(avec, population, input.dateEffet);

      const droitAvant = avant === null ? 0 : droitAnnuelDemiJournees(avant, contexte);
      const droitApres = apres === null ? 0 : droitAnnuelDemiJournees(apres, contexte);

      totalAvant += droitAvant;
      totalApres += droitApres;
      if (droitAvant !== droitApres) impactes += 1;
    }

    const arbitrage = arbitrerLesCibles(
      { cible: input.cible, cibleId },
      existantes.map((regle) => ({ cible: regle.cible, cibleId: regle.cibleId })),
    );

    return {
      employesConcernes: concernes,
      droitMoyenAvantCentiemes: moyenneEnCentiemes(totalAvant, concernes),
      droitMoyenApresCentiemes: moyenneEnCentiemes(totalApres, concernes),
      variationMoyenneCentiemes: moyenneEnCentiemes(totalApres - totalAvant, concernes),
      employesImpactes: impactes,
      supplante: await this.nommerLesCibles(arbitrage.supplante),
      supplanteePar: await this.nommerLesCibles(arbitrage.supplanteePar),
      remplaceUneVersionDuMemeJour: memeCible.some((regle) => regle.dateEffet === input.dateEffet),
    };
  }

  // -------------------------------------------------------------------------
  // Calendriers de jours fériés
  // -------------------------------------------------------------------------

  async listerCalendriers(inclureArchives = false): Promise<CalendrierFeriesFiche[]> {
    const lignes = await this.prisma.db.holidayCalendar.findMany({
      where: inclureArchives ? {} : { status: 'ACTIVE' },
      orderBy: [{ name: 'asc' }],
      include: { days: { orderBy: { date: 'asc' } } },
    });
    return lignes.map(ficheCalendrier);
  }

  async creerCalendrier(saisie: unknown): Promise<CalendrierFeriesFiche> {
    const input = this.valider<CreerCalendrierFeriesInput>(creerCalendrierFeriesSchema, saisie);

    return this.prisma.db.$transaction(async (tx) => {
      const code =
        input.code ??
        (await attribuerCode(tx, 'CALENDRIER', (prefixe) => this.codesDeCalendriers(tx, prefixe)));
      const ligne = await this.creerOuRefuserLeDouble(
        () =>
          tx.holidayCalendar.create({
            data: {
              tenantId: requireTenantId(),
              code,
              name: input.nom,
              country: input.pays,
            },
            include: { days: true },
          }),
        `holiday calendar code "${code}"`,
      );

      // Les sites du même pays qui n'en avaient pas prennent celui-ci : le
      // rattachement n'est plus une case à remplir sur chaque site.
      await tx.site.updateMany({
        where: { country: input.pays, holidayCalendarId: null },
        data: { holidayCalendarId: ligne.id },
      });

      const fiche = ficheCalendrier(ligne);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.CALENDRIER_FERIES,
        AUDIT_ACTIONS.CREER,
        fiche.id,
        null,
        sansJours(fiche),
      );
      return fiche;
    });
  }

  async modifierCalendrier(id: string, saisie: unknown): Promise<CalendrierFeriesFiche> {
    const input = this.valider<ModifierCalendrierFeriesInput>(
      modifierCalendrierFeriesSchema,
      saisie,
    );

    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.holidayCalendar.findFirst({ where: { id }, include: { days: true } });
      if (!avant) throw ApiException.notFound('holiday calendar');

      const apres = await tx.holidayCalendar.update({
        where: { id },
        data: {
          ...(input.nom !== undefined ? { name: input.nom } : {}),
          ...(input.pays !== undefined ? { country: input.pays } : {}),
        },
        include: { days: { orderBy: { date: 'asc' } } },
      });

      const fiche = ficheCalendrier(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.CALENDRIER_FERIES,
        AUDIT_ACTIONS.MODIFIER,
        id,
        sansJours(ficheCalendrier(avant)),
        sansJours(fiche),
      );
      return fiche;
    });
  }

  async changerStatutCalendrier(
    id: string,
    statut: StructureStatut,
  ): Promise<CalendrierFeriesFiche> {
    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.holidayCalendar.findFirst({ where: { id }, include: { days: true } });
      if (!avant) throw ApiException.notFound('holiday calendar');

      const apres = await tx.holidayCalendar.update({
        where: { id },
        data: { status: statut },
        include: { days: { orderBy: { date: 'asc' } } },
      });

      const fiche = ficheCalendrier(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.CALENDRIER_FERIES,
        statut === 'ARCHIVED' ? AUDIT_ACTIONS.ARCHIVER : AUDIT_ACTIONS.MODIFIER,
        id,
        sansJours(ficheCalendrier(avant)),
        sansJours(fiche),
      );
      return fiche;
    });
  }

  /**
   * Supprime un calendrier **que personne ne suit**.
   *
   * Rattaché à un site : refus, il s'archive — la clé étrangère `Restrict` le
   * dirait aussi, mais en 500 et sans nommer la cause.
   */
  async supprimerCalendrier(id: string): Promise<void> {
    const calendrier = await this.prisma.db.holidayCalendar.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!calendrier) throw ApiException.notFound('holiday calendar');

    const sites = await this.prisma.db.site.count({ where: { holidayCalendarId: id } });
    if (sites > 0) {
      throw ApiException.conflict(
        `holiday calendar ${id} is used by ${sites} site(s) and can only be archived`,
        [{ field: 'id', rule: REFUS_CONGES.CALENDRIER_REFERENCE, params: { sites } }],
      );
    }

    await this.prisma.db.$transaction(async (tx) => {
      await tx.holidayCalendar.delete({ where: { id } });
      await this.consigner(
        tx,
        AUDIT_RESOURCES.CALENDRIER_FERIES,
        AUDIT_ACTIONS.SUPPRIMER,
        id,
        null,
        null,
      );
    });
  }

  /**
   * Réécrit les jours d'un calendrier, **en entier**.
   *
   * Jamais par delta, pour la même raison que le jeu de rôles d'un compte
   * (`HRP-024`) : un delta oblige l'appelant à connaître l'état qu'il n'a pas
   * relu, et deux écrans ouverts côte à côte finissent par additionner leurs
   * oublis. L'import d'un calendrier national (`HRP-057`, CA-3) passe par ce
   * même chemin.
   */
  async definirLesJours(id: string, saisie: unknown): Promise<CalendrierFeriesFiche> {
    const input = this.valider<DefinirJoursFeriesInput>(definirJoursFeriesSchema, saisie);

    const dates = new Set<string>();
    for (const jour of input.jours) {
      if (dates.has(jour.date)) {
        throw ApiException.validation([
          { field: 'jours', rule: REFUS_CONGES.JOUR_EN_DOUBLE, params: { date: jour.date } },
        ]);
      }
      dates.add(jour.date);
    }

    return this.prisma.db.$transaction(async (tx) => {
      const avant = await tx.holidayCalendar.findFirst({
        where: { id },
        include: { days: { orderBy: { date: 'asc' } } },
      });
      if (!avant) throw ApiException.notFound('holiday calendar');

      await tx.holiday.deleteMany({ where: { calendarId: id } });
      if (input.jours.length > 0) {
        await tx.holiday.createMany({
          data: input.jours.map((jour) => ({
            tenantId: requireTenantId(),
            calendarId: id,
            date: new Date(`${jour.date}T00:00:00.000Z`),
            label: jour.libelle,
            observed: jour.chome,
          })),
        });
      }

      const apres = await tx.holidayCalendar.findFirstOrThrow({
        where: { id },
        include: { days: { orderBy: { date: 'asc' } } },
      });

      const fiche = ficheCalendrier(apres);
      await this.consigner(
        tx,
        AUDIT_RESOURCES.CALENDRIER_FERIES,
        AUDIT_ACTIONS.MODIFIER,
        id,
        { jours: ficheCalendrier(avant).jours.length },
        { jours: fiche.jours.length },
      );
      return fiche;
    });
  }

  /**
   * Amorce un calendrier depuis le catalogue national (`HRP-057`, CA-3).
   *
   * Les jours créés sont des **lignes ordinaires** : modifiables et
   * supprimables une à une ensuite. Par défaut l'import **complète** et
   * n'écrase pas — une fête lunaire saisie à la main, précisément celle que le
   * catalogue ne sait pas calculer, ne doit pas disparaître parce qu'on a
   * réimporté l'année.
   */
  async importerLeCalendrierNational(
    id: string,
    saisie: unknown,
  ): Promise<ImportCalendrierResultat> {
    const input = this.valider<ImporterCalendrierNationalInput>(
      importerCalendrierNationalSchema,
      saisie,
    );

    return this.prisma.db.$transaction(async (tx) => {
      const calendrier = await tx.holidayCalendar.findFirst({
        where: { id },
        include: { days: { orderBy: { date: 'asc' } } },
      });
      if (!calendrier) throw ApiException.notFound('holiday calendar');

      const catalogue = joursFeriesNationaux(calendrier.country, input.annee);

      const debut = new Date(Date.UTC(input.annee, 0, 1));
      const finExclue = new Date(Date.UTC(input.annee + 1, 0, 1));

      let joursRetires = 0;
      if (input.remplacer) {
        const retires = await tx.holiday.deleteMany({
          where: { calendarId: id, date: { gte: debut, lt: finExclue } },
        });
        joursRetires = retires.count;
      }

      const dejaPrises = new Set(
        input.remplacer
          ? []
          : calendrier.days
              .filter((jour) => jour.date >= debut && jour.date < finExclue)
              .map((jour) => jourIso(jour.date)),
      );

      const aCreer = catalogue.jours.filter((jour) => !dejaPrises.has(jour.date));
      if (aCreer.length > 0) {
        await tx.holiday.createMany({
          data: aCreer.map((jour) => ({
            tenantId: requireTenantId(),
            calendarId: id,
            date: new Date(`${jour.date}T00:00:00.000Z`),
            label: jour.libelle,
            observed: jour.chome,
          })),
        });
      }

      const apres = await tx.holidayCalendar.findFirstOrThrow({
        where: { id },
        include: { days: { orderBy: { date: 'asc' } } },
      });

      await this.consigner(
        tx,
        AUDIT_RESOURCES.CALENDRIER_FERIES,
        AUDIT_ACTIONS.MODIFIER,
        id,
        { jours: calendrier.days.length },
        { jours: apres.days.length, importe: input.annee },
      );

      return {
        calendrier: ficheCalendrier(apres),
        joursAjoutes: aCreer.length,
        joursRetires,
        joursNonGeneres: catalogue.joursNonGeneres,
      };
    });
  }

  /**
   * Le calendrier applicable à un site (`CA-3`).
   *
   * Lu depuis le site et non depuis une table de rattachement : un site suit
   * un calendrier à la fois, et l'employé suit celui de son site — c'est ce
   * qui fait qu'un employé de Tunis et un employé de Paris n'ont pas les
   * mêmes jours fériés sans qu'aucune règle ne les nomme.
   */
  async calendrierDuSite(siteId: string): Promise<CalendrierFeriesFiche | null> {
    const site = await this.prisma.db.site.findFirst({
      where: { id: siteId },
      select: {
        holidayCalendar: { include: { days: { orderBy: { date: 'asc' } } } },
      },
    });
    if (!site) throw ApiException.notFound('site');

    return site.holidayCalendar === null ? null : ficheCalendrier(site.holidayCalendar);
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /** Le type, ou 404 : hors entreprise, il n'existe pas. */
  private async exigerType(id: string): Promise<void> {
    const type = await this.prisma.db.leaveType.findFirst({ where: { id }, select: { id: true } });
    if (!type) throw ApiException.notFound('leave type');
  }

  /** La population visée existe-t-elle dans cette entreprise ? */
  private async exigerCible(cible: CibleRegle, cibleId: string): Promise<void> {
    const existe =
      cible === 'SITE'
        ? await this.prisma.db.site.count({ where: { id: cibleId } })
        : cible === 'DEPARTEMENT'
          ? await this.prisma.db.department.count({ where: { id: cibleId } })
          : await this.prisma.db.grade.count({ where: { id: cibleId } });

    if (existe === 0) throw ApiException.notFound(cible.toLowerCase());
  }

  /**
   * Nomme les populations d'un arbitrage, pour que l'écran les désigne
   * (`CA-6`).
   *
   * Un libellé nul quand la ligne a disparu : l'avertissement reste lisible —
   * « une règle plus spécifique existe » — là où une erreur sur un nom
   * introuvable ferait échouer un aperçu qui n'écrit rien.
   */
  private async nommerLesCibles(cibles: readonly CiblePopulation[]): Promise<CibleNommee[]> {
    const nommees: CibleNommee[] = [];

    for (const cible of cibles) {
      if (cible.cible === 'TOUS' || cible.cibleId === null) {
        nommees.push({ cible: cible.cible, cibleId: null, libelle: null });
        continue;
      }

      const ligne =
        cible.cible === 'SITE'
          ? await this.prisma.db.site.findFirst({
              where: { id: cible.cibleId },
              select: { name: true },
            })
          : cible.cible === 'DEPARTEMENT'
            ? await this.prisma.db.department.findFirst({
                where: { id: cible.cibleId },
                select: { name: true },
              })
            : await this.prisma.db.grade.findFirst({
                where: { id: cible.cibleId },
                select: { name: true },
              });

      nommees.push({ cible: cible.cible, cibleId: cible.cibleId, libelle: ligne?.name ?? null });
    }

    return nommees;
  }

  /**
   * Une dérogation ne lève que ce qui existe (`HRP-061`).
   *
   * Refusé par le service **et** par une contrainte `CHECK` : l'écran n'est
   * pas le seul chemin d'écriture, et un réglage sans effet est un réglage
   * que personne ne sait relire six mois plus tard.
   */
  private refuserDerogationSansPreavis(derogation: boolean, preavisJours: number): void {
    if (derogation && preavisJours <= 0) {
      throw ApiException.validation([
        { field: 'derogationPreavisAutorisee', rule: REFUS_CONGES.DEROGATION_SANS_PREAVIS },
      ]);
    }
  }

  private refuserPlafondSansReport(reportable: boolean, plafond: number | null): void {
    if (!reportable && plafond !== null) {
      throw ApiException.validation([
        { field: 'plafondReportDemiJournees', rule: REFUS_CONGES.PLAFOND_SANS_REPORT },
      ]);
    }
  }

  private async creerOuRefuserLeDouble<T>(ecrire: () => Promise<T>, quoi: string): Promise<T> {
    try {
      return await ecrire();
    } catch (erreur) {
      if (!estViolationDUnicite(erreur)) throw erreur;
      throw ApiException.conflict(`${quoi} already exists`, [
        { field: 'code', rule: REFUS_CONGES.CODE_EN_DOUBLE },
      ]);
    }
  }

  /**
   * Valide une saisie contre son schéma, en rendant un **422 d'API** plutôt
   * qu'une erreur Zod.
   *
   * Le contrôleur n'est pas le seul appelant : un import ou l'assistant de
   * mise en route écrivent les mêmes lignes, et une erreur brute qui
   * remonterait se présenterait en 500 — une panne, là où il s'agit d'une
   * saisie mal formée.
   */
  private valider<T>(schema: { safeParse(valeur: unknown): SafeParse<T> }, saisie: unknown): T {
    const resultat = schema.safeParse(saisie);
    if (!resultat.success) throw ApiException.validation(toDetails(resultat.error));
    return resultat.data;
  }

  private async consigner(
    tx: ClientConges,
    resourceType: string,
    action: string,
    resourceId: string,
    before: unknown,
    after: unknown,
  ): Promise<void> {
    await this.audit.consigner(
      {
        resourceType,
        resourceId,
        action,
        before: (before as Valeurs | null) ?? null,
        after: (after as Valeurs | null) ?? null,
      },
      tx,
    );
  }
}

// ---------------------------------------------------------------------------
// Contrats de sortie
// ---------------------------------------------------------------------------

function ficheType(ligne: {
  id: string;
  code: string;
  nature: NatureConge;
  annualCapHalfDays: number | null;
  dailyCapMinutes: number | null;
  slotMinutes: number | null;
  name: string;
  color: string;
  deductsBalance: boolean;
  requiresProof: boolean;
  visibleToColleagues: boolean;
  carryOver: boolean;
  carryOverCapHalfDays: number | null;
  countingMode: ModeDecompte;
  noticeDays: number;
  allowsWaiver: boolean;
  allowsBackdated: boolean;
  status: StructureStatut;
}): TypeCongeFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nature: ligne.nature,
    plafondAnnuelDemiJournees: ligne.annualCapHalfDays,
    plafondJournalierMinutes: ligne.dailyCapMinutes,
    creneauMinutes: ligne.slotMinutes,
    libelle: ligne.name,
    couleur: ligne.color,
    decompteLeSolde: ligne.deductsBalance,
    justificatifRequis: ligne.requiresProof,
    visibleDesCollegues: ligne.visibleToColleagues,
    reportable: ligne.carryOver,
    plafondReportDemiJournees: ligne.carryOverCapHalfDays,
    modeDecompte: ligne.countingMode,
    preavisJours: ligne.noticeDays,
    derogationPreavisAutorisee: ligne.allowsWaiver,
    regularisationAutorisee: ligne.allowsBackdated,
    statut: ligne.status,
  };
}

function ficheRegle(ligne: {
  id: string;
  leaveTypeId: string;
  target: CibleRegle;
  targetId: string | null;
  mode: ModeAcquisition;
  valueHalfDays: number;
  seniorityScale: unknown;
  version: number;
  effectiveFrom: Date;
}): RegleAcquisitionFiche {
  return {
    id: ligne.id,
    typeCongeId: ligne.leaveTypeId,
    cible: ligne.target,
    cibleId: ligne.targetId,
    mode: ligne.mode,
    valeurDemiJournees: ligne.valueHalfDays,
    bareme: Array.isArray(ligne.seniorityScale) ? (ligne.seniorityScale as PalierAnciennete[]) : [],
    version: ligne.version,
    dateEffet: jourIso(ligne.effectiveFrom),
  };
}

function ficheCalendrier(ligne: {
  id: string;
  code: string;
  name: string;
  country: string;
  status: StructureStatut;
  days?: { id: string; date: Date; label: string; observed: boolean }[];
}): CalendrierFeriesFiche {
  return {
    id: ligne.id,
    code: ligne.code,
    nom: ligne.name,
    pays: ligne.country,
    statut: ligne.status,
    jours: (ligne.days ?? []).map((jour): JourFerieFiche => ({
      id: jour.id,
      date: jourIso(jour.date),
      libelle: jour.label,
      chome: jour.observed,
    })),
  };
}

/** Le journal porte le calendrier, pas la liste de ses jours. */
function sansJours(fiche: CalendrierFeriesFiche): Omit<CalendrierFeriesFiche, 'jours'> {
  const { jours: _jours, ...reste } = fiche;
  return reste;
}

/**
 * Une moyenne en **centièmes**, arrondie, jamais un flottant.
 *
 * La règle du projet interdit le flottant pour un calcul métier, et une
 * moyenne est précisément l'endroit où il s'invite. L'écran divise par cent.
 */
function moyenneEnCentiemes(total: number, effectif: number): number {
  if (effectif === 0) return 0;
  return Math.round((total * 100) / effectif);
}

/** Une colonne `date` de PostgreSQL : un jour, lu en UTC comme il a été écrit. */
function jourIso(valeur: Date): string {
  return valeur.toISOString().slice(0, 10);
}
