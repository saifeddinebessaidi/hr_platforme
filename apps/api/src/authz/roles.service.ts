import { Injectable } from '@nestjs/common';
import {
  REFUS_ROLE_ATTRIBUE,
  TENANT_SYSTEM_ROLES,
  messageDeRefusCloisonnement,
  verifierPermissionsDuRole,
  type Permission,
  type Role as RoleCode,
  type Scope,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService, type ClientAudit } from '../common/audit/audit.service';
import { createLogger } from '../common/logger/logger';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { ApiException } from '../common/errors/api-exception';

const logger = createLogger('authz');

export interface ProvisionReport {
  created: number;
  updated: number;
}

/** Le client de transaction, vu par ce service. */
export type ClientRoles = Pick<
  PrismaService['db'],
  'role' | 'rolePermission' | 'roleAssignment' | 'journalAudit'
> &
  ClientAudit;

/**
 * Provisionnement des rôles système d'une entreprise (HRP-016).
 *
 * Chaque entreprise reçoit **sa copie** des rôles système. C'est ce qui permet
 * à l'écran `CFG-ROL-001` de les dupliquer et de les ajuster sans que la
 * modification d'un client atteigne les autres.
 *
 * Idempotent, comme le seed : rejouer le provisionnement d'une entreprise
 * réaligne ses rôles système sur le catalogue sans toucher à ses rôles
 * personnalisés, ni aux rôles fournis qu'elle a ajustés.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Crée ou réaligne les rôles système de l'entreprise **en portée**.
   *
   * Aucun `tenantId` en paramètre : la portée courante le porte déjà
   * (`HRP-011`). Un appel hors portée échoue, ce qui est le comportement voulu.
   */
  async provisionSystemRoles(client?: ClientRoles): Promise<ProvisionReport> {
    // Le tenant vient du contexte, jamais d'un paramètre. Il est répété dans
    // les `data` parce que Prisma l'exige au niveau des types ; l'extension
    // d'isolation y réinscrit de toute façon celui de la portée (HRP-011).
    const tenantId = requireTenantId();

    // Tout ou rien : une entreprise à qui il manquerait trois rôles sur huit
    // serait plus difficile à rattraper qu'une entreprise sans aucun rôle, où
    // il suffit de rejouer le provisionnement.
    // Le client de transaction de l'appelant l'emporte : la création d'une
    // entreprise (`HRP-020`) provisionne ses rôles dans **sa** transaction,
    // sans quoi une entreprise pourrait naître sans rôles.
    const provisionner = async (tx: ClientRoles): Promise<ProvisionReport> => {
      let created = 0;
      let updated = 0;

      for (const definition of TENANT_SYSTEM_ROLES) {
        const existant = await tx.role.findFirst({
          where: { code: definition.code },
          select: { id: true, isCustomized: true },
        });

        const donnees = {
          label: definition.label,
          isSystem: true,
          allowedScopes: [...definition.allowedScopes],
          defaultScope: definition.defaultScope,
        };

        let role;
        if (existant) {
          role = await tx.role.update({ where: { id: existant.id }, data: donnees });
          updated += 1;
        } else {
          role = await tx.role.create({
            data: { tenantId, code: definition.code, ...donnees },
          });
          created += 1;
        }

        // Ajusté par l'entreprise : ses permissions sont les siennes.
        if (existant?.isCustomized) continue;

        await this.remplacerPermissions(
          tx,
          tenantId,
          role.id,
          definition.allowedScopes,
          definition.permissions,
        );
      }

      // Dans la **même transaction** que le provisionnement (HRP-026, CA-4) :
      // une initialisation annulée ne doit pas laisser la trace d'une
      // entreprise qui aurait reçu ses rôles.
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.ROLE,
          action: AUDIT_ACTIONS.CREER,
          after: {
            roles: TENANT_SYSTEM_ROLES.map((definition) => definition.code),
            crees: created,
            realignes: updated,
          },
          reason: 'initialisation des rôles système de l’entreprise',
        },
        tx,
      );

      return { created, updated };
    };

    const rapport = client
      ? await provisionner(client)
      : await this.prisma.db.$transaction((tx) => provisionner(tx));

    logger.info('Rôles système provisionnés', rapport);
    return rapport;
  }

  /**
   * Supprime un rôle de l'entreprise en portée (CA-5).
   *
   * Un rôle **système** ne se supprime pas : il est le point de départ fourni
   * par la plateforme, et l'écran de `HRP-098` le duplique pour en dériver un
   * rôle personnalisé. Le refus est un **409** et non un 403 : personne ne
   * détient ce droit, pas même le propriétaire de l'entreprise — ce n'est pas
   * une question de permission mais d'état de la ressource.
   *
   * Un rôle encore attribué est refusé lui aussi : supprimer le rôle d'un
   * compte en service lui retirerait ses droits sans que personne l'ait voulu.
   */
  async supprimer(roleId: string): Promise<void> {
    const role = await this.prisma.db.role.findFirst({
      where: { id: roleId },
      select: { id: true, code: true, isSystem: true },
    });

    // Introuvable **ou** appartenant à une autre entreprise : 404 dans les
    // deux cas, l'extension d'isolation ayant déjà filtré (HRP-011).
    if (!role) throw ApiException.notFound('role');

    if (role.isSystem) {
      throw ApiException.conflict(`system role "${role.code}" cannot be deleted`);
    }

    const attribue = await this.prisma.db.roleAssignment.count({ where: { roleId } });
    if (attribue > 0) {
      throw ApiException.conflict(
        `role "${role.code}" is still assigned to ${attribue} account(s)`,
        [{ field: 'roleId', rule: REFUS_ROLE_ATTRIBUE, params: { comptes: attribue } }],
      );
    }

    await this.prisma.db.$transaction(async (tx) => {
      // Les lignes `role_permission` partent en cascade avec le rôle.
      await tx.role.delete({ where: { id: roleId } });
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.ROLE,
          resourceId: roleId,
          action: AUDIT_ACTIONS.SUPPRIMER,
          before: { code: role.code },
        },
        tx,
      );
    });
  }

  /**
   * Aligne les permissions d'un rôle sur un jeu **complet**.
   *
   * Les permissions retirées du rôle sont supprimées : un rôle système est la
   * copie fidèle de sa définition, et laisser traîner une permission qu'il
   * n'accorde plus serait un droit accordé par inadvertance.
   *
   * **Publique, et c'est le point** : la matrice éditable de `HRP-098`
   * emprunte ce chemin et non un second, qui aurait fini par ne plus vérifier
   * le cloisonnement (`HRP-022`) ni supprimer ce qu'on retire.
   */
  async remplacerPermissions(
    tx: ClientRoles,
    tenantId: string,
    roleId: string,
    allowedScopes: readonly Scope[],
    permissions: readonly Permission[],
  ): Promise<void> {
    // Cloisonnement plateforme / entreprise (`HRP-022`, CA-2), au point
    // d'écriture et non à la relecture du catalogue : une permission RH posée
    // sur un rôle de portée plateforme n'ouvrirait rien aujourd'hui — sans
    // portée tenant, l'extension d'isolation refuse déjà tout —, mais elle
    // ferait d'un futur assouplissement un accès de l'éditeur aux dossiers de
    // ses clients. La base porte la même règle en déclencheur : celui-ci dit
    // *pourquoi*, celui-là garantit qu'aucun chemin d'écriture n'y échappe.
    const refus = verifierPermissionsDuRole({ allowedScopes }, permissions);
    if (refus) {
      throw ApiException.badRequest(messageDeRefusCloisonnement(refus));
    }

    const voulues = new Set<string>(permissions);
    const existantes = await tx.rolePermission.findMany({
      where: { roleId },
      select: { id: true, permissionCode: true },
    });

    const enTrop = existantes.filter((ligne) => !voulues.has(ligne.permissionCode));
    if (enTrop.length > 0) {
      await tx.rolePermission.deleteMany({
        where: { id: { in: enTrop.map((ligne) => ligne.id) } },
      });
    }

    const deja = new Set(existantes.map((ligne) => ligne.permissionCode));
    const aCreer = [...voulues].filter((code) => !deja.has(code));
    if (aCreer.length > 0) {
      await tx.rolePermission.createMany({
        data: aCreer.map((permissionCode) => ({ tenantId, roleId, permissionCode })),
      });
    }
  }

  /** Rôle de l'entreprise en portée, par son code. 404 s'il n'existe pas. */
  async byCode(code: RoleCode | string): Promise<{
    id: string;
    code: string;
    allowedScopes: Scope[];
    defaultScope: Scope;
  }> {
    const role = await this.prisma.db.role.findFirst({
      where: { code },
      select: { id: true, code: true, allowedScopes: true, defaultScope: true },
    });

    if (!role) {
      throw ApiException.notFound('role');
    }

    return role;
  }
}
