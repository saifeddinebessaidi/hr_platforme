import { Injectable } from '@nestjs/common';
import {
  CHAMPS_SOUS_VALIDATION,
  NOTIFICATION_TYPES,
  PERMISSIONS,
  REFUS_CHANGEMENT,
  avantDe,
  differenceStructurelle,
  verdictDecisionChangement,
  type ChampSousValidation,
  type ChangementDossier,
  type ChangementsQuery,
  type EffetInput,
  type LigneChangement,
  type StatutChangement,
  type ValeursStructurelles,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type Valeurs } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { requireTenantId } from '../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { PopulationService } from '../workflow/population.service';
import { EmployesService, etatStructurel, type TransactionModification } from './employes.service';

const logger = createLogger('ChangementsDossierService');

/** Une demande prête à être enregistrée : tout est vérifié, rien n'est écrit. */
export interface ChangementPrepare {
  employeId: string;
  avant: ValeursStructurelles;
  changes: ValeursStructurelles;
  effet: EffetInput;
}

/** Ce que le centre d'actions RH lit : une file, sans rien d'autre. */
export interface ChangementEnAttente {
  id: string;
  employeId: string;
  /** Le compte qui a déposé la demande — il ne peut pas la trancher. */
  demandeurId: string;
  creeLe: Date;
}

type LigneDemande = {
  id: string;
  employeeId: string;
  before: unknown;
  changes: unknown;
  effectiveOn: Date | null;
  requestReason: string | null;
  status: StatutChangement;
  requestedByUserId: string;
  decidedByUserId: string | null;
  decidedAt: Date | null;
  decisionReason: string | null;
  createdAt: Date;
  employee: { firstName: string; lastName: string; employeeNumber: string };
};

const SELECTION = {
  id: true,
  employeeId: true,
  before: true,
  changes: true,
  effectiveOn: true,
  requestReason: true,
  status: true,
  requestedByUserId: true,
  decidedByUserId: true,
  decidedAt: true,
  decisionReason: true,
  createdAt: true,
  employee: { select: { firstName: true, lastName: true, employeeNumber: true } },
} as const;

/**
 * Changements structurants à quatre yeux.
 *
 * **Demander et appliquer sont deux gestes.** La modification d'une fiche
 * (`PATCH /employes/:id`) ne porte plus elle-même poste, département, site,
 * grade ni manager : elle ouvre ici une demande, et une autre personne
 * détenant `employes.changement.approuver` l'applique en l'approuvant.
 *
 * **L'application emprunte `EmployesService.modifier`**, le chemin de toute
 * modification — historique professionnel, effet différé, refus de boucle
 * **rejoué au jour de l'approbation**, abonnés du dossier (`HRP-088`). Le
 * passage à `APPROUVEE` est écrit en tête de sa transaction : un changement
 * refusé à l'application défait aussi l'approbation.
 *
 * **Nul ne tranche sa propre demande** : 403 consigné ici, `CHECK` en base.
 */
@Injectable()
export class ChangementsDossierService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly employes: EmployesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly population: PopulationService,
  ) {}

  // -------------------------------------------------------------------------
  // Demander
  // -------------------------------------------------------------------------

  /**
   * Vérifie une demande **sans rien écrire** — ou rend `null` quand rien ne
   * change réellement (le formulaire renvoie le dossier entier).
   *
   * Appelée avant l'enregistrement des autres champs de la fiche : une
   * demande refusée (déjà en attente, boucle, rattachement archivé) ne doit
   * pas laisser derrière elle la moitié de la saisie enregistrée.
   */
  async preparer(
    employeId: string,
    structurels: ValeursStructurelles,
    effet: EffetInput,
  ): Promise<ChangementPrepare | null> {
    const employe = await this.prisma.db.employee.findFirst({
      where: { id: employeId },
      select: {
        jobTitle: true,
        departmentId: true,
        teamId: true,
        jobRoleId: true,
        siteId: true,
        gradeId: true,
        managerId: true,
      },
    });
    if (!employe) throw ApiException.notFound('employee');

    const actuel = etatStructurel(employe);
    const demandes = differenceStructurelle(actuel, structurels);
    if (Object.keys(demandes).length === 0) return null;
    // Les conséquences font partie de la demande : l'approbateur doit lire
    // que changer de département retire l'équipe et le rôle.
    const changes = differenceStructurelle(
      actuel,
      await this.employes.resoudreAffectation(actuel, demandes),
    );
    if (Object.keys(changes).length === 0) return null;

    const enAttente = await this.prisma.db.employeeChangeRequest.findFirst({
      where: { employeeId: employeId, status: 'EN_ATTENTE' },
      select: { id: true },
    });
    if (enAttente) this.refuserDejaEnAttente(enAttente.id);

    await this.employes.verifierStructurels(employeId, changes);

    return { employeId, avant: avantDe(actuel, changes), changes, effet };
  }

  /** Enregistre une demande préparée, puis avertit les approbateurs. */
  async enregistrer(prepare: ChangementPrepare, demandeurId: string): Promise<ChangementDossier> {
    let id: string;
    try {
      id = await this.prisma.db.$transaction(async (tx) => {
        const ligne = await tx.employeeChangeRequest.create({
          data: {
            tenantId: requireTenantId(),
            employeeId: prepare.employeId,
            before: prepare.avant as object,
            changes: prepare.changes as object,
            effectiveOn:
              prepare.effet.dateEffet === undefined
                ? null
                : new Date(`${prepare.effet.dateEffet}T00:00:00.000Z`),
            requestReason: prepare.effet.motif ?? null,
            requestedByUserId: demandeurId,
          },
          select: { id: true },
        });
        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.CHANGEMENT_DOSSIER,
            resourceId: ligne.id,
            action: AUDIT_ACTIONS.DEMANDER_CHANGEMENT,
            before: { employeId: prepare.employeId, ...prepare.avant } as Valeurs,
            after: { employeId: prepare.employeId, ...prepare.changes } as Valeurs,
            reason: prepare.effet.motif ?? null,
          },
          tx,
        );
        return ligne.id;
      });
    } catch (erreur) {
      // La file des demandes est tenue par un index partiel : deux demandes
      // concurrentes sur le même dossier, la seconde perd (`HRP-062`).
      if ((erreur as { code?: unknown }).code === 'P2002') this.refuserDejaEnAttente(null);
      throw erreur;
    }

    const changement = await this.lire(id, demandeurId);

    // Hors transaction : une panne du canal de notification ne doit pas
    // faire perdre la demande (`HRP-060`).
    const approbateurs = (
      await this.population.detenteursEntreprise(PERMISSIONS.EMPLOYES_CHANGEMENT_APPROUVER)
    ).filter((userId) => userId !== demandeurId);
    await this.notifier(() =>
      this.notifications.envoyer({
        type: NOTIFICATION_TYPES.EMPLOYES_CHANGEMENT_A_APPROUVER,
        destinataires: approbateurs,
        variables: { employe: nomEmploye(changement) },
        resourceId: id,
      }),
    );

    return changement;
  }

  // -------------------------------------------------------------------------
  // Lire
  // -------------------------------------------------------------------------

  /**
   * La file — sous la portée de la permission que la route déclare : un
   * responsable RH porté sur un site lit les demandes de son site.
   */
  async lister(query: ChangementsQuery, acteurId: string): Promise<ChangementDossier[]> {
    const lignes = await this.prisma.db.employeeChangeRequest.findMany({
      where: { status: query.statut ?? 'EN_ATTENTE' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 500,
      select: SELECTION,
    });
    return this.projeter(lignes as LigneDemande[], acteurId);
  }

  async lire(id: string, acteurId: string): Promise<ChangementDossier> {
    const ligne = await this.exiger(id);
    const [changement] = await this.projeter([ligne], acteurId);
    return changement as ChangementDossier;
  }

  /** La demande en attente d'un dossier, pour le bandeau de la fiche. */
  async enAttentePour(employeId: string, acteurId: string): Promise<ChangementDossier | null> {
    const ligne = await this.prisma.db.employeeChangeRequest.findFirst({
      where: { employeeId: employeId, status: 'EN_ATTENTE' },
      select: SELECTION,
    });
    if (!ligne) return null;
    const [changement] = await this.projeter([ligne as LigneDemande], acteurId);
    return changement ?? null;
  }

  /**
   * Les demandes en attente, **sous la portée de l'appelant**, les plus
   * anciennes d'abord — pour le centre d'actions RH, qui n'a besoin que de
   * l'âge de chacune.
   */
  async enAttente(): Promise<ChangementEnAttente[]> {
    const lignes = await this.prisma.db.employeeChangeRequest.findMany({
      where: { status: 'EN_ATTENTE' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, employeeId: true, requestedByUserId: true, createdAt: true },
    });
    return lignes.map((l) => ({
      id: l.id,
      employeId: l.employeeId,
      demandeurId: l.requestedByUserId,
      creeLe: l.createdAt,
    }));
  }

  // -------------------------------------------------------------------------
  // Trancher
  // -------------------------------------------------------------------------

  async approuver(id: string, acteurId: string): Promise<ChangementDossier> {
    const ligne = await this.exiger(id);
    await this.exigerDecidable(ligne, acteurId);

    const effet: EffetInput = {
      ...(ligne.effectiveOn === null ? {} : { dateEffet: jour(ligne.effectiveOn) }),
      ...(ligne.requestReason === null ? {} : { motif: ligne.requestReason }),
    };

    await this.employes.modifier(
      ligne.employeeId,
      ligne.changes as ValeursStructurelles,
      effet,
      async (tx) => {
        await this.trancherDans(tx, ligne, acteurId, 'APPROUVEE', null);
      },
    );

    const changement = await this.lire(id, acteurId);
    await this.notifier(() =>
      this.notifications.envoyer({
        type: NOTIFICATION_TYPES.EMPLOYES_CHANGEMENT_APPROUVE,
        destinataires: [ligne.requestedByUserId],
        variables: { employe: nomEmploye(changement) },
        resourceId: ligne.employeeId,
      }),
    );
    return changement;
  }

  async rejeter(id: string, acteurId: string, motif: string): Promise<ChangementDossier> {
    const ligne = await this.exiger(id);
    await this.exigerDecidable(ligne, acteurId);

    await this.prisma.db.$transaction(async (tx) => {
      await this.trancherDans(
        tx as unknown as TransactionModification,
        ligne,
        acteurId,
        'REJETEE',
        motif,
      );
    });

    const changement = await this.lire(id, acteurId);
    await this.notifier(() =>
      this.notifications.envoyer({
        type: NOTIFICATION_TYPES.EMPLOYES_CHANGEMENT_REJETE,
        destinataires: [ligne.requestedByUserId],
        variables: { employe: nomEmploye(changement), motif },
        resourceId: ligne.employeeId,
      }),
    );
    return changement;
  }

  /**
   * Retrait par son auteur — et par lui seul : un tiers qui veut l'écarter la
   * rejette, avec un motif.
   */
  async annuler(id: string, acteurId: string): Promise<ChangementDossier> {
    const ligne = await this.exiger(id);
    if (ligne.requestedByUserId !== acteurId) {
      throw ApiException.forbidden('Only the requester can withdraw a change request', [
        { field: 'demandeur', rule: REFUS_CHANGEMENT.ANNULATION_RESERVEE },
      ]);
    }
    if (ligne.status !== 'EN_ATTENTE') this.refuserDejaTraitee(ligne.status);

    await this.prisma.db.$transaction(async (tx) => {
      const { count } = await tx.employeeChangeRequest.updateMany({
        where: { id, status: 'EN_ATTENTE' },
        data: { status: 'ANNULEE', decidedAt: new Date() },
      });
      if (count === 0) this.refuserDejaTraitee(null);
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.CHANGEMENT_DOSSIER,
          resourceId: id,
          action: AUDIT_ACTIONS.ANNULER_CHANGEMENT,
          before: { statut: 'EN_ATTENTE' },
          after: { statut: 'ANNULEE', employeId: ligne.employeeId },
        },
        tx,
      );
    });

    return this.lire(id, acteurId);
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  /**
   * Le passage du statut, **conditionné au statut de départ** et atomique en
   * base (`HRP-062`) : de deux approbateurs simultanés, un seul tranche.
   */
  private async trancherDans(
    tx: TransactionModification,
    ligne: LigneDemande,
    acteurId: string,
    statut: 'APPROUVEE' | 'REJETEE',
    motif: string | null,
  ): Promise<void> {
    const { count } = await tx.employeeChangeRequest.updateMany({
      where: { id: ligne.id, status: 'EN_ATTENTE' },
      data: {
        status: statut,
        decidedByUserId: acteurId,
        decidedAt: new Date(),
        decisionReason: motif,
      },
    });
    if (count === 0) this.refuserDejaTraitee(null);

    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.CHANGEMENT_DOSSIER,
        resourceId: ligne.id,
        action:
          statut === 'APPROUVEE'
            ? AUDIT_ACTIONS.APPROUVER_CHANGEMENT
            : AUDIT_ACTIONS.REJETER_CHANGEMENT,
        before: { statut: 'EN_ATTENTE', ...(ligne.before as Valeurs) },
        after: {
          statut,
          employeId: ligne.employeeId,
          demandeur: ligne.requestedByUserId,
          ...(ligne.changes as Valeurs),
        },
        reason: motif,
      },
      tx,
    );
  }

  private async exigerDecidable(ligne: LigneDemande, acteurId: string): Promise<void> {
    const verdict = verdictDecisionChangement(ligne.status, ligne.requestedByUserId, acteurId);
    if (verdict === 'DEJA_TRAITEE') this.refuserDejaTraitee(ligne.status);
    if (verdict === 'PROPRE_DEMANDE') {
      // Consigné : « a-t-il essayé d'approuver sa propre mutation ? » est ce
      // qu'un contrôle vient vérifier (`HRP-106`, même arbitrage).
      await this.audit.consignerDetache({
        resourceType: AUDIT_RESOURCES.CHANGEMENT_DOSSIER,
        resourceId: ligne.id,
        action: AUDIT_ACTIONS.ACCES_REFUSE,
        after: { regle: REFUS_CHANGEMENT.PROPRE_DEMANDE, employeId: ligne.employeeId },
      });
      throw ApiException.forbidden('A change request cannot be decided by its requester', [
        { field: 'demandeur', rule: REFUS_CHANGEMENT.PROPRE_DEMANDE },
      ]);
    }
  }

  /** La demande, ou 404 : hors entreprise ou hors portée, elle n'existe pas. */
  private async exiger(id: string): Promise<LigneDemande> {
    const ligne = await this.prisma.db.employeeChangeRequest.findFirst({
      where: { id },
      select: SELECTION,
    });
    if (!ligne) throw ApiException.notFound('employee_change_request');
    return ligne as LigneDemande;
  }

  private refuserDejaEnAttente(existante: string | null): never {
    throw ApiException.conflict('A change request is already pending for this employee', [
      {
        field: 'statut',
        rule: REFUS_CHANGEMENT.DEJA_EN_ATTENTE,
        ...(existante === null ? {} : { params: { changementId: existante } }),
      },
    ]);
  }

  private refuserDejaTraitee(statut: StatutChangement | null): never {
    throw ApiException.conflict('This change request has already been decided', [
      {
        field: 'statut',
        rule: REFUS_CHANGEMENT.DEJA_TRAITEE,
        ...(statut === null ? {} : { params: { statut } }),
      },
    ]);
  }

  private async notifier(envoi: () => Promise<unknown>): Promise<void> {
    try {
      await envoi();
    } catch (erreur) {
      logger.error('notification de changement non envoyée', {
        erreur: erreur instanceof Error ? erreur.message : String(erreur),
      });
    }
  }

  /**
   * Libellés résolus **en une passe** pour toute la liste : départements,
   * sites, grades, managers et comptes. Hors portée — un nom de département
   * ou de manager est ce que l'annuaire montre déjà à tout le monde
   * (`HRP-041`) —, mais l'isolation par entreprise, elle, tient.
   */
  private async projeter(lignes: LigneDemande[], acteurId: string): Promise<ChangementDossier[]> {
    const ids = (champ: ChampSousValidation): string[] => {
      const valeurs = new Set<string>();
      for (const ligne of lignes) {
        for (const source of [ligne.before, ligne.changes] as ValeursStructurelles[]) {
          const valeur = source[champ];
          if (typeof valeur === 'string') valeurs.add(valeur);
        }
      }
      return [...valeurs];
    };
    const comptes = [
      ...new Set(lignes.flatMap((l) => [l.requestedByUserId, l.decidedByUserId]).filter(nonNul)),
    ];

    const [departements, equipes, roles, sites, grades, managers, dossiersComptes, emails] =
      await runWithoutAuthzScope(
        async () =>
          await Promise.all([
            this.prisma.db.department.findMany({
              where: { id: { in: ids('departementId') } },
              select: { id: true, name: true },
            }),
            this.prisma.db.team.findMany({
              where: { id: { in: ids('equipeId') } },
              select: { id: true, name: true },
            }),
            this.prisma.db.jobRole.findMany({
              where: { id: { in: ids('roleId') } },
              select: { id: true, name: true },
            }),
            this.prisma.db.site.findMany({
              where: { id: { in: ids('siteId') } },
              select: { id: true, name: true },
            }),
            this.prisma.db.grade.findMany({
              where: { id: { in: ids('gradeId') } },
              select: { id: true, name: true },
            }),
            this.prisma.db.employee.findMany({
              where: { id: { in: ids('managerId') } },
              select: { id: true, firstName: true, lastName: true },
            }),
            this.prisma.db.employee.findMany({
              where: { userId: { in: comptes } },
              select: { userId: true, firstName: true, lastName: true },
            }),
            this.prisma.db.user.findMany({
              where: { id: { in: comptes } },
              select: { id: true, email: true },
            }),
          ]),
      );

    const libelles: Record<ChampSousValidation, Map<string, string>> = {
      poste: new Map(),
      departementId: new Map(departements.map((d) => [d.id, d.name])),
      equipeId: new Map(equipes.map((e) => [e.id, e.name])),
      roleId: new Map(roles.map((r) => [r.id, r.name])),
      siteId: new Map(sites.map((s) => [s.id, s.name])),
      gradeId: new Map(grades.map((g) => [g.id, g.name])),
      managerId: new Map(managers.map((m) => [m.id, `${m.firstName} ${m.lastName}`])),
    };
    const nomsComptes = new Map<string, string>(emails.map((u) => [u.id, u.email]));
    for (const d of dossiersComptes) {
      if (d.userId) nomsComptes.set(d.userId, `${d.firstName} ${d.lastName}`);
    }

    const libelle = (champ: ChampSousValidation, valeur: unknown): string | null => {
      if (valeur === null || valeur === undefined) return null;
      if (champ === 'poste') return String(valeur);
      return libelles[champ].get(String(valeur)) ?? null;
    };

    return lignes.map((ligne) => {
      const avant = ligne.before as ValeursStructurelles;
      const changes = ligne.changes as ValeursStructurelles;
      const lignesDiff: LigneChangement[] = CHAMPS_SOUS_VALIDATION.filter(
        (champ) => champ in changes,
      ).map((champ) => ({
        champ,
        avant: libelle(champ, avant[champ]),
        apres: libelle(champ, changes[champ]),
      }));
      const verdict = verdictDecisionChangement(ligne.status, ligne.requestedByUserId, acteurId);

      return {
        id: ligne.id,
        employe: {
          id: ligne.employeeId,
          prenom: ligne.employee.firstName,
          nom: ligne.employee.lastName,
          matricule: ligne.employee.employeeNumber,
        },
        statut: ligne.status,
        lignes: lignesDiff,
        dateEffet: ligne.effectiveOn === null ? null : jour(ligne.effectiveOn),
        motifDemande: ligne.requestReason,
        demandeur: {
          id: ligne.requestedByUserId,
          nom: nomsComptes.get(ligne.requestedByUserId) ?? null,
        },
        decideur:
          ligne.decidedByUserId === null
            ? null
            : { id: ligne.decidedByUserId, nom: nomsComptes.get(ligne.decidedByUserId) ?? null },
        decideLe: ligne.decidedAt?.toISOString() ?? null,
        motifRejet: ligne.decisionReason,
        creeLe: ligne.createdAt.toISOString(),
        actions: {
          decider: verdict === 'AUTORISE',
          annuler: ligne.status === 'EN_ATTENTE' && ligne.requestedByUserId === acteurId,
          motif: verdict === 'AUTORISE' ? null : verdict,
        },
      };
    });
  }
}

function nonNul<T>(valeur: T | null): valeur is T {
  return valeur !== null;
}

function jour(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function nomEmploye(changement: ChangementDossier): string {
  return `${changement.employe.prenom} ${changement.employe.nom}`;
}
