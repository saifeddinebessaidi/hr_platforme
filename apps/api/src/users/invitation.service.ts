import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  ERROR_CODES,
  INVITATION_TTL_DAYS,
  INVITATION_TTL_MS,
  type InvitationEnvoyee,
  type InvitationInput,
  type InvitationRefusee,
  type InvitationsResponse,
  type RefusInvitation,
} from '@hrp/shared';
import { normalise } from '../auth/auth.service';
import { PasswordService } from '../auth/password.service';
import { prenomProvisoire } from '../auth/prenom-provisoire';
import { SessionService, hashToken } from '../auth/session.service';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../common/audit/audit-entry';
import { AUDIT_EVENTS, auditEvent } from '../common/audit/audit-log';
import { AuditService } from '../common/audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { maskEmail } from '../common/logger/redact';
import {
  currentTenantId,
  requireTenantId,
  runWithoutTenant,
} from '../common/tenant/tenant-context';
import { getEnv } from '../config/env';
import { MailService } from '../mail/mail.service';
import { PrismaService, type ScopedPrismaClient } from '../prisma/prisma.service';

const logger = createLogger('users');

/**
 * Invitation d'utilisateurs et acceptation (HRP-023).
 *
 * Deux règles tiennent tout le ticket :
 *
 *  • **aucun mot de passe ne circule.** L'inviteur n'en choisit pas, le
 *    courriel n'en contient pas, et l'invité choisit le sien derrière un lien
 *    à usage unique. Un mot de passe transmis par courriel reste lisible dans
 *    la boîte du destinataire aussi longtemps qu'il la garde ;
 *  • **un seul lien vit à la fois.** Le renvoi consomme le précédent dans la
 *    même transaction, et un index unique partiel en base interdit le cas que
 *    la concurrence aurait laissé passer (`CA-4`).
 */

/**
 * Client d'écriture : le client global, ou la transaction d'un appelant.
 *
 * La création d'une entreprise (`HRP-020`) invite son Propriétaire **dans sa
 * propre transaction** : une entreprise sans invitation, ou une invitation
 * vers une entreprise qui n'a pas été créée, sont deux états qu'aucun
 * rattrapage ne corrige proprement.
 */
export type ClientInvitation = Pick<
  ScopedPrismaClient,
  'user' | 'invitation' | 'role' | 'roleAssignment' | 'emailMessage' | 'journalAudit' | 'tenant'
>;

export interface ResultatAcceptation {
  userId: string;
  tenantId: string;
}

@Injectable()
export class InvitationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly attributions: RoleAssignmentService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Invite un lot d'adresses dans l'entreprise en portée.
   *
   * Le lot **ne tombe pas en bloc** sur une adresse refusée : deux cents
   * lignes d'un import CSV (`HRP-047`) ne doivent pas être perdues parce que
   * la troisième désigne un collègue déjà inscrit. Chaque refus est nommé.
   */
  async inviter(
    demandes: readonly InvitationInput[],
    emetteurId: string | null,
    now: Date = new Date(),
    client?: ClientInvitation,
  ): Promise<InvitationsResponse> {
    const tenantId = requireTenantId();
    const envoyees: InvitationEnvoyee[] = [];
    const refusees: InvitationRefusee[] = [];

    for (const demande of demandes) {
      const email = normalise(demande.email);

      try {
        envoyees.push(await this.inviterUne(tenantId, email, demande, emetteurId, now, client));
      } catch (cause) {
        const raison = raisonDeRefus(cause);
        if (!raison) throw cause;
        refusees.push({ email, raison });
      }
    }

    logger.info('Invitations traitées', {
      tenantId,
      envoyees: envoyees.length,
      refusees: refusees.length,
    });

    return { envoyees, refusees };
  }

  /**
   * Renvoie une invitation en attente (`CA-4`).
   *
   * L'ancien jeton est consommé et un nouveau est émis : il n'existe jamais
   * deux liens ouverts pour un même compte. Le délai repart de zéro — un lien
   * renvoyé qui expirerait le lendemain n'aiderait personne.
   */
  async renvoyer(
    invitationId: string,
    emetteurId: string | null,
    now: Date = new Date(),
  ): Promise<InvitationEnvoyee> {
    const invitation = await this.prisma.db.invitation.findFirst({
      where: { id: invitationId },
      select: {
        id: true,
        tenantId: true,
        usedAt: true,
        roles: true,
        user: { select: { id: true, email: true, status: true } },
      },
    });

    // Inconnue **ou d'une autre entreprise** : 404 dans les deux cas (HRP-011).
    if (!invitation) throw ApiException.notFound('invitation');

    if (invitation.usedAt !== null || invitation.user.status !== 'INVITED') {
      throw new ApiException(ERROR_CODES.CONFLICT, 'Invitation has already been accepted');
    }

    const envoyee = await this.emettreJeton(
      invitation.tenantId,
      invitation.user.id,
      invitation.user.email,
      // Les rôles proposés sont repris tels quels : un renvoi réexpédie le
      // même lien, pas une invitation différente.
      invitation.roles,
      emetteurId,
      now,
      invitation.id,
    );

    auditEvent(AUDIT_EVENTS.INVITATION_RESENT, {
      tenantId: invitation.tenantId,
      userId: emetteurId ?? undefined,
      target: { type: 'invitation', id: envoyee.id },
      outcome: 'success',
    });

    return envoyee;
  }

  /**
   * Accepte une invitation : mot de passe choisi, compte activé, invitation
   * consommée (`CA-2`).
   *
   * Jeton inconnu, expiré ou déjà servi : **même refus**, même code. Les
   * distinguer dirait à qui essaie des liens au hasard lequel a existé.
   */
  async accepter(
    jeton: string,
    motDePasse: string,
    now: Date = new Date(),
  ): Promise<ResultatAcceptation> {
    // La politique est vérifiée avant le jeton : un mot de passe refusé ne
    // doit pas consommer le lien de l'invité.
    const manquements = this.passwords.checkPolicy(motDePasse);
    if (manquements.length > 0) throw ApiException.validation(manquements);

    // Exemption explicite : l'invité est anonyme, aucune portée n'est ouverte,
    // et c'est le jeton qui désigne l'entreprise (HRP-011, CA-4).
    const invitation = await runWithoutTenant('acceptation d’une invitation', () =>
      this.prisma.db.invitation.findUnique({
        where: { tokenHash: hashToken(jeton) },
        select: {
          id: true,
          tenantId: true,
          usedAt: true,
          expiresAt: true,
          user: { select: { id: true, email: true, status: true } },
        },
      }),
    );

    const valide =
      invitation !== null &&
      invitation.usedAt === null &&
      invitation.expiresAt > now &&
      invitation.user.status === 'INVITED';

    if (!valide) {
      auditEvent(AUDIT_EVENTS.INVITATION_REFUSED, {
        tenantId: invitation?.tenantId ?? null,
        outcome: 'failure',
        reason: !invitation
          ? 'jeton-inconnu'
          : invitation.usedAt
            ? 'jeton-deja-servi'
            : invitation.expiresAt <= now
              ? 'jeton-expire'
              : 'compte-inattendu',
      });
      throw new ApiException(ERROR_CODES.CONFLICT, 'Invitation link is no longer usable');
    }

    const passwordHash = await this.passwords.hash(motDePasse);

    await runWithoutTenant('activation d’un compte invité', () =>
      // Dans la même transaction : un jeton consommé sans compte activé, ou
      // l'inverse, laisserait l'invité dehors sans recours.
      this.prisma.db.$transaction([
        this.prisma.db.invitation.update({
          where: { id: invitation.id, usedAt: null },
          data: { usedAt: now },
        }),
        this.prisma.db.user.update({
          where: { id: invitation.user.id },
          data: { passwordHash, status: 'ACTIVE' },
        }),
      ]),
    );

    auditEvent(AUDIT_EVENTS.INVITATION_ACCEPTED, {
      tenantId: invitation.tenantId,
      userId: invitation.user.id,
      target: { type: 'invitation', id: invitation.id },
      outcome: 'success',
    });

    logger.info('Invitation acceptée', {
      tenantId: invitation.tenantId,
      userId: invitation.user.id,
      destinataireMasque: maskEmail(invitation.user.email),
    });

    return { userId: invitation.user.id, tenantId: invitation.tenantId };
  }

  // -------------------------------------------------------------------------
  // Interne
  // -------------------------------------------------------------------------

  private async inviterUne(
    tenantId: string,
    email: string,
    demande: InvitationInput,
    emetteurId: string | null,
    now: Date,
    client?: ClientInvitation,
  ): Promise<InvitationEnvoyee> {
    const db = client ?? this.prisma.db;

    const existant = await db.user.findFirst({
      where: { email },
      select: { id: true, status: true },
    });

    // CA-5 : un compte **actif** porte déjà cette adresse. Le refus est
    // explicite — contrairement à la connexion, l'administrateur a le droit de
    // savoir qui figure déjà dans son entreprise.
    if (existant && existant.status !== 'INVITED') {
      throw new RefusInvitationError('compte-actif-existant');
    }

    // Réinviter un compte encore `INVITED` est légitime : l'adresse a pu être
    // saisie deux fois, ou le premier courriel s'est perdu. Le compte est
    // réutilisé, et son jeton précédent consommé.
    const userId = existant
      ? existant.id
      : (
          await db.user.create({
            data: {
              tenantId,
              email,
              // Empreinte impossible à satisfaire : le compte n'a pas de mot de
              // passe tant que l'invité n'en a pas choisi un, et aucune valeur
              // présentable ne doit ouvrir cette porte entre-temps.
              passwordHash: EMPREINTE_INUTILISABLE,
              status: 'INVITED',
            },
            select: { id: true },
          })
        ).id;

    await this.attribuerRoles(userId, demande.roles, client);

    const envoyee = await this.emettreJeton(
      tenantId,
      userId,
      email,
      demande.roles.map((role) => role.code),
      emetteurId,
      now,
      undefined,
      client,
    );

    auditEvent(AUDIT_EVENTS.INVITATION_SENT, {
      tenantId,
      userId: emetteurId ?? undefined,
      target: { type: 'invitation', id: envoyee.id },
      outcome: 'success',
    });

    return envoyee;
  }

  /** Attribue les rôles proposés. Un rôle refusé annule l'invitation entière. */
  private async attribuerRoles(
    userId: string,
    roles: InvitationInput['roles'],
    client?: ClientInvitation,
  ): Promise<void> {
    for (const role of roles) {
      try {
        await this.attributions.assignSystemRole(
          userId,
          role.code,
          role.scope,
          role.scopeRef ?? null,
          client,
        );
      } catch (cause) {
        if (cause instanceof ApiException && cause.status === 404) {
          throw new RefusInvitationError('role-inconnu');
        }
        if (cause instanceof ApiException && cause.status === 400) {
          throw new RefusInvitationError('portee-refusee');
        }
        throw cause;
      }
    }
  }

  /**
   * Émet un jeton, consomme les précédents, met le courriel en file et
   * consigne l'acte — le tout pour un compte donné.
   */
  private async emettreJeton(
    tenantId: string,
    userId: string,
    email: string,
    roles: readonly string[],
    emetteurId: string | null,
    now: Date,
    remplace?: string,
    client?: ClientInvitation,
  ): Promise<InvitationEnvoyee> {
    const jeton = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);

    const emettre = async (tx: ClientInvitation): Promise<{ id: string }> => {
      // Les invitations encore ouvertes sont consommées : un renvoi remplace
      // le lien précédent, il ne s'y ajoute pas (`CA-4`).
      await tx.invitation.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: now },
      });

      const creee = await tx.invitation.create({
        data: {
          tenantId,
          userId,
          tokenHash: hashToken(jeton),
          roles: [...roles],
          invitedById: emetteurId,
          expiresAt,
        },
        select: { id: true },
      });

      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.COMPTE,
          resourceId: userId,
          action: remplace ? AUDIT_ACTIONS.MODIFIER : AUDIT_ACTIONS.CREER,
          after: { invitation: creee.id, roles: [...roles] },
          reason: remplace ? 'renvoi d’invitation' : 'invitation envoyée',
        },
        tx,
      );

      return creee;
    };

    const invitation = client
      ? await emettre(client)
      : await this.prisma.db.$transaction((tx) => emettre(tx));

    // Mise en file **dans la même transaction** quand l'appelant en fournit
    // une : une invitation sans courriel laisserait l'invité sans rien.
    await this.mail.enqueue(
      {
        tenantId,
        recipient: email,
        template: 'invitation',
        vars: {
          prenom: prenomProvisoire(email),
          entreprise: await this.nomEntreprise(tenantId, client),
          lien: lienDInvitation(jeton),
        },
      },
      client,
    );

    return { id: invitation.id, email, expiresAt: expiresAt.toISOString() };
  }

  private async nomEntreprise(tenantId: string, client?: ClientInvitation): Promise<string> {
    // `Tenant` est hors périmètre d'isolation (elle en est la racine) : la
    // lire ne demande une exemption que pour satisfaire la portée courante.
    const lire = () =>
      (client ?? this.prisma.db).tenant.findUnique({
        where: { id: tenantId },
        select: { name: true },
      });

    const entreprise = client
      ? await lire()
      : await runWithoutTenant('libellé d’entreprise pour un courriel', lire);

    return entreprise?.name ?? '';
  }

  /** Ferme la session en cours avant d'en ouvrir une autre (`CA-6`). */
  async fermerSessionEnCours(token: string | undefined, now: Date = new Date()): Promise<void> {
    if (!token) return;
    await this.sessions.revoke(token, now);
    logger.info('Session fermée avant acceptation d’une invitation', {
      tenantId: currentTenantId() ?? null,
    });
  }
}

/**
 * Empreinte Argon2 syntaxiquement valide qu'aucun mot de passe ne produit.
 *
 * Le compte invité doit avoir une empreinte — la colonne est obligatoire — et
 * cette empreinte ne doit ouvrir aucune session. Un sel connu et un condensat
 * nul donnent exactement cela : la vérification s'exécute normalement, en
 * temps constant, et échoue toujours.
 */
export const EMPREINTE_INUTILISABLE =
  '$argon2id$v=19$m=19456,t=2,p=1$aW52aXRhdGlvbi1zYW5zLW1kcA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/** Refus nommé d'une adresse du lot. Jamais renvoyé tel quel au client. */
class RefusInvitationError extends Error {
  constructor(readonly raison: RefusInvitation) {
    super(`Invitation refusée : ${raison}`);
    this.name = 'RefusInvitationError';
  }
}

function raisonDeRefus(cause: unknown): RefusInvitation | null {
  return cause instanceof RefusInvitationError ? cause.raison : null;
}

function lienDInvitation(jeton: string): string {
  const url = new URL('/invitation', getEnv().APP_URL);
  url.searchParams.set('jeton', jeton);
  return url.toString();
}

export { INVITATION_TTL_DAYS };
