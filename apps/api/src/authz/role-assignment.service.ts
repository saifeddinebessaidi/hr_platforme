import { Injectable } from '@nestjs/common';
import {
  ROLES,
  SCOPES,
  checkAssignment,
  computeEffectiveRights,
  effectiveRoles,
  platformOperatorRights,
  type AssignedRole,
  type AssignmentRejection,
  type EffectiveRights,
  type Permission,
  type Scope,
} from '@hrp/shared';
import { AUDIT_EVENTS, auditEvent } from '../common/audit/audit-log';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { currentTenantId, requireTenantId, runWithTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('authz');

/**
 * Attributions `utilisateur × rôle × portée` (HRP-016).
 *
 * Ce service **écrit** les attributions et refuse celles qui n'ont pas de sens
 * (`CA-3`) ; il calcule aussi les droits effectifs d'un compte (`CA-1`,
 * `CA-4`). Il ne décide d'aucun accès : refuser une requête est le travail de
 * la garde de `HRP-017`.
 */
/** Client d'écriture : le client global, ou la transaction d'un appelant. */
export type ClientAttributions = Pick<PrismaService['db'], 'role' | 'user' | 'roleAssignment'>;

@Injectable()
export class RoleAssignmentService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Attribue un rôle à un compte dans une portée donnée.
   *
   * La compatibilité portée / rôle est vérifiée **côté serveur** à partir des
   * portées déclarées par le rôle : un formulaire bien rempli ne protège rien.
   */
  async assign(input: {
    userId: string;
    roleId: string;
    scope: Scope;
    scopeRef?: string | null;
    actorUserId?: string;
    /** Transaction de l'appelant, quand l'attribution doit vivre avec elle. */
    client?: ClientAttributions;
  }): Promise<{ id: string }> {
    const { userId, roleId, scope, scopeRef = null, actorUserId } = input;
    const db = input.client ?? this.prisma.db;

    const role = await db.role.findFirst({
      where: { id: roleId },
      select: { id: true, code: true, allowedScopes: true },
    });
    if (!role) {
      // Rôle inexistant **ou d'une autre entreprise** : 404, jamais 403 (HRP-011).
      throw ApiException.notFound('role');
    }

    const utilisateur = await db.user.findFirst({
      where: { id: userId },
      select: { id: true, tenantId: true },
    });
    if (!utilisateur) {
      throw ApiException.notFound('user');
    }

    // Compte **opérateur plateforme** : aucune entreprise, donc aucun rôle
    // d'entreprise (`HRP-022`, CA-3). Sous portée ouverte, l'extension
    // d'isolation l'a déjà rendu introuvable ; le refus est répété ici parce
    // que les amorçages et les migrations, eux, tournent hors portée — et que
    // c'est précisément là qu'un rattachement s'écrirait sans que personne le
    // voie. Un rôle d'entreprise sur un compte d'éditeur lui donnerait une
    // portée tenant, et toute la suite de ce ticket s'effondrerait avec.
    if (utilisateur.tenantId === null) {
      throw ApiException.badRequest(
        'un compte opérateur plateforme ne reçoit aucun rôle d’entreprise (HRP-022)',
      );
    }

    const refus = checkAssignment(role, scope, scopeRef);
    if (refus) {
      auditEvent(AUDIT_EVENTS.ROLE_ASSIGNMENT_REFUSED, {
        tenantId: currentTenantId() ?? null,
        userId: actorUserId,
        target: { type: 'role_assignment', id: userId },
        outcome: 'failure',
        reason: messageDeRefus(refus),
      });
      throw ApiException.badRequest(messageDeRefus(refus));
    }

    const existante = await db.roleAssignment.findFirst({
      where: { userId, roleId, scope, scopeRef },
      select: { id: true },
    });
    if (existante) {
      // Idempotence volontaire plutôt que doublon : attribuer deux fois le
      // même rôle dans la même portée n'accorde rien de plus.
      return { id: existante.id };
    }

    const creee = await db.roleAssignment.create({
      // `tenantId` est répété pour satisfaire les types ; l'extension
      // d'isolation y réinscrit celui de la portée courante (HRP-011).
      data: { tenantId: requireTenantId(), userId, roleId, scope, scopeRef },
      select: { id: true },
    });

    auditEvent(AUDIT_EVENTS.ROLE_ASSIGNMENT_CREATED, {
      tenantId: currentTenantId() ?? null,
      userId: actorUserId,
      target: { type: 'role_assignment', id: creee.id },
      outcome: 'success',
      reason: `rôle ${role.code} en portée ${scope}`,
    });

    return creee;
  }

  /** Retire une attribution. Silencieux si elle n'existe pas : le but est atteint. */
  async revoke(assignmentId: string, actorUserId?: string): Promise<void> {
    const { count } = await this.prisma.db.roleAssignment.deleteMany({
      where: { id: assignmentId },
    });

    if (count > 0) {
      auditEvent(AUDIT_EVENTS.ROLE_ASSIGNMENT_REVOKED, {
        tenantId: currentTenantId() ?? null,
        userId: actorUserId,
        target: { type: 'role_assignment', id: assignmentId },
        outcome: 'success',
      });
    }
  }

  /** Attributions d'un compte, permissions de chaque rôle comprises. */
  async assignmentsFor(userId: string): Promise<AssignedRole[]> {
    const lignes = await this.prisma.db.roleAssignment.findMany({
      where: { userId },
      select: {
        scope: true,
        scopeRef: true,
        role: {
          select: {
            code: true,
            permissions: { select: { permissionCode: true } },
          },
        },
      },
    });

    return lignes.map((ligne) => ({
      roleCode: ligne.role.code,
      scope: ligne.scope,
      scopeRef: ligne.scopeRef,
      permissions: ligne.role.permissions.map((p) => p.permissionCode as Permission),
    }));
  }

  /**
   * Droits effectifs d'un compte : permissions additionnées, portée la plus
   * large retenue, rôle Employé implicite ajouté (`CA-1`, `CA-4`).
   */
  async effectiveRightsFor(userId: string): Promise<EffectiveRights> {
    return computeEffectiveRights(await this.assignmentsFor(userId));
  }

  /**
   * Droits effectifs de **plusieurs** comptes, en une lecture.
   *
   * Existe pour les appelants qui jugent une population d'un coup — la
   * notification d'une campagne vise tous les managers (`HRP-028`). Les
   * interroger un par un ferait cinquante requêtes là où une suffit, et c'est
   * le genre de boucle qu'on ne remarque qu'en production.
   *
   * Un compte sans aucune attribution figure dans le résultat avec ses droits
   * implicites d'employé : absent de la carte, il serait pris pour inconnu.
   */
  async effectiveRightsForMany(userIds: readonly string[]): Promise<Map<string, EffectiveRights>> {
    const distincts = [...new Set(userIds)];
    if (distincts.length === 0) return new Map();

    const lignes = await this.prisma.db.roleAssignment.findMany({
      where: { userId: { in: distincts } },
      select: {
        userId: true,
        scope: true,
        scopeRef: true,
        role: {
          select: { code: true, permissions: { select: { permissionCode: true } } },
        },
      },
    });

    const parCompte = new Map<string, AssignedRole[]>(distincts.map((id) => [id, []]));
    for (const ligne of lignes) {
      parCompte.get(ligne.userId)?.push({
        roleCode: ligne.role.code,
        scope: ligne.scope,
        scopeRef: ligne.scopeRef,
        permissions: ligne.role.permissions.map((p) => p.permissionCode as Permission),
      });
    }

    return new Map(
      [...parCompte].map(([userId, attributions]) => [
        userId,
        computeEffectiveRights(attributions),
      ]),
    );
  }

  /** Rôles effectifs d'un compte — ce que porte la session (`HRP-013`). */
  async rolesFor(userId: string): Promise<readonly string[]> {
    return effectiveRoles(await this.assignmentsFor(userId));
  }

  /**
   * Rôles et droits effectifs d'un compte, **quelle que soit la portée ouverte**.
   *
   * C'est la porte d'entrée des appelants qui tournent hors portée tenant :
   * le middleware de session, qui s'exécute avant l'isolation, et la connexion,
   * qui n'a pas encore d'acteur. Elle ouvre la portée elle-même, depuis le
   * tenant du compte — jamais depuis un paramètre de requête.
   *
   * Les deux sont calculés **en une passe** : la garde de `HRP-017` a besoin
   * des droits à chaque requête, et les recharger derrière le middleware
   * doublerait la lecture des attributions sans rien apprendre de plus.
   *
   * Un compte sans entreprise est un opérateur plateforme (`HRP-022`). Ses
   * droits viennent du **catalogue** et non de la base : les rôles et leurs
   * attributions sont cloisonnés par entreprise (`HRP-018`), et il
   * n'appartient à aucune. Ils se réduisent aux permissions du domaine
   * `plateforme` (`HRP-019`) ; le rôle Employé implicite ne le concerne pas.
   * La garde lui refuse donc toute ressource RH — ce qui est exactement la
   * règle, obtenue sans liste de vérifications.
   *
   * Un échec de lecture ne fait pas tomber la requête : l'acteur reste
   * authentifié, mais **sans aucun droit**. C'est le bon défaut — refuser, pas
   * accorder — et le refus sera tracé par la garde, donc visible.
   */
  async contexteAutorisation(
    tenantId: string | null,
    userId: string,
  ): Promise<{ roles: readonly string[]; rights: EffectiveRights }> {
    if (tenantId === null) {
      return { roles: [ROLES.OPERATOR], rights: platformOperatorRights() };
    }

    try {
      return await runWithTenant(tenantId, async () => {
        const attributions = await this.assignmentsFor(userId);
        return {
          roles: effectiveRoles(attributions),
          rights: computeEffectiveRights(attributions),
        };
      });
    } catch (error) {
      logger.error('Calcul des droits impossible', {
        tenantId,
        userId,
        error: (error as Error).message,
      });
      return { roles: [ROLES.EMPLOYEE], rights: new Map() };
    }
  }

  /** Rôles effectifs d'un compte, hors portée ouverte. Voir `contexteAutorisation`. */
  async rolesForAccount(tenantId: string | null, userId: string): Promise<readonly string[]> {
    return (await this.contexteAutorisation(tenantId, userId)).roles;
  }

  /**
   * Attribue un rôle système par son code, dans sa portée par défaut.
   * Raccourci d'amorçage : le seed et la création d'entreprise n'ont pas à
   * connaître les identifiants techniques des rôles.
   */
  async assignSystemRole(
    userId: string,
    code: string,
    scope?: Scope,
    scopeRef?: string | null,
    client?: ClientAttributions,
  ): Promise<{ id: string }> {
    const role = await (client ?? this.prisma.db).role.findFirst({
      where: { code },
      select: { id: true, defaultScope: true },
    });
    if (!role) {
      throw ApiException.notFound('role');
    }

    return this.assign({
      userId,
      roleId: role.id,
      scope: scope ?? role.defaultScope,
      scopeRef: scopeRef ?? null,
      ...(client ? { client } : {}),
    });
  }
}

/** Message technique du refus, journalisé et renvoyé comme message d'erreur. */
function messageDeRefus(refus: AssignmentRejection): string {
  switch (refus.reason) {
    case 'scope-not-allowed':
      return `portée ${refus.scope} incompatible avec le rôle (permises : ${refus.allowed.join(', ')})`;
    case 'scope-reference-missing':
      return `portée ${refus.scope} sans référence de portée`;
    case 'scope-reference-unexpected':
      return `portée ${refus.scope} avec une référence de portée inattendue`;
  }
}

/** Le rôle Employé n'est jamais attribué explicitement : il est implicite (`CA-4`). */
export const ROLE_IMPLICITE = { code: ROLES.EMPLOYEE, scope: SCOPES.PROPRE } as const;
