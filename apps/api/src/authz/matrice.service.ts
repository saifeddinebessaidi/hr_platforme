import { Injectable } from '@nestjs/common';
import {
  ALL_PERMISSIONS,
  GARDE_DERNIER_CONFIGURATEUR,
  REFUS_NOM_DE_ROLE,
  REFUS_ROLE_SYSTEME,
  REFUS_SENSIBLES_NON_CONFIRMEES,
  cleLibelle,
  confirmationManquante,
  diffPermissions,
  diffVide,
  permissionMatrice,
  permissionsDOrigine,
  rangerParDomaine,
  resteUnConfigurateur,
  roleModifiable,
  sensiblesAjoutees,
  type ApercuMatrice,
  type DiffPermissions,
  type DupliquerRole,
  type MajPermissions,
  type MatriceRoles,
  type Permission,
  type PermissionMatrice,
  type RoleMatrice,
  type RolePorteur,
  type Scope,
} from '@hrp/shared';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { PERMISSION_LABELS } from './permission-labels';
import { RolesService } from './roles.service';

const logger = createLogger('authz');

/** Le statut d'un compte qui compte pour l'invariant (`HRP-024`). */
const COMPTE_ACTIF = 'ACTIVE';

/**
 * La matrice rôles × permissions, éditable (`HRP-098`, `CFG-ROL-001`).
 *
 * Six décisions portent ce service.
 *
 * **Les lignes viennent du catalogue, jamais de son miroir en base.** La
 * table `permission` existe pour les clés étrangères ; le code fait foi
 * (`HRP-016`). La lire aurait montré une permission qu'aucun endpoint ne
 * déclare plus, et l'aurait donc proposée à l'attribution.
 *
 * **Un seul chemin d'écriture** : `RolesService.remplacerPermissions`, celui
 * du provisionnement. Un second aurait fini par ne plus vérifier le
 * cloisonnement plateforme / entreprise (`HRP-022`) ni supprimer ce qu'on
 * retire — et c'est le premier qu'on aurait cru lire.
 *
 * **Le jeu s'envoie en entier, le diff se calcule ici** (`HRP-024`) : c'est
 * l'état en base qui fait l'avant, pas ce que le client croit savoir.
 *
 * **L'aperçu n'écrit rien et refait exactement les mêmes contrôles**
 * (`HRP-057`, `HRP-078`, même arbitrage) : il annonce ce que
 * l'enregistrement refusera, sans quoi on découvrirait le refus après avoir
 * confirmé.
 *
 * **Le garde-fou est un invariant de population** (`HRP-024`) et il regarde
 * **tous** les rôles de l'entreprise, pas ceux qu'on croit concernés.
 *
 * **L'audit ne consigne que ce qui a changé** (`HRP-039`) et porte le diff,
 * pas les deux cents codes de part et d'autre : une entrée qu'on ne peut pas
 * lire ne documente rien.
 */
@Injectable()
export class MatriceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: RolesService,
    private readonly audit: AuditService,
  ) {}

  /** La matrice entière : domaines en lignes, rôles en colonnes (`CA-1`). */
  async lire(): Promise<MatriceRoles> {
    const permissions: PermissionMatrice[] = ALL_PERMISSIONS.map((code) =>
      permissionMatrice(code, PERMISSION_LABELS[code]),
    );

    return { domaines: rangerParDomaine(permissions), roles: await this.colonnes() };
  }

  /**
   * L'impact d'un changement, **avant** de l'enregistrer (`CA-5`).
   *
   * Déclaré en lecture et n'écrivant rien : un drapeau `simulation` sur
   * l'écriture aurait fait dépendre la simulation d'un booléen qu'on inverse
   * un jour (`HRP-047`, `HRP-057`).
   */
  async apercu(roleId: string, corps: MajPermissions): Promise<ApercuMatrice> {
    const role = await this.lireRole(roleId);
    const diff = diffPermissions(role.permissions, corps.permissions);
    const population = await this.population();

    return {
      roleId,
      comptesConcernes: role.comptesActifs,
      ajoutees: diff.ajoutees.map((code) => permissionMatrice(code, PERMISSION_LABELS[code])),
      retirees: diff.retirees.map((code) => permissionMatrice(code, PERMISSION_LABELS[code])),
      aConfirmer: sensiblesAjoutees(diff),
      verrouillerait: !resteUnConfigurateur(population, roleId, corps.permissions),
    };
  }

  /**
   * Enregistre le jeu de permissions d'un rôle (`CA-7`).
   *
   * L'ordre des refus n'est pas indifférent : un rôle verrouillé est refusé
   * **avant** qu'on réclame une confirmation, sinon on ferait confirmer des
   * droits sensibles pour s'entendre dire ensuite qu'on ne pouvait pas les
   * accorder (`HRP-084`, même arbitrage sur l'ordre des contrôles).
   */
  async modifier(roleId: string, corps: MajPermissions): Promise<RoleMatrice> {
    const role = await this.lireRole(roleId);

    if (!roleModifiable(role)) {
      throw ApiException.conflict(`system role "${role.code}" cannot be edited`, [
        {
          field: 'roleId',
          rule: REFUS_ROLE_SYSTEME,
          // L'action de repli voyage avec le refus : un écran qui dit « non »
          // sans dire quoi faire ensuite envoie chercher ailleurs (`HRP-064`).
          params: { code: role.code, action: 'dupliquer' },
        },
      ]);
    }

    const diff = diffPermissions(role.permissions, corps.permissions);
    const manquantes = confirmationManquante(diff, corps.confirmerSensibles);
    if (manquantes.length > 0) {
      throw ApiException.validation([
        {
          field: 'confirmerSensibles',
          rule: REFUS_SENSIBLES_NON_CONFIRMEES,
          params: { permissions: manquantes.join(', ') },
        },
      ]);
    }

    const population = await this.population();
    if (!resteUnConfigurateur(population, roleId, corps.permissions)) {
      logger.warn('Changement refusé — l’entreprise deviendrait inadministrable', {
        tenantId: requireTenantId(),
        roleId,
      });
      throw ApiException.conflict('the company would be left without a role administrator', [
        { field: 'permissions', rule: GARDE_DERNIER_CONFIGURATEUR },
      ]);
    }

    // Rien n'a changé : rien à écrire, et surtout rien à consigner — une
    // ligne « modifié » sans différence ferait croire à un geste (`HRP-039`).
    if (diffVide(diff)) return role;

    const tenantId = requireTenantId();
    await this.prisma.db.$transaction(async (tx) => {
      await this.roles.remplacerPermissions(
        tx,
        tenantId,
        roleId,
        role.porteesAutorisees,
        corps.permissions,
      );
      const origine = permissionsDOrigine(role);
      if (origine) {
        // Revenu au jeu d'origine, le rôle suit de nouveau le catalogue.
        await tx.role.update({
          where: { id: roleId },
          data: { isCustomized: !diffVide(diffPermissions(origine, corps.permissions)) },
        });
      }
      await this.consigner(tx, roleId, role, diff);
    });

    return this.lireRole(roleId);
  }

  /**
   * Duplique un rôle pour en dériver un rôle personnalisé (`CA-2`).
   *
   * **Dupliquer n'est pas versionner** (`HRP-075`, même distinction) : la
   * copie ouvre une lignée neuve, sans lien avec l'original — un rôle
   * système réaligné sur le catalogue ne doit pas réécrire ce qu'une
   * entreprise en a tiré.
   *
   * La copie **n'est jamais système**, quelle que soit sa source : c'est ce
   * qui la rend modifiable, et c'est tout l'intérêt du geste.
   */
  async dupliquer(roleId: string, corps: DupliquerRole): Promise<RoleMatrice> {
    const source = await this.lireRole(roleId);
    const tenantId = requireTenantId();

    const existant = await this.prisma.db.role.findFirst({
      where: { code: corps.code },
      select: { id: true },
    });
    if (existant) {
      throw ApiException.conflict(`role code "${corps.code}" already exists`, [
        { field: 'code', rule: 'code-deja-pris', params: { code: corps.code } },
      ]);
    }

    const noms = await this.prisma.db.role.findMany({ select: { label: true } });
    if (noms.some((role) => cleLibelle(role.label) === cleLibelle(corps.libelle))) {
      throw ApiException.conflict(`role name "${corps.libelle}" already exists`, [
        { field: 'libelle', rule: REFUS_NOM_DE_ROLE, params: { libelle: corps.libelle } },
      ]);
    }

    const cree = await this.prisma.db.$transaction(async (tx) => {
      const role = await tx.role.create({
        data: {
          tenantId,
          code: corps.code,
          label: corps.libelle,
          isSystem: false,
          allowedScopes: [...source.porteesAutorisees],
          defaultScope: source.porteeParDefaut,
        },
        select: { id: true },
      });

      await this.roles.remplacerPermissions(
        tx,
        tenantId,
        role.id,
        source.porteesAutorisees,
        source.permissions,
      );

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.ROLE,
          resourceId: role.id,
          action: AUDIT_ACTIONS.CREER,
          after: {
            code: corps.code,
            libelle: corps.libelle,
            copieDe: source.code,
            permissions: source.permissions.length,
          },
          reason: 'duplication d’un rôle pour personnalisation',
        },
        tx,
      );

      return role.id;
    });

    return this.lireRole(cree);
  }

  // -------------------------------------------------------------------------

  /**
   * Les colonnes de la matrice, comptes compris.
   *
   * Les rôles **système d'abord** puis par code : un ordre d'insertion aurait
   * placé un rôle personnalisé créé hier au milieu de la grille de départ.
   */
  private async colonnes(): Promise<RoleMatrice[]> {
    const roles = await this.prisma.db.role.findMany({
      select: {
        id: true,
        code: true,
        label: true,
        isSystem: true,
        isCustomized: true,
        allowedScopes: true,
        defaultScope: true,
        permissions: { select: { permissionCode: true } },
        assignments: { select: { userId: true, user: { select: { status: true } } } },
      },
      orderBy: [{ isSystem: 'desc' }, { code: 'asc' }],
    });

    const connues = new Set<string>(ALL_PERMISSIONS);

    return roles.map((role) => ({
      id: role.id,
      code: role.code,
      libelle: role.label,
      systeme: role.isSystem,
      ajuste: role.isCustomized,
      porteesAutorisees: role.allowedScopes as Scope[],
      porteeParDefaut: role.defaultScope as Scope,
      /*
       * Filtré sur le catalogue : une ligne `role_permission` que le code ne
       * déclare plus n'ouvre rien (`HRP-016`), et la montrer laisserait
       * croire à un droit en vigueur. Un enregistrement la supprime — c'est
       * le ménage que le catalogue refuse de faire tout seul.
       */
      permissions: role.permissions
        .map((ligne) => ligne.permissionCode as Permission)
        .filter((code) => connues.has(code)),
      // **Comptes distincts** et non attributions : un responsable rattaché à
      // deux départements porte deux attributions et reste une personne.
      comptesActifs: new Set(
        role.assignments
          .filter((attribution) => attribution.user.status === COMPTE_ACTIF)
          .map((attribution) => attribution.userId),
      ).size,
      attributions: role.assignments.length,
    }));
  }

  /** Un rôle de l'entreprise en portée. 404 s'il n'existe pas (`HRP-011`). */
  private async lireRole(roleId: string): Promise<RoleMatrice> {
    const role = (await this.colonnes()).find((colonne) => colonne.id === roleId);
    if (!role) throw ApiException.notFound('role');
    return role;
  }

  /**
   * La population des rôles, pour l'invariant.
   *
   * Tous les rôles, et non les seuls qu'on croit concernés : restreindre
   * d'avance est la manière classique de rendre un invariant faux
   * (`HRP-024`).
   */
  private async population(): Promise<RolePorteur[]> {
    return (await this.colonnes()).map((role) => ({
      roleId: role.id,
      permissions: role.permissions,
      comptesActifs: role.comptesActifs,
    }));
  }

  /**
   * L'entrée d'audit : le rôle, le diff, et la portée du rôle (`CA-7`).
   *
   * Le diff et non les deux jeux complets : deux cents codes de part et
   * d'autre se relisent moins bien que « ajoutée : employes.salaire.consulter ».
   */
  private async consigner(
    tx: Parameters<AuditService['consigner']>[1],
    roleId: string,
    avant: RoleMatrice,
    diff: DiffPermissions,
  ): Promise<void> {
    await this.audit.consigner(
      {
        resourceType: AUDIT_RESOURCES.ROLE,
        resourceId: roleId,
        action: AUDIT_ACTIONS.MODIFIER,
        before: { permissions: avant.permissions.length, retirees: diff.retirees.join(', ') },
        after: {
          code: avant.code,
          portee: avant.porteeParDefaut,
          ajoutees: diff.ajoutees.join(', '),
          sensiblesAccordees: sensiblesAjoutees(diff).join(', '),
          comptesConcernes: avant.comptesActifs,
        },
        reason: 'modification de la matrice rôles / permissions',
      },
      tx,
    );
  }
}
