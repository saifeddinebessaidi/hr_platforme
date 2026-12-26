import { Injectable } from '@nestjs/common';
import {
  GARDE_DERNIER_PROPRIETAIRE,
  REFUS_COMPTE_DESACTIVE,
  REFUS_SEUL_ADMINISTRATEUR,
  ROLES_ADMINISTRATEUR_PRINCIPAL,
  SCOPES,
  verifierInvariantsAdministration,
  type AdministrateurEntreprise,
  type UserStatut,
} from '@hrp/shared';
import { normalise } from '../auth/auth.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { runWithTenant, runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { InvitationService, type ClientInvitation } from '../users/invitation.service';

const logger = createLogger('console');

const MOTIF_EXEMPTION = 'console opérateur : administrateurs d’une entreprise';

const CODES: string[] = [...ROLES_ADMINISTRATEUR_PRINCIPAL];

/** L'opérateur qui agit. */
interface Operateur {
  userId: string | null;
  roles: readonly string[];
}

/**
 * Les administrateurs d'une entreprise cliente, vus de la console.
 *
 * L'éditeur dit **qui** administre son client ; il ne lit rien d'autre
 * (`HRP-022`). Trois limites le tiennent : seuls les comptes portant un rôle
 * d'administration sont rendus, aucun rôle RH ne s'attribue d'ici, et chaque
 * geste s'écrit dans le journal de l'entreprise concernée.
 */
@Injectable()
export class AdministrateursConsoleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invitations: InvitationService,
    private readonly attributions: RoleAssignmentService,
    private readonly audit: AuditService,
  ) {}

  async lister(tenantId: string): Promise<AdministrateurEntreprise[]> {
    await this.lireEntreprise(tenantId);
    return runWithTenant(tenantId, () => this.lire());
  }

  /**
   * Désigne un administrateur par son adresse.
   *
   * Un compte actif de l'entreprise reçoit les rôles sur-le-champ ; toute
   * autre adresse reçoit une invitation, et la rejouer sur un compte qui
   * attend renvoie le lien — l'ancien cesse alors de fonctionner (`HRP-023`).
   */
  async designer(
    tenantId: string,
    adresse: string,
    operateur: Operateur,
  ): Promise<AdministrateurEntreprise[]> {
    await this.lireEntreprise(tenantId, true);
    const email = normalise(adresse);

    return this.chez(tenantId, operateur, async (acteurId) => {
      await this.prisma.db.$transaction(async (tx) => {
        const compte = await tx.user.findFirst({
          where: { email },
          select: { id: true, status: true },
        });

        // Un accès coupé par l'entreprise ne se rouvre pas depuis l'éditeur.
        if (compte?.status === 'DISABLED') {
          throw ApiException.conflict('account is disabled in this company', [
            { field: 'email', rule: REFUS_COMPTE_DESACTIVE },
          ]);
        }

        if (compte?.status === 'ACTIVE') {
          for (const code of CODES) {
            await this.attributions.assignSystemRole(compte.id, code, SCOPES.ENTREPRISE, null, tx);
          }
        } else {
          const { envoyees, refusees } = await this.invitations.inviter(
            [{ email, roles: CODES.map((code) => ({ code, scope: SCOPES.ENTREPRISE })) }],
            acteurId,
            new Date(),
            tx as ClientInvitation,
          );
          if (envoyees.length === 0) {
            throw ApiException.conflict(
              `Administrator invitation refused: ${refusees[0]?.raison ?? 'unknown'}`,
            );
          }
        }

        const designe = await tx.user.findFirstOrThrow({ where: { email }, select: { id: true } });
        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.ATTRIBUTION,
            resourceId: designe.id,
            action: AUDIT_ACTIONS.MODIFIER,
            actorUserId: acteurId,
            actorRoles: operateur.roles,
            after: { roles: CODES, operateurId: operateur.userId },
            reason: 'administrateur désigné depuis la console opérateur',
          },
          tx,
        );
      });

      logger.info('Administrateur désigné', { tenantId, operateurId: operateur.userId });
      return this.lire();
    });
  }

  /**
   * Retire les rôles d'administration d'un compte.
   *
   * Le compte et ses autres rôles restent. Deux refus : il ne resterait aucun
   * administrateur **désigné**, ou plus aucun **actif** (`HRP-024`) — le
   * remplaçant doit avoir accepté son invitation avant qu'on retire l'ancien.
   */
  async retirer(
    tenantId: string,
    userId: string,
    motif: string,
    operateur: Operateur,
  ): Promise<AdministrateurEntreprise[]> {
    await this.lireEntreprise(tenantId, true);

    return this.chez(tenantId, operateur, async (acteurId) => {
      await this.prisma.db.$transaction(async (tx) => {
        // Deux retraits simultanés verraient chacun l'autre administrateur
        // encore en place : ils passent l'un après l'autre.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`administrateurs:${tenantId}`}, 0))`;

        const comptes = await tx.user.findMany({
          where: { roleAssignments: { some: { role: { code: { in: CODES } } } } },
          select: {
            id: true,
            status: true,
            roleAssignments: { select: { role: { select: { code: true } } } },
          },
        });
        const population = comptes.map((compte) => ({
          userId: compte.id,
          statut: compte.status as UserStatut,
          roles: compte.roleAssignments.map((attribution) => attribution.role.code),
        }));

        const cible = population.find((compte) => compte.userId === userId);
        if (!cible) throw ApiException.notFound('administrator');

        const autres = population.filter(
          (compte) => compte.userId !== userId && compte.statut !== 'DISABLED',
        );
        if (autres.length === 0) {
          throw ApiException.conflict('the company must keep an administrator', [
            { field: 'userId', rule: REFUS_SEUL_ADMINISTRATEUR },
          ]);
        }

        const restants = cible.roles.filter((code) => !CODES.includes(code));
        const refus = verifierInvariantsAdministration(population, { userId, roles: restants });
        if (refus) {
          throw ApiException.conflict(
            refus.regle === GARDE_DERNIER_PROPRIETAIRE
              ? 'the company must keep at least one active owner'
              : 'the company must keep at least one active administrator',
            [{ field: 'userId', rule: refus.regle }],
          );
        }

        await tx.roleAssignment.deleteMany({ where: { userId, role: { code: { in: CODES } } } });

        // Invité pour administrer et rien d'autre : son lien n'ouvre plus rien.
        if (cible.statut === 'INVITED' && restants.length === 0) {
          await tx.invitation.updateMany({
            where: { userId, usedAt: null },
            data: { usedAt: new Date() },
          });
        }

        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.ATTRIBUTION,
            resourceId: userId,
            action: AUDIT_ACTIONS.MODIFIER,
            actorUserId: acteurId,
            actorRoles: operateur.roles,
            before: { roles: cible.roles },
            after: { roles: restants, operateurId: operateur.userId },
            reason: motif,
          },
          tx,
        );
      });

      logger.info('Administrateur retiré', { tenantId, userId, operateurId: operateur.userId });
      return this.lire();
    });
  }

  /** Projection minimale : une adresse et un état, jamais un dossier. */
  private async lire(): Promise<AdministrateurEntreprise[]> {
    const comptes = await this.prisma.db.user.findMany({
      where: { roleAssignments: { some: { role: { code: { in: CODES } } } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        email: true,
        status: true,
        lastLoginAt: true,
        roleAssignments: {
          where: { role: { code: { in: CODES } } },
          select: { role: { select: { code: true } } },
        },
        invitations: {
          where: { usedAt: null },
          orderBy: { expiresAt: 'desc' },
          take: 1,
          select: { expiresAt: true },
        },
      },
    });

    return comptes.map((compte) => ({
      id: compte.id,
      email: compte.email,
      statut: compte.status as UserStatut,
      roles: [...new Set(compte.roleAssignments.map((attribution) => attribution.role.code))],
      derniereConnexion: compte.lastLoginAt?.toISOString() ?? null,
      invitationExpireLe:
        compte.status === 'INVITED'
          ? (compte.invitations[0]?.expiresAt.toISOString() ?? null)
          : null,
    }));
  }

  /**
   * Agit dans la portée de l'entreprise.
   *
   * Un opérateur n'existe que dans la base partagée : dans une base dédiée,
   * la clé étrangère de l'acteur le refuserait (`HRP-136`). L'acteur y est
   * donc nul, et l'opérateur nommé dans `after`.
   */
  private chez<T>(
    tenantId: string,
    operateur: Operateur,
    fn: (acteurId: string | null) => Promise<T>,
  ): Promise<T> {
    const dediee = this.prisma.bases.routeDe(tenantId).mode === 'DEDICATED';
    const acteurId = dediee ? null : operateur.userId;
    return runWithTenant(tenantId, () => fn(acteurId), {
      ...(acteurId ? { userId: acteurId } : {}),
      roles: operateur.roles,
    });
  }

  /** L'entreprise existe-t-elle, et sa base accepte-t-elle une écriture ? */
  private async lireEntreprise(tenantId: string, ecriture = false): Promise<void> {
    const entreprise = await runWithoutTenant(MOTIF_EXEMPTION, async () =>
      this.prisma.db.tenant.findUnique({
        where: { id: tenantId },
        select: { hostingMode: true },
      }),
    );
    if (!entreprise) throw ApiException.notFound('Tenant');
    // Une écriture pendant la copie se perdrait avec la base quittée (`HRP-136`).
    if (ecriture && entreprise.hostingMode === 'MIGRATING') {
      throw ApiException.conflict('Tenant hosting is being switched', [
        { field: 'hebergement', rule: 'entreprise-en-bascule', params: {} },
      ]);
    }
  }
}
