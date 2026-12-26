import { Injectable } from '@nestjs/common';
import {
  GARDE_DERNIER_PROPRIETAIRE,
  ROLES,
  paginate,
  toSkipTake,
  verifierInvariantsAdministration,
  type ChangerRolesInput,
  type CompteAdministrable,
  type ResultatChangementStatut,
  type Paginated,
  type RefusAdministration,
  type RoleAttribuable,
  type RoleDetenu,
  type Scope,
  type UserStatut,
  type UtilisateurAdmin,
  type UtilisateursQuery,
} from '@hrp/shared';
import { PasswordResetService } from '../auth/password-reset.service';
import { prenomProvisoire } from '../auth/prenom-provisoire';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { requireTenantId } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { DesactivationService } from './desactivation.service';
import { ORDRE_UTILISATEURS, whereUtilisateurs } from './utilisateurs-query';

const logger = createLogger('users');

/** Acteur de l'opération, tel que le contrôleur le tire de la session. */
export interface ActeurAdministration {
  userId: string;
  roles: readonly string[];
}

/**
 * Administration des comptes d'une entreprise (HRP-024, écran `PLT-USR-001`).
 *
 * Tout ce service travaille **dans la portée de l'entreprise courante** : il
 * n'accepte aucun identifiant d'entreprise en paramètre et n'en écrit aucun.
 * Un compte d'une autre entreprise est donc introuvable, et l'appel répond
 * 404 — jamais 403, qui révélerait son existence (`HRP-011`).
 *
 * Les deux garde-fous vivent dans `@hrp/shared`, en fonctions pures. Ce
 * service ne fait que leur fournir la population et traduire leur refus : une
 * entreprise qui se verrouille elle-même est une panne dont on ne sort pas par
 * l'écran, et la règle qui l'empêche mérite d'être lisible sans base.
 */
@Injectable()
export class UtilisateursService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly attributions: RoleAssignmentService,
    private readonly reinitialisations: PasswordResetService,
    private readonly desactivations: DesactivationService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Liste paginée des comptes de l'entreprise (`CA-1`).
   *
   * Une seule requête pour les comptes, leurs rôles et leur invitation en
   * attente. Les charger ligne par ligne donnerait deux requêtes par compte —
   * la boucle qu'on ne remarque qu'au centième salarié.
   */
  async lister(
    query: UtilisateursQuery,
    maintenant = new Date(),
  ): Promise<Paginated<UtilisateurAdmin>> {
    const where = whereUtilisateurs(query);

    // Les deux dans la même transaction : sans cela, une invitation
    // concurrente rendrait un total qui ne correspond plus à la page affichée.
    const [lignes, total] = await this.prisma.db.$transaction([
      this.prisma.db.user.findMany({
        where,
        orderBy: [...ORDRE_UTILISATEURS],
        ...toSkipTake(query),
        // Projection explicite, et non `select` implicite : c'est elle qui
        // interdit qu'une empreinte de mot de passe ou un secret MFA parte
        // vers l'écran parce que quelqu'un a ajouté un champ au modèle.
        select: projection(maintenant),
      }),
      this.prisma.db.user.count({ where }),
    ]);

    return paginate(lignes.map(versLigne), total, query);
  }

  /** Tous les rôles sauf Employé : tout compte le détient déjà (`HRP-016`). */
  async rolesAttribuables(): Promise<RoleAttribuable[]> {
    const roles = await this.prisma.db.role.findMany({
      where: { code: { not: ROLES.EMPLOYEE } },
      select: {
        code: true,
        label: true,
        isSystem: true,
        allowedScopes: true,
        defaultScope: true,
      },
      orderBy: [{ isSystem: 'desc' }, { label: 'asc' }],
    });

    return roles.map((role) => ({
      code: role.code,
      libelle: role.label,
      systeme: role.isSystem,
      porteesAutorisees: role.allowedScopes as Scope[],
      porteeParDefaut: role.defaultScope as Scope,
    }));
  }

  /**
   * Remplace le jeu de rôles d'un compte (`CA-2`, `CA-4`).
   *
   * Remplacement et non delta : l'écran montre un état, l'administrateur le
   * modifie, et ce qu'il voit est ce qu'il envoie. Un `ajouter` / `retirer`
   * se serait désynchronisé dès deux onglets ouverts.
   *
   * Le changement prend effet **à la requête suivante, sans reconnexion**
   * (`CA-4`) : les droits ne sont pas recopiés dans la session, ils sont
   * recalculés à chaque requête depuis les attributions (`HRP-016`). Rien à
   * invalider, donc — c'est le modèle qui le donne, pas un mécanisme de plus.
   */
  async changerRoles(
    userId: string,
    saisie: ChangerRolesInput,
    acteur: ActeurAdministration,
  ): Promise<UtilisateurAdmin> {
    const cible = await this.lire(userId);
    const codesDemandes = saisie.roles.map((role) => role.code);

    await this.assurerInvariants({ userId, roles: codesDemandes }, acteur);

    const avant = cible.roleAssignments.map((attribution) => ({
      code: attribution.role.code,
      scope: attribution.scope,
    }));

    await this.prisma.db.$transaction(async (tx) => {
      // Table rase puis réécriture, dans la **même** transaction : une
      // suppression validée suivie d'une création refusée laisserait un compte
      // sans aucun rôle, c'est-à-dire un accès retiré que personne n'a voulu.
      await tx.roleAssignment.deleteMany({ where: { userId } });

      for (const role of saisie.roles) {
        // Passe par le service d'attribution : c'est lui qui refuse une portée
        // incompatible avec le rôle (`HRP-016`, CA-3) et un rôle inconnu.
        await this.attributions.assignSystemRole(
          userId,
          role.code,
          role.scope,
          role.scopeRef ?? null,
          tx,
        );
      }

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.ATTRIBUTION,
          resourceId: userId,
          action: AUDIT_ACTIONS.MODIFIER,
          actorUserId: acteur.userId,
          actorRoles: acteur.roles,
          // Avant **et** après : la question posée au journal est « qui a
          // gagné quoi, et quand », et un seul des deux états n'y répond pas.
          before: { roles: avant.map((role) => `${role.code}@${role.scope}`) },
          after: {
            roles: saisie.roles.map((role) => `${role.code}@${role.scope ?? 'defaut'}`),
          },
        },
        tx,
      );
    });

    logger.info('Rôles modifiés', { tenantId: requireTenantId(), userId, acteur: acteur.userId });
    return this.fiche(userId);
  }

  /**
   * Active ou désactive un compte (`CA-3`).
   *
   * Une désactivation **ferme les sessions en base**, elle ne se contente pas
   * de les refuser : la requête suivante reçoit alors un 401 — « reconnecte-toi
   * » — et non un 403 qui laisserait croire à un droit manquant. La validation
   * de session refuserait de toute façon un compte non actif, mais compter
   * là-dessus ferait dépendre une mesure de sécurité d'un effet de bord.
   *
   * Le compte n'est **jamais supprimé** : son historique reste attaché aux
   * actes qu'il a produits. La suppression relève de la rétention (`HRP-099`).
   */
  async changerStatut(
    userId: string,
    statut: Exclude<UserStatut, 'INVITED'>,
    acteur: ActeurAdministration,
    motif?: string,
  ): Promise<ResultatChangementStatut<UtilisateurAdmin>> {
    const cible = await this.lire(userId);

    if (cible.status === statut) {
      // Rejouer l'état courant n'est pas une erreur de droit mais d'état :
      // 409. Et surtout, cela ne doit pas produire une entrée d'audit qui
      // laisserait croire qu'il s'est passé quelque chose.
      throw ApiException.conflict(`user already ${statut.toLowerCase()}`, [
        { field: 'statut', rule: 'deja-dans-cet-etat' },
      ]);
    }

    // Un compte encore `invité` peut être désactivé — une adresse saisie par
    // erreur se révoque avant d'avoir servi — mais l'« activer » de force
    // reviendrait à lui ouvrir un compte sans mot de passe.
    if (cible.status === 'INVITED' && statut === 'ACTIVE') {
      throw ApiException.conflict('an invited account is activated by accepting its invitation', [
        { field: 'statut', rule: 'invitation-non-acceptee' },
      ]);
    }

    await this.assurerInvariants({ userId, statut }, acteur);

    // Le statut d'abord, les portes ensuite : une coupure appliquée avant que
    // le statut change laisserait une fenêtre où le compte se reconnecte et
    // rouvre une session (`HRP-025`, CA-1).
    await this.prisma.db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { status: statut } });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.COMPTE,
          resourceId: userId,
          action: AUDIT_ACTIONS.MODIFIER,
          actorUserId: acteur.userId,
          actorRoles: acteur.roles,
          before: { statut: cible.status },
          after: { statut },
          reason: motif ?? null,
        },
        tx,
      );
    });

    const effets =
      statut === 'DISABLED'
        ? await this.desactivations.couper(userId)
        : { sessions: 0, invitations: 0, jetonsDeReinitialisation: 0, reaffectations: [] };

    if (statut === 'DISABLED') {
      // Entrée distincte du changement de statut, et hors de sa transaction :
      // ce qui est consigné ici n'est pas l'intention mais le **constat** —
      // combien de portes se sont effectivement fermées, et ce que le compte
      // laisse en plan. Les mélanger rendrait le journal ambigu le jour où une
      // porte résiste.
      await this.audit.consigner({
        resourceType: AUDIT_RESOURCES.COMPTE,
        resourceId: userId,
        action: AUDIT_ACTIONS.ACCES_REFUSE,
        actorUserId: acteur.userId,
        actorRoles: acteur.roles,
        after: {
          sessionsFermees: effets.sessions,
          invitationsAnnulees: effets.invitations,
          jetonsInvalides: effets.jetonsDeReinitialisation,
          aReaffecter: effets.reaffectations.map(
            (travail) => `${travail.domaine}.${travail.type}:${travail.nombre}`,
          ),
        },
        reason: motif ?? 'accès coupé',
      });
    }

    return { compte: await this.fiche(userId), reaffectations: effets.reaffectations };
  }

  /**
   * Déclenche une réinitialisation de mot de passe pour un compte (`CA-5`).
   *
   * **Aucun mot de passe n'est choisi ni affiché** : l'administrateur ouvre la
   * porte, il n'entre pas. Un mot de passe provisoire montré à l'écran est un
   * accès de l'administrateur au compte de son collègue, et il se retrouve
   * ensuite dans un message instantané et un presse-papiers.
   */
  async forcerReinitialisation(userId: string, acteur: ActeurAdministration): Promise<void> {
    const cible = await this.lire(userId);

    if (cible.status !== 'ACTIVE') {
      // Un compte invité a déjà son lien (`HRP-023`), un compte désactivé ne
      // doit pas pouvoir revenir par la porte du mot de passe oublié.
      throw ApiException.conflict('password reset is only available for an active account', [
        { field: 'statut', rule: 'compte-non-actif' },
      ]);
    }

    await this.reinitialisations.forcerPour(cible.id, cible.email, requireTenantId());

    await this.audit.consigner({
      resourceType: AUDIT_RESOURCES.COMPTE,
      resourceId: userId,
      action: AUDIT_ACTIONS.MODIFIER,
      actorUserId: acteur.userId,
      actorRoles: acteur.roles,
      after: { reinitialisationForcee: true },
      reason: 'réinitialisation de mot de passe déclenchée par un administrateur',
    });
  }

  /**
   * Une ligne, telle que l'écran la relit après une écriture.
   *
   * Relue au serveur plutôt que recomposée côté client : ce qui s'affiche
   * après un changement doit être ce que la base contient, pas ce que l'écran
   * croit avoir envoyé.
   */
  async fiche(userId: string, maintenant = new Date()): Promise<UtilisateurAdmin> {
    const ligne = await this.prisma.db.user.findFirst({
      where: { id: userId },
      select: projection(maintenant),
    });

    if (!ligne) throw ApiException.notFound('user');
    return versLigne(ligne);
  }

  /** Compte de l'entreprise en portée. 404 s'il n'existe pas ou appartient à une autre. */
  private async lire(userId: string) {
    const user = await this.prisma.db.user.findFirst({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        status: true,
        roleAssignments: { select: { scope: true, role: { select: { code: true } } } },
      },
    });

    if (!user) throw ApiException.notFound('user');
    return user;
  }

  /**
   * Charge la population de l'entreprise et applique les garde-fous.
   *
   * La population entière, et non les seuls administrateurs : la règle est un
   * invariant sur l'ensemble, et la restreindre d'avance à ceux qu'on croit
   * concernés est la manière classique de la rendre fausse.
   */
  private async assurerInvariants(
    changement: { userId: string; roles?: readonly string[]; statut?: UserStatut },
    acteur: ActeurAdministration,
  ): Promise<void> {
    const comptes = await this.prisma.db.user.findMany({
      select: {
        id: true,
        status: true,
        roleAssignments: { select: { role: { select: { code: true } } } },
      },
    });

    const population: CompteAdministrable[] = comptes.map((compte) => ({
      userId: compte.id,
      statut: compte.status as UserStatut,
      roles: compte.roleAssignments.map((attribution) => attribution.role.code),
    }));

    const refus = verifierInvariantsAdministration(population, changement, acteur.userId);
    if (refus) {
      logger.warn('Changement refusé — l’entreprise deviendrait inadministrable', {
        tenantId: requireTenantId(),
        userId: changement.userId,
        regle: refus.regle,
      });
      throw ApiException.conflict(messageDeRefus(refus), [
        { field: 'roles', rule: refus.regle, params: { surSoiMeme: refus.surSoiMeme } },
      ]);
    }
  }
}

/**
 * Projection d'une ligne.
 *
 * Explicite, et non `select` implicite : c'est elle qui interdit qu'une
 * empreinte de mot de passe ou un secret MFA parte vers l'écran parce que
 * quelqu'un a ajouté un champ au modèle. Le contrat partagé `CHAMPS_UTILISATEUR_ADMIN`
 * la vérifie côté réponse.
 */
function projection(maintenant: Date) {
  return {
    id: true,
    email: true,
    status: true,
    lastLoginAt: true,
    createdAt: true,
    roleAssignments: {
      select: { scope: true, scopeRef: true, role: { select: { code: true } } },
    },
    invitations: {
      // Une seule invitation ouverte par compte, par construction : un renvoi
      // consomme la précédente (`HRP-023`, CA-4). `take: 1` en est la
      // conséquence, pas une troncature arbitraire.
      where: { usedAt: null, expiresAt: { gt: maintenant } },
      orderBy: { expiresAt: 'desc' },
      take: 1,
      select: { id: true, expiresAt: true },
    },
  } as const;
}

interface LigneBrute {
  id: string;
  email: string;
  status: string;
  lastLoginAt: Date | null;
  createdAt: Date;
  roleAssignments: { scope: string; scopeRef: string | null; role: { code: string } }[];
  invitations: { id: string; expiresAt: Date }[];
}

function versLigne(ligne: LigneBrute): UtilisateurAdmin {
  const invitation = ligne.invitations[0];

  return {
    id: ligne.id,
    // Provisoire : il n'existe pas encore de table employé (`HRP-033`). La
    // clé est au contrat dès maintenant pour que l'écran n'ait pas à changer
    // le jour où le vrai nom arrive.
    nom: prenomProvisoire(ligne.email),
    email: ligne.email,
    statut: ligne.status as UserStatut,
    roles: ligne.roleAssignments.map((attribution) => ({
      code: attribution.role.code,
      scope: attribution.scope as Scope,
      scopeRef: attribution.scopeRef,
    })) satisfies RoleDetenu[],
    derniereConnexion: ligne.lastLoginAt?.toISOString() ?? null,
    invitationEnAttente: invitation
      ? { id: invitation.id, expireLe: invitation.expiresAt.toISOString() }
      : null,
    creeLe: ligne.createdAt.toISOString(),
  };
}

/** Message technique du refus. L'écran affiche le sien, en français. */
function messageDeRefus(refus: RefusAdministration): string {
  return refus.regle === GARDE_DERNIER_PROPRIETAIRE
    ? 'the company must keep at least one active owner'
    : 'the company must keep at least one active administrator';
}
