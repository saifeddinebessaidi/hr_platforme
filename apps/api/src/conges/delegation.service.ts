import { Injectable } from '@nestjs/common';
import {
  NOTIFICATION_TYPES,
  PERMISSIONS,
  REFUS_DELEGATION,
  delegationActive,
  etatDelegation,
  refusDeDelegation,
  type AgissantPour,
  type CreerDelegationInput,
  type CreerDelegationPourAutruiInput,
  type Delegation,
  type RefusDelegation,
} from '@hrp/shared';
import { runWithoutAuthzScope } from '../authz/authz-context';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';
import { requireTenantId } from '../common/tenant/tenant-context';
import { compteUtilisable } from '../workflow/population.service';
import { jourCourant } from './solde.service';

const logger = createLogger('delegation');

const SELECTION = {
  id: true,
  domain: true,
  delegatorUserId: true,
  delegateUserId: true,
  startsOn: true,
  endsOn: true,
  createdAt: true,
  createdByUserId: true,
  revokedAt: true,
} as const;

interface LigneDelegation {
  id: string;
  domain: 'CONGES';
  delegatorUserId: string;
  delegateUserId: string;
  startsOn: Date;
  endsOn: Date;
  createdAt: Date;
  createdByUserId: string | null;
  revokedAt: Date | null;
}

function jour(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function periodeDe(ligne: LigneDelegation): {
  debut: string;
  fin: string;
  revoqueeLe: string | null;
} {
  return {
    debut: jour(ligne.startsOn),
    fin: jour(ligne.endsOn),
    revoqueeLe: ligne.revokedAt?.toISOString() ?? null,
  };
}

/**
 * Délégation de la validation des congés (HRP-127, `EXI-CON-06`).
 *
 * **Aucune table d'état** : active, expirée, révoquée se déduisent des
 * dates et de `revoked_at`, relues à chaque résolution et à chaque décision.
 * La seule tâche de fond (`DelegationsWorker`) **prévient** de la prise
 * d'effet (`CA-5`) ; elle ne fait expirer rien.
 *
 * **Hors portée d'autorisation** pour lire les délégations : ce sont des
 * lignes de **comptes**, pas de dossiers, et la question « qui remplace mon
 * manager ? » ne doit pas dépendre de ce que l'appelant a le droit de lire
 * (`HRP-063`, même raison pour la désignation).
 */
@Injectable()
export class DelegationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly attributions: RoleAssignmentService,
  ) {}

  // -------------------------------------------------------------------------
  // Lectures au service de la résolution et de la décision
  // -------------------------------------------------------------------------

  /**
   * La délégation **active aujourd'hui** que ce compte a donnée, avec un
   * délégataire au compte utilisable — ou `null`. Une seule par
   * construction : le chevauchement est refusé deux fois.
   */
  async remplacantDe(
    delegantUserId: string,
  ): Promise<{ delegationId: string; userId: string } | null> {
    const aujourdhui = new Date(`${jourCourant()}T00:00:00Z`);
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.delegation.findFirst({
          where: {
            tenantId: requireTenantId(),
            domain: 'CONGES',
            delegatorUserId: delegantUserId,
            revokedAt: null,
            startsOn: { lte: aujourdhui },
            endsOn: { gte: aujourdhui },
          },
          select: { id: true, delegateUserId: true, delegate: { select: { status: true } } },
        }),
    );
    if (!ligne || !compteUtilisable(ligne.delegate.status)) return null;
    return { delegationId: ligne.id, userId: ligne.delegateUserId };
  }

  /** Les délégants dont ce compte tient la place **aujourd'hui**. */
  async delegantsActifs(delegataireUserId: string): Promise<AgissantPour[]> {
    const aujourdhui = new Date(`${jourCourant()}T00:00:00Z`);
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.delegation.findMany({
          where: {
            tenantId: requireTenantId(),
            domain: 'CONGES',
            delegateUserId: delegataireUserId,
            revokedAt: null,
            startsOn: { lte: aujourdhui },
            endsOn: { gte: aujourdhui },
          },
          select: { id: true, delegatorUserId: true },
        }),
    );
    return lignes.map((l) => ({ delegationId: l.id, delegantUserId: l.delegatorUserId }));
  }

  /**
   * `CA-1` — la délégation par laquelle cet acteur peut trancher la demande
   * de ce dossier, ou `null`.
   *
   * **Une seule définition de « l'équipe du délégant »** : les dossiers dont
   * il est le manager direct **aujourd'hui** — la même que celle de
   * `equipeDirecte`, et c'est pourquoi le délégant lui-même n'y figure
   * jamais (`CA-4`) : sa propre demande remonte à son propre manager.
   */
  async couvrant(employeId: string, acteurUserId: string | null): Promise<AgissantPour | null> {
    if (acteurUserId === null) return null;
    const delegants = await this.delegantsActifs(acteurUserId);
    if (delegants.length === 0) return null;

    const dossier = await this.dossier(employeId);
    if (!dossier?.managerUserId) return null;
    // La règle absolue avant tout : le délégataire ne tranche jamais la sienne.
    if (dossier.userId === acteurUserId) return null;
    return delegants.find((d) => d.delegantUserId === dossier.managerUserId) ?? null;
  }

  /**
   * Pourquoi la délégation **ne couvre pas** — `CA-2`, `CA-4` — ou `null`
   * quand l'acteur n'a aucune relation de délégation avec ce dossier.
   *
   * Posée **seulement sur le chemin d'échec** (`HRP-085`, même partage) :
   * un délégataire sait que la demande existe — sa notification la lui a
   * montrée —, et lui répondre 404 serait un mensonge ; à tout autre, la
   * demande hors portée reste un 404 sans trace.
   */
  async refusDeCouverture(
    employeId: string,
    acteurUserId: string | null,
  ): Promise<RefusDelegation | null> {
    if (acteurUserId === null) return null;
    const dossier = await this.dossier(employeId);
    if (!dossier) return null;

    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.delegation.findMany({
          where: {
            tenantId: requireTenantId(),
            domain: 'CONGES',
            delegateUserId: acteurUserId,
            delegatorUserId: {
              in: [dossier.managerUserId, dossier.userId].filter((v): v is string => v !== null),
            },
          },
          select: SELECTION,
        }),
    );
    const aujourdhui = jourCourant();

    // `CA-4` — la demande du délégant lui-même, pendant que la délégation court.
    if (
      dossier.userId !== null &&
      lignes.some(
        (l) => l.delegatorUserId === dossier.userId && delegationActive(periodeDe(l), aujourdhui),
      )
    ) {
      return REFUS_DELEGATION.DEMANDE_DU_DELEGANT;
    }

    // `CA-2` — une délégation qui a couvert ce dossier, mais plus aujourd'hui.
    const terminee = lignes.some((l) => {
      if (l.delegatorUserId !== dossier.managerUserId) return false;
      const etat = etatDelegation(periodeDe(l), aujourdhui);
      return etat === 'EXPIREE' || etat === 'REVOQUEE';
    });
    return terminee ? REFUS_DELEGATION.EXPIREE : null;
  }

  /** Les noms, pour l'écran et les notifications. Hors portée, comme le reste. */
  async nomDe(userId: string): Promise<string> {
    return (await this.noms([userId])).get(userId) ?? '';
  }

  // -------------------------------------------------------------------------
  // CA-6 — consulter, créer, révoquer
  // -------------------------------------------------------------------------

  /** Les miennes : données ou reçues. */
  async miennes(userId: string): Promise<Delegation[]> {
    return this.lister(
      { OR: [{ delegatorUserId: userId }, { delegateUserId: userId }] },
      userId,
      false,
    );
  }

  /** Celles de toute l'entreprise (`conges.delegation.administrer`). */
  async entreprise(userId: string): Promise<Delegation[]> {
    return this.lister({}, userId, true);
  }

  /** Le délégant est l'appelant : il désigne son remplaçant. */
  async creerPourSoi(entree: CreerDelegationInput, acteurUserId: string): Promise<Delegation> {
    return this.creer(acteurUserId, entree, acteurUserId);
  }

  /** Les RH désignent le délégant : un manager parti sans avoir prévu. */
  async creerPourAutrui(
    entree: CreerDelegationPourAutruiInput,
    acteurUserId: string,
  ): Promise<Delegation> {
    const delegant = await this.compteDuDossier(entree.delegantEmployeId, 'delegantEmployeId');
    return this.creer(delegant, entree, acteurUserId);
  }

  /**
   * `CA-6` — la révocation prend effet **immédiatement**, parce qu'aucune
   * décision ne lit autre chose que `revoked_at` et la date du jour. Les
   * demandes déjà tranchées par délégation **restent tranchées** (`CA-8`) :
   * révoquer retire un droit pour l'avenir, il ne défait pas un geste passé.
   */
  async revoquer(id: string, acteurUserId: string, administrateur: boolean): Promise<Delegation> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.delegation.findFirst({
          where: { id, tenantId: requireTenantId() },
          select: SELECTION,
        }),
    );
    // Ni la sienne ni un droit d'administrer : elle n'existe pas pour lui.
    if (!ligne || (!administrateur && ligne.delegatorUserId !== acteurUserId)) {
      throw ApiException.notFound('delegation');
    }
    const etat = etatDelegation(periodeDe(ligne as LigneDelegation), jourCourant());
    if (etat === 'EXPIREE' || etat === 'REVOQUEE') {
      throw ApiException.conflict('delegation already over', [
        { field: 'statut', rule: REFUS_DELEGATION.TERMINEE, params: { etat } },
      ]);
    }

    await this.prisma.db.$transaction(async (tx) => {
      // Conditionné à « pas encore révoquée » : deux révocations simultanées
      // n'écrivent qu'une fois (`HRP-062`).
      const fait = await tx.delegation.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: new Date(), revokedByUserId: acteurUserId },
      });
      if (fait.count === 0) {
        throw ApiException.conflict('delegation already over', [
          { field: 'statut', rule: REFUS_DELEGATION.TERMINEE, params: { etat: 'REVOQUEE' } },
        ]);
      }
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.REVOQUER_DELEGATION,
          resourceType: AUDIT_RESOURCES.DELEGATION,
          resourceId: id,
          actorUserId: acteurUserId,
          before: { etat },
          after: {
            etat: 'REVOQUEE',
            delegantUserId: ligne.delegatorUserId,
            delegataireUserId: ligne.delegateUserId,
          },
        },
        tx,
      );
    });

    const [vue] = await this.lister({ id }, acteurUserId, administrateur);
    if (!vue) throw ApiException.notFound('delegation');
    return vue;
  }

  // -------------------------------------------------------------------------
  // CA-5 — la prise d'effet, annoncée une fois
  // -------------------------------------------------------------------------

  /**
   * Prévient le délégataire et l'équipe du délégant, **une fois**.
   *
   * On **réserve d'abord, on envoie ensuite** (`HRP-046`, `HRP-093`) : un
   * `updateMany` conditionné à « pas encore annoncée, commencée, ni révoquée
   * ni échue » fait que deux passages simultanés — la création du jour et la
   * tâche — n'envoient qu'une fois. Rend `true` si c'est ce passage qui a
   * annoncé.
   */
  async annoncerPriseDEffet(delegationId: string): Promise<boolean> {
    const aujourdhui = new Date(`${jourCourant()}T00:00:00Z`);
    const reservation = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.delegation.updateMany({
          where: {
            id: delegationId,
            effectNotifiedAt: null,
            revokedAt: null,
            startsOn: { lte: aujourdhui },
            endsOn: { gte: aujourdhui },
          },
          data: { effectNotifiedAt: new Date() },
        }),
    );
    if (reservation.count === 0) return false;

    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.delegation.findUniqueOrThrow({
          where: { id: delegationId },
          select: SELECTION,
        }),
    );
    const noms = await this.noms([ligne.delegatorUserId, ligne.delegateUserId]);
    const debut = jour(ligne.startsOn);
    const fin = jour(ligne.endsOn);

    try {
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.CONGES_DELEGATION_RECUE,
        destinataires: [ligne.delegateUserId],
        resourceId: ligne.id,
        variables: { delegant: noms.get(ligne.delegatorUserId) ?? '', debut, fin },
      });

      // L'équipe : les dossiers dont le délégant est le manager **aujourd'hui**,
      // partis exclus — la même population que celle que la délégation couvre.
      const equipe = await runWithoutAuthzScope(
        async () =>
          await this.prisma.db.employee.findMany({
            where: {
              manager: { userId: ligne.delegatorUserId },
              status: { not: 'LEFT' },
              userId: { not: null },
            },
            select: { userId: true },
          }),
      );
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.CONGES_DELEGATION_EQUIPE,
        destinataires: equipe
          .map((e) => e.userId)
          .filter((u): u is string => u !== null && u !== ligne.delegateUserId),
        resourceId: ligne.id,
        variables: { delegataire: noms.get(ligne.delegateUserId) ?? '', debut, fin },
      });
    } catch (cause: unknown) {
      // La réservation reste : une annonce manquée ne se rejoue pas, et
      // c'est un gap déclaré (`HRP-126`, même limite).
      logger.error('annonce de délégation non envoyée', {
        error: (cause as Error).message,
        delegationId,
      });
    }
    return true;
  }

  /**
   * `CA-8` — le délégant apprend qu'une demande a été tranchée en son nom.
   * Hors transaction (`HRP-060`) : la décision est prise, l'annonce suit.
   */
  async informerDuGeste(
    agissantPour: AgissantPour,
    demandeId: string,
    delegataireUserId: string,
  ): Promise<void> {
    try {
      await this.notifications.envoyer({
        type: NOTIFICATION_TYPES.CONGES_DECISION_PAR_DELEGATION,
        destinataires: [agissantPour.delegantUserId],
        resourceId: demandeId,
        variables: { delegataire: await this.nomDe(delegataireUserId) },
      });
    } catch (cause: unknown) {
      logger.error('information du délégant non envoyée', {
        error: (cause as Error).message,
        demandeId,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private async creer(
    delegantUserId: string,
    entree: CreerDelegationInput,
    acteurUserId: string,
  ): Promise<Delegation> {
    const delegataire = await this.compteDuDossier(
      entree.delegataireEmployeId,
      'delegataireEmployeId',
    );
    const aujourdhui = jourCourant();

    const existantes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.delegation.findMany({
          where: {
            tenantId: requireTenantId(),
            domain: 'CONGES',
            revokedAt: null,
            endsOn: { gte: new Date(`${aujourdhui}T00:00:00Z`) },
            OR: [
              { delegatorUserId: { in: [delegantUserId, delegataire] } },
              { delegateUserId: { in: [delegantUserId, delegataire] } },
            ],
          },
          select: SELECTION,
        }),
    );

    const refus = refusDeDelegation(
      { delegantUserId, delegataireUserId: delegataire, debut: entree.debut, fin: entree.fin },
      existantes.map((l) => ({
        ...periodeDe(l as LigneDelegation),
        delegantUserId: l.delegatorUserId,
        delegataireUserId: l.delegateUserId,
      })),
      aujourdhui,
    );
    if (refus !== null) {
      // La saisie mal formée en 422, la situation en 409 (`HRP-061`, `HRP-076`).
      const situation =
        refus === REFUS_DELEGATION.CHAINE || refus === REFUS_DELEGATION.CHEVAUCHEMENT;
      const detail = [
        { field: situation ? 'delegataireEmployeId' : champDuRefus(refus), rule: refus },
      ];
      throw situation
        ? ApiException.conflict('delegation refused', detail)
        : ApiException.validation(detail);
    }

    /*
     * La délégation **étend un périmètre**, elle ne prête pas un droit : le
     * délégataire doit déjà détenir `conges.demande.valider`, en n'importe
     * quelle portée. Sans cela, la route de décision — qui déclare cette
     * permission (`HRP-017`) — lui répondrait 403 le jour où on compte sur
     * lui, c'est-à-dire trop tard pour que personne s'en aperçoive.
     */
    const statut = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.user.findUnique({
          where: { id: delegataire },
          select: { status: true },
        }),
    );
    if (!compteUtilisable(statut?.status)) {
      throw ApiException.validation([
        { field: 'delegataireEmployeId', rule: REFUS_DELEGATION.COMPTE_INUTILISABLE },
      ]);
    }
    const droits = await this.attributions.effectiveRightsFor(delegataire);
    if (droits.get(PERMISSIONS.CONGES_DEMANDE_VALIDER) === undefined) {
      throw ApiException.validation([
        { field: 'delegataireEmployeId', rule: REFUS_DELEGATION.SANS_DROIT },
      ]);
    }

    const creee = await this.prisma.db.$transaction(async (tx) => {
      const ligne = await tx.delegation.create({
        data: {
          tenantId: requireTenantId(),
          domain: 'CONGES',
          delegatorUserId: delegantUserId,
          delegateUserId: delegataire,
          startsOn: new Date(`${entree.debut}T00:00:00Z`),
          endsOn: new Date(`${entree.fin}T00:00:00Z`),
          createdByUserId: acteurUserId,
        },
        select: { id: true },
      });
      await this.audit.consigner(
        {
          action: AUDIT_ACTIONS.CREER,
          resourceType: AUDIT_RESOURCES.DELEGATION,
          resourceId: ligne.id,
          actorUserId: acteurUserId,
          before: null,
          after: {
            domaine: 'CONGES',
            delegantUserId,
            delegataireUserId: delegataire,
            debut: entree.debut,
            fin: entree.fin,
          },
        },
        tx,
      );
      return ligne;
    });

    // `CA-5` — une délégation qui commence aujourd'hui s'annonce tout de
    // suite ; une délégation à venir, le jour venu, par la tâche.
    await this.annoncerPriseDEffet(creee.id);

    const [vue] = await this.lister(
      { id: creee.id },
      acteurUserId,
      acteurUserId !== delegantUserId,
    );
    if (!vue) throw ApiException.notFound('delegation');
    return vue;
  }

  private async lister(
    filtre: Record<string, unknown>,
    appelantUserId: string,
    administrateur: boolean,
  ): Promise<Delegation[]> {
    const lignes = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.delegation.findMany({
          where: { tenantId: requireTenantId(), domain: 'CONGES', ...filtre },
          select: SELECTION,
          orderBy: [{ startsOn: 'desc' }, { id: 'desc' }],
        }),
    );
    const ids = new Set<string>();
    for (const l of lignes) {
      ids.add(l.delegatorUserId);
      ids.add(l.delegateUserId);
      if (l.createdByUserId) ids.add(l.createdByUserId);
    }
    const noms = await this.noms([...ids]);
    const aujourdhui = jourCourant();

    return lignes.map((l) => {
      const periode = periodeDe(l as LigneDelegation);
      const etat = etatDelegation(periode, aujourdhui);
      const enCours = etat === 'A_VENIR' || etat === 'ACTIVE';
      return {
        id: l.id,
        domaine: 'CONGES',
        delegant: { userId: l.delegatorUserId, nom: noms.get(l.delegatorUserId) ?? '' },
        delegataire: { userId: l.delegateUserId, nom: noms.get(l.delegateUserId) ?? '' },
        debut: periode.debut,
        fin: periode.fin,
        etat,
        creeeLe: l.createdAt.toISOString(),
        creeeParNom: l.createdByUserId ? (noms.get(l.createdByUserId) ?? null) : null,
        revoqueeLe: periode.revoqueeLe,
        // Le délégant révoque la sienne ; les RH toutes. Le délégataire ne
        // révoque pas : renoncer se dit au délégant, qui en désigne un autre.
        actions: { revoquer: enCours && (administrateur || l.delegatorUserId === appelantUserId) },
      };
    });
  }

  private async dossier(
    employeId: string,
  ): Promise<{ userId: string | null; managerUserId: string | null } | null> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findUnique({
          where: { id: employeId },
          select: { userId: true, manager: { select: { userId: true } } },
        }),
    );
    if (!ligne) return null;
    return { userId: ligne.userId, managerUserId: ligne.manager?.userId ?? null };
  }

  /** Le compte d'un dossier désigné à l'écran. Hors portée : on désigne, on ne lit pas. */
  private async compteDuDossier(employeId: string, champ: string): Promise<string> {
    const ligne = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findUnique({
          where: { id: employeId },
          select: { userId: true },
        }),
    );
    if (!ligne) throw ApiException.notFound('employe');
    if (!ligne.userId)
      throw ApiException.validation([{ field: champ, rule: REFUS_DELEGATION.SANS_COMPTE }]);
    return ligne.userId;
  }

  private async noms(userIds: readonly string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const dossiers = await runWithoutAuthzScope(
      async () =>
        await this.prisma.db.employee.findMany({
          where: { userId: { in: [...userIds] } },
          select: { userId: true, firstName: true, lastName: true },
        }),
    );
    const noms = new Map<string, string>();
    for (const d of dossiers) if (d.userId) noms.set(d.userId, `${d.firstName} ${d.lastName}`);
    return noms;
  }
}

function champDuRefus(refus: RefusDelegation): string {
  switch (refus) {
    case REFUS_DELEGATION.SOI_MEME:
      return 'delegataireEmployeId';
    case REFUS_DELEGATION.DATES:
    case REFUS_DELEGATION.TROP_LONGUE:
      return 'fin';
    default:
      return 'debut';
  }
}
