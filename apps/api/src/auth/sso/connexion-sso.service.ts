import { timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  DUREE_TENTATIVE_SSO_MS,
  destinationForRoles,
  domaineAutorise,
  type MotifEchecSso,
} from '@hrp/shared';
import { RoleAssignmentService } from '../../authz/role-assignment.service';
import { AUDIT_EVENTS, auditEvent } from '../../common/audit/audit-log';
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from '../../common/audit/audit-entry';
import { AuditService } from '../../common/audit/audit.service';
import { chiffrer, dechiffrer } from '../../common/crypto/secret-box';
import { createLogger } from '../../common/logger/logger';
import { runWithTenant, runWithoutTenant } from '../../common/tenant/tenant-context';
import { PrismaService } from '../../prisma/prisma.service';
import { EMPREINTE_INUTILISABLE } from '../../users/invitation.service';
import { AuthService, normalise } from '../auth.service';
import type { IssuedSession } from '../session.service';
import type { TenantCible } from '../tenant-resolver.service';
import { parametresPlateforme } from './configuration-sso.service';
import {
  FournisseurInjoignable,
  clesDuFournisseur,
  departOidc,
  echangerCode,
  empreinte,
  jetonAleatoire,
  verifierJetonIdentite,
  type ResultatOidc,
} from './oidc';
import { requeteAuthentification, validerReponseSaml } from './saml';

const logger = createLogger('sso');

/**
 * Une connexion qui n'aboutit pas. Le **motif** va à l'écran de connexion ;
 * le **détail** technique (quelle signature, quelle date) au journal
 * seulement.
 */
export class EchecSso extends Error {
  constructor(
    readonly motif: MotifEchecSso,
    readonly detail?: string,
  ) {
    super(`Connexion SSO refusée : ${motif}${detail ? ` (${detail})` : ''}`);
    this.name = 'EchecSso';
  }
}

export interface DepartSso {
  /** Où envoyer le navigateur. */
  url: string;
  /** Secret du navigateur, posé en cookie : la tentative ne se termine que là où elle a commencé. */
  lien: string;
}

export interface SessionSso {
  session: IssuedSession;
  destination: string;
}

interface IdentiteFournisseur {
  sujet: string;
  email: string | null;
  /** SAML : l'adresse est affirmée par l'assertion signée. OIDC : `email_verified`. */
  emailVerifie: boolean;
}

/**
 * Le parcours de connexion par le fournisseur (`HRP-133`).
 *
 * **Le tenant est fixé au départ, jamais au retour** (`CA-7`) : la tentative
 * naît dans l'entreprise que désigne le point d'entrée, porte son
 * `tenant_id`, et tout ce qui suit — configuration, comptes, identités — se
 * lit **dans** ce tenant. Le fournisseur affirme une identité ; il ne dit
 * pas dans quelle entreprise elle entre.
 *
 * **Une tentative sert une fois et dans un seul navigateur** : son `state`
 * est consommé par un `updateMany` conditionné au statut (`HRP-062`), et un
 * second secret, posé en cookie au départ, doit revenir avec elle — sans quoi
 * un lien de retour transmis à quelqu'un d'autre le connecterait au compte
 * de l'attaquant. Pour SAML, dont le retour est un `POST` intersite qui ne
 * porte pas un cookie `SameSite=Lax`, l'assertion est validée à la réception
 * et la session ouverte par une **seconde étape** en `GET`, qui, elle, le
 * porte : aucun cookie `SameSite=None` n'a été nécessaire (`HRP-101`).
 *
 * **Le statut du compte est relu à l'ouverture de la session** (`CA-9`) :
 * une authentification valide chez le fournisseur ne rouvre jamais un compte
 * coupé dans la plateforme.
 */
@Injectable()
export class ConnexionSsoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly attributions: RoleAssignmentService,
    private readonly audit: AuditService,
  ) {}

  /** Le fournisseur actif de l'entreprise, ou `null`. */
  async configurationActive(tenantId: string) {
    return runWithTenant(
      tenantId,
      async () => await this.prisma.db.ssoConfiguration.findFirst({ where: { enabled: true } }),
    );
  }

  /**
   * `CA-4` vu de la connexion par mot de passe : le SSO actif, seuls les
   * comptes de secours entrent encore par mot de passe.
   */
  async motDePasseAdmis(tenantId: string | null, userId: string): Promise<boolean> {
    if (tenantId === null) return true;
    return runWithTenant(tenantId, async () => {
      const config = await this.prisma.db.ssoConfiguration.findFirst({
        where: { enabled: true },
        select: { id: true },
      });
      if (!config) return true;
      const secours = await this.prisma.db.ssoEmergencyAccount.findFirst({
        where: { configurationId: config.id, userId },
        select: { id: true },
      });
      return secours !== null;
    });
  }

  async demarrer(cible: TenantCible, maintenant: Date = new Date()): Promise<DepartSso> {
    if (cible.kind === 'suspendue') throw new EchecSso('ENTREPRISE_SUSPENDUE');
    if (cible.kind !== 'entreprise') throw new EchecSso('INDISPONIBLE');
    const tenantId = cible.tenantId;

    return runWithTenant(tenantId, async () => {
      const config = await this.prisma.db.ssoConfiguration.findFirst({ where: { enabled: true } });
      if (!config) throw new EchecSso('INDISPONIBLE');

      // Les tentatives abandonnées s'effacent au passage : une table qui ne
      // fait que grossir n'a pas besoin d'une tâche pour autant.
      await this.prisma.db.ssoAttempt.deleteMany({
        where: { expiresAt: { lt: new Date(maintenant.getTime() - 86_400_000) } },
      });

      const state = jetonAleatoire();
      const lien = jetonAleatoire();
      const plateforme = parametresPlateforme(tenantId);
      const commun = {
        tenantId,
        protocol: config.protocol,
        stateHash: empreinte(state),
        bindingHash: empreinte(lien),
        expiresAt: new Date(maintenant.getTime() + DUREE_TENTATIVE_SSO_MS),
      };

      if (config.protocol === 'OIDC') {
        const depart = departOidc({
          pointAutorisation: config.authorizationEndpoint ?? '',
          clientId: config.clientId ?? '',
          redirectUri: plateforme.redirectUri,
          state,
        });
        await this.prisma.db.ssoAttempt.create({
          data: {
            ...commun,
            nonce: depart.nonce,
            codeVerifierSealed: chiffrer(depart.verificateur),
          },
        });
        return { url: depart.url, lien };
      }

      const requete = requeteAuthentification({
        pointConnexion: config.ssoUrl ?? '',
        entityId: plateforme.entityId,
        acsUrl: plateforme.acsUrl,
        relayState: state,
        maintenant,
      });
      await this.prisma.db.ssoAttempt.create({ data: { ...commun, requestId: requete.id } });
      return { url: requete.url, lien };
    });
  }

  // -------------------------------------------------------------------------
  // OIDC
  // -------------------------------------------------------------------------

  async retourOidc(
    params: { state: string; code: string | null; erreur: string | null },
    lien: string | undefined,
    maintenant: Date = new Date(),
  ): Promise<SessionSso> {
    const tentative = await this.reclamer(params.state, 'EN_COURS', 'SERVIE', lien, maintenant);
    if (tentative.protocol !== 'OIDC') throw new EchecSso('TENTATIVE_INVALIDE', 'protocole');

    return runWithTenant(tentative.tenantId, async () => {
      try {
        const config = await this.prisma.db.ssoConfiguration.findFirst({
          where: { enabled: true, protocol: 'OIDC' },
        });
        if (
          !config?.clientId ||
          !config.clientSecretSealed ||
          !config.tokenEndpoint ||
          !config.jwksUri
        ) {
          throw new EchecSso('INDISPONIBLE');
        }
        if (params.erreur !== null || params.code === null) {
          throw new EchecSso('REPONSE_INVALIDE', `fournisseur:${params.erreur ?? 'sans-code'}`);
        }

        let jeton: string;
        try {
          jeton = await echangerCode({
            pointJeton: config.tokenEndpoint,
            clientId: config.clientId,
            clientSecret: dechiffrer(config.clientSecretSealed),
            redirectUri: parametresPlateforme(tentative.tenantId).redirectUri,
            code: params.code,
            verificateur: dechiffrer(tentative.codeVerifierSealed ?? ''),
          });
        } catch (cause) {
          if (cause instanceof FournisseurInjoignable) {
            throw new EchecSso('FOURNISSEUR_INJOIGNABLE', cause.message);
          }
          throw cause;
        }

        const attentes = {
          emetteur: config.issuer,
          clientId: config.clientId,
          nonce: tentative.nonce ?? '',
          maintenant,
        };
        let resultat: ResultatOidc;
        try {
          resultat = verifierJetonIdentite(
            jeton,
            await clesDuFournisseur(config.jwksUri),
            attentes,
          );
          // Une clé inconnue est d'abord une rotation chez le fournisseur.
          if (!resultat.ok && resultat.rejet === 'cle-inconnue') {
            resultat = verifierJetonIdentite(
              jeton,
              await clesDuFournisseur(config.jwksUri, true),
              attentes,
            );
          }
        } catch (cause) {
          if (cause instanceof FournisseurInjoignable) {
            throw new EchecSso('FOURNISSEUR_INJOIGNABLE', cause.message);
          }
          throw cause;
        }
        if (!resultat.ok) throw new EchecSso('REPONSE_INVALIDE', resultat.rejet);

        const userId = await this.rattacher(
          tentative.tenantId,
          config,
          resultat.identite,
          maintenant,
        );
        return await this.ouvrir(
          tentative.tenantId,
          userId,
          config.issuer,
          resultat.identite.sujet,
          maintenant,
        );
      } catch (cause) {
        await this.echouer(tentative.id, tentative.tenantId, cause);
        throw cause;
      }
    });
  }

  // -------------------------------------------------------------------------
  // SAML
  // -------------------------------------------------------------------------

  /**
   * Réception de l'assertion. **N'ouvre aucune session** : la valide,
   * rattache le compte, et laisse la tentative `VALIDEE` pour la seconde
   * étape, dans le navigateur qui l'a commencée.
   */
  async receptionSaml(
    params: { reponse: string; relayState: string },
    maintenant: Date = new Date(),
  ): Promise<string> {
    const tentative = await this.lireTentative(params.relayState, maintenant);
    if (tentative.status !== 'EN_COURS' || tentative.protocol !== 'SAML' || !tentative.requestId) {
      throw new EchecSso('TENTATIVE_INVALIDE', 'statut');
    }

    return runWithTenant(tentative.tenantId, async () => {
      try {
        const config = await this.prisma.db.ssoConfiguration.findFirst({
          where: { enabled: true, protocol: 'SAML' },
        });
        if (!config?.certificate) throw new EchecSso('INDISPONIBLE');
        const plateforme = parametresPlateforme(tentative.tenantId);

        const resultat = validerReponseSaml(params.reponse, {
          emetteur: config.issuer,
          certificat: config.certificate,
          entityId: plateforme.entityId,
          acsUrl: plateforme.acsUrl,
          requestId: tentative.requestId ?? '',
          attributEmail: config.emailAttribute,
          maintenant,
        });
        if (!resultat.ok) throw new EchecSso('REPONSE_INVALIDE', resultat.rejet);

        const userId = await this.rattacher(
          tentative.tenantId,
          config,
          { ...resultat.identite, emailVerifie: true },
          maintenant,
        );

        // Usage unique : seule la première réception fait passer la tentative.
        const { count } = await this.prisma.db.ssoAttempt.updateMany({
          where: { id: tentative.id, status: 'EN_COURS' },
          data: { status: 'VALIDEE', userId },
        });
        if (count === 0) throw new EchecSso('TENTATIVE_INVALIDE', 'deja-servie');
        await this.prisma.db.ssoIdentity.updateMany({
          where: { userId, issuer: config.issuer, subject: resultat.identite.sujet },
          data: { lastLoginAt: maintenant },
        });
        return params.relayState;
      } catch (cause) {
        await this.echouer(tentative.id, tentative.tenantId, cause);
        throw cause;
      }
    });
  }

  /** Seconde étape SAML : la session s'ouvre dans le navigateur d'origine. */
  async finaliserSaml(
    state: string,
    lien: string | undefined,
    maintenant: Date = new Date(),
  ): Promise<SessionSso> {
    const tentative = await this.reclamer(state, 'VALIDEE', 'SERVIE', lien, maintenant);
    if (tentative.protocol !== 'SAML' || !tentative.userId) {
      throw new EchecSso('TENTATIVE_INVALIDE', 'protocole');
    }
    const userId = tentative.userId;
    return runWithTenant(tentative.tenantId, async () => {
      try {
        const config = await this.prisma.db.ssoConfiguration.findFirst({
          where: { enabled: true, protocol: 'SAML' },
          select: { issuer: true },
        });
        // Le SSO a pu être coupé entre la réception et l'ouverture.
        if (!config) throw new EchecSso('INDISPONIBLE');
        return await this.ouvrir(tentative.tenantId, userId, config.issuer, null, maintenant);
      } catch (cause) {
        await this.echouer(tentative.id, tentative.tenantId, cause);
        throw cause;
      }
    });
  }

  // -------------------------------------------------------------------------
  // Rattachement
  // -------------------------------------------------------------------------

  /**
   * L'identité du fournisseur → un compte de **ce** tenant.
   *
   * 1. Une identité déjà **épinglée** (émetteur, sujet) désigne son compte,
   *    quelle que soit l'adresse du jour.
   * 2. Sinon, l'adresse **vérifiée**, d'un domaine déclaré, désigne le compte
   *    de même adresse — à condition qu'il ne soit pas déjà rattaché à un
   *    **autre** sujet de ce fournisseur : une adresse réattribuée chez le
   *    fournisseur ne fait pas hériter son nouveau titulaire d'un compte.
   * 3. Sinon, et seulement si l'entreprise l'a ouvert, un compte est créé —
   *    **sans aucun rôle** : le rôle Employé est implicite à tout compte
   *    (`HRP-016`), si bien que `CA-3` ne tient pas à une règle qu'on aurait
   *    pensé à écrire mais à l'absence de tout paramètre de rôle.
   */
  private async rattacher(
    tenantId: string,
    config: { issuer: string; domains: string[]; provisioning: boolean; id: string },
    identite: IdentiteFournisseur,
    maintenant: Date,
  ): Promise<string> {
    const epinglee = await this.prisma.db.ssoIdentity.findFirst({
      where: { issuer: config.issuer, subject: identite.sujet },
      select: { user: { select: { id: true, status: true } } },
    });
    if (epinglee) {
      await this.exigerUtilisable(epinglee.user, maintenant);
      return epinglee.user.id;
    }

    if (!identite.email || !identite.emailVerifie) throw new EchecSso('ADRESSE_NON_VERIFIEE');
    const email = normalise(identite.email);
    if (!domaineAutorise(email, config.domains)) throw new EchecSso('DOMAINE_NON_AUTORISE');

    const compte = await this.prisma.db.user.findFirst({
      where: { email },
      select: {
        id: true,
        status: true,
        identitesSso: { where: { issuer: config.issuer }, select: { id: true } },
      },
    });

    if (compte) {
      if (compte.identitesSso.length > 0) throw new EchecSso('IDENTITE_DIFFERENTE');
      await this.exigerUtilisable(compte, maintenant);
      await this.prisma.db.ssoIdentity.create({
        data: { tenantId, userId: compte.id, issuer: config.issuer, subject: identite.sujet },
      });
      return compte.id;
    }

    if (!config.provisioning) throw new EchecSso('COMPTE_INCONNU');

    return this.prisma.db.$transaction(async (tx) => {
      const cree = await tx.user.create({
        data: {
          tenantId,
          email,
          // Aucun mot de passe : le compte n'entre que par le fournisseur.
          passwordHash: EMPREINTE_INUTILISABLE,
          status: 'ACTIVE',
        },
        select: { id: true },
      });
      await tx.ssoIdentity.create({
        data: { tenantId, userId: cree.id, issuer: config.issuer, subject: identite.sujet },
      });
      await this.audit.consigner(
        {
          resourceType: AUDIT_RESOURCES.COMPTE,
          resourceId: cree.id,
          action: AUDIT_ACTIONS.APPROVISIONNER,
          // Personne ne décide d'un approvisionnement : il a lieu (`HRP-038`).
          actorUserId: null,
          after: { email, origine: 'sso', configuration: config.id },
        },
        tx,
      );
      return cree.id;
    });
  }

  /**
   * `CA-9` — un compte coupé reste coupé. Un compte **invité** est activé :
   * le fournisseur vient de prouver ce que le lien d'invitation prouvait —
   * la maîtrise de l'adresse — et lui demander un mot de passe serait
   * précisément ce que le SSO existe pour éviter.
   */
  private async exigerUtilisable(
    compte: { id: string; status: string },
    maintenant: Date,
  ): Promise<void> {
    if (compte.status === 'DISABLED') throw new EchecSso('COMPTE_DESACTIVE');
    if (compte.status === 'INVITED') {
      await this.prisma.db.$transaction(async (tx) => {
        const { count } = await tx.user.updateMany({
          where: { id: compte.id, status: 'INVITED' },
          data: { status: 'ACTIVE' },
        });
        if (count === 0) return;
        await tx.invitation.updateMany({
          where: { userId: compte.id, usedAt: null },
          data: { usedAt: maintenant },
        });
        await this.audit.consigner(
          {
            resourceType: AUDIT_RESOURCES.COMPTE,
            resourceId: compte.id,
            action: AUDIT_ACTIONS.ACTIVER,
            actorUserId: compte.id,
            before: { statut: 'INVITED' },
            after: { statut: 'ACTIVE', origine: 'sso' },
          },
          tx,
        );
      });
    }
  }

  private async ouvrir(
    tenantId: string,
    userId: string,
    issuer: string,
    sujet: string | null,
    maintenant: Date,
  ): Promise<SessionSso> {
    // Relu ici, au dernier moment (`CA-9`) : entre le retour du fournisseur
    // et cet instant, le compte a pu être coupé.
    const compte = await this.prisma.db.user.findFirst({
      where: { id: userId },
      select: { status: true },
    });
    if (compte?.status !== 'ACTIVE') throw new EchecSso('COMPTE_DESACTIVE');

    // Aucune épreuve de second facteur : c'est le fournisseur qui
    // authentifie, avec sa politique — ce que `HRP-133` vient précisément
    // donner à l'entreprise.
    const session = await this.auth.ouvrirSession(userId, {}, maintenant);
    if (sujet !== null) {
      await this.prisma.db.ssoIdentity.updateMany({
        where: { userId, issuer, subject: sujet },
        data: { lastLoginAt: maintenant },
      });
    }
    await this.audit.consigner({
      tenantId,
      resourceType: AUDIT_RESOURCES.SESSION,
      resourceId: session.sessionId,
      action: AUDIT_ACTIONS.CONNEXION_SSO,
      actorUserId: userId,
      after: { emetteur: issuer },
    });
    auditEvent(AUDIT_EVENTS.LOGIN_SUCCEEDED, {
      tenantId,
      userId,
      target: { type: 'session', id: session.sessionId },
      outcome: 'success',
      reason: 'sso',
    });
    const roles = await this.attributions.rolesForAccount(tenantId, userId);
    return { session, destination: destinationForRoles(roles) };
  }

  // -------------------------------------------------------------------------
  // Tentatives
  // -------------------------------------------------------------------------

  private async lireTentative(state: string, maintenant: Date) {
    const tentative = await runWithoutTenant(
      'retour du fournisseur d’identité',
      async () =>
        await this.prisma.db.ssoAttempt.findUnique({ where: { stateHash: empreinte(state) } }),
    );
    if (!tentative || tentative.expiresAt <= maintenant) {
      throw new EchecSso('TENTATIVE_INVALIDE', tentative ? 'expiree' : 'inconnue');
    }
    return tentative;
  }

  /**
   * Lit la tentative, vérifie le navigateur, et la fait passer d'un statut à
   * l'autre **une seule fois** — deux retours concurrents n'ouvrent pas deux
   * sessions.
   */
  private async reclamer(
    state: string,
    depuis: 'EN_COURS' | 'VALIDEE',
    vers: 'SERVIE',
    lien: string | undefined,
    maintenant: Date,
  ) {
    const tentative = await this.lireTentative(state, maintenant);
    if (tentative.status !== depuis) throw new EchecSso('TENTATIVE_INVALIDE', 'statut');
    const attendu = Buffer.from(tentative.bindingHash, 'hex');
    const recu = Buffer.from(empreinte(lien ?? ''), 'hex');
    if (lien === undefined || !timingSafeEqual(attendu, recu)) {
      throw new EchecSso('TENTATIVE_INVALIDE', 'autre-navigateur');
    }
    const { count } = await runWithTenant(
      tentative.tenantId,
      async () =>
        await this.prisma.db.ssoAttempt.updateMany({
          where: { id: tentative.id, status: depuis },
          data: { status: vers, finishedAt: maintenant },
        }),
    );
    if (count === 0) throw new EchecSso('TENTATIVE_INVALIDE', 'deja-servie');
    return tentative;
  }

  /**
   * Consigne un refus (`CA-8`) et range la tentative. Le journal reçoit le
   * motif et le détail technique — **jamais** l'assertion ni le jeton, qui
   * seraient une copie d'une pièce d'identité au journal (`HRP-111`).
   */
  private async echouer(tentativeId: string, tenantId: string, cause: unknown): Promise<void> {
    const motif = cause instanceof EchecSso ? cause.motif : 'REPONSE_INVALIDE';
    const detail = cause instanceof EchecSso ? (cause.detail ?? null) : 'erreur-interne';
    logger.warn('Connexion SSO refusée', { tenantId, motif, detail });
    await runWithTenant(tenantId, async () => {
      await this.prisma.db.ssoAttempt.updateMany({
        where: { id: tentativeId, status: { in: ['EN_COURS', 'SERVIE'] } },
        data: { status: 'ECHOUEE', finishedAt: new Date(), failureReason: motif },
      });
    });
    await this.audit.consignerDetache({
      tenantId,
      resourceType: AUDIT_RESOURCES.CONFIGURATION_SSO,
      action: AUDIT_ACTIONS.CONNEXION_SSO_REFUSEE,
      actorUserId: null,
      after: { motif, detail },
    });
    auditEvent(AUDIT_EVENTS.LOGIN_FAILED, { tenantId, outcome: 'failure', reason: `sso:${motif}` });
  }
}
