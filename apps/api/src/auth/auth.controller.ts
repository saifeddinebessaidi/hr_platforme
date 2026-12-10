import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  LOGIN_STATUS,
  MFA_SETUP_PATH,
  accepterInvitationSchema,
  destinationForRoles,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  type AcceptationResponse,
  type AccepterInvitationInput,
  type ForgotPasswordInput,
  type LoginInput,
  type LoginResponse,
  type ResetPasswordInput,
} from '@hrp/shared';
import type { Request, Response } from 'express';
import { Public, SessionRequise } from '../authz/permission.decorator';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { AUDIT_EVENTS, auditEvent } from '../common/audit/audit-log';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { InvitationService } from '../users/invitation.service';
import { LimiteJetonPublic } from '../common/rate-limit/limite-debit.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { AuthService, normalise } from './auth.service';
import { LoginRateLimitService } from './login-rate-limit.service';
import { MfaService } from './mfa.service';
import { AutoriseEnConfigurationMfa } from './mfa-setup.decorator';
import { ConnexionSsoService } from './sso/connexion-sso.service';
import { PasswordResetService } from './password-reset.service';
import {
  clearMfaChallengeCookie,
  clearSessionCookie,
  readSessionCookie,
  setMfaChallengeCookie,
  setSessionCookie,
} from './session-cookie';
import { SessionService } from './session.service';
import { TenantResolverService } from './tenant-resolver.service';

const logger = createLogger('auth');

/** Règle du refus d'un mot de passe quand le SSO est imposé (`HRP-133`). */
export const SSO_REQUIS = 'sso-requis';

/** Acteur courant, tel que le web l'affiche. Aucune donnée nominative. */
interface CurrentUserResponse {
  userId: string;
  tenantId: string | null;
  roles: readonly string[];
  destination: string;
  /** L'entreprise impose un second facteur que ce compte n'a pas configuré (HRP-015, CA-5). */
  mfaSetupRequired: boolean;
}

/**
 * Connexion et déconnexion (HRP-013).
 *
 * Trois principes tenus ici :
 *  • **message neutre** — une adresse inconnue, un mot de passe faux, un
 *    compte désactivé et une entreprise inexistante donnent exactement la même
 *    réponse (CA-2, CA-3) ;
 *  • **jeton hors de portée du script** — il part dans un cookie `httpOnly`,
 *    jamais dans le corps de la réponse ;
 *  • **rien en cache** — `no-store` sur chaque réponse, pour que le retour
 *    arrière du navigateur ne ressorte pas une réponse authentifiée (CA-4).
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly invitations: InvitationService,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly tenants: TenantResolverService,
    private readonly rateLimit: LoginRateLimitService,
    private readonly passwordReset: PasswordResetService,
    private readonly mfa: MfaService,
    private readonly attributions: RoleAssignmentService,
    private readonly sso: ConnexionSsoService,
  ) {}

  @Post('login')
  @HttpCode(200)
  @Public()
  async login(
    @Body(zodPipe(loginSchema)) body: LoginInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginResponse> {
    interdireLeCache(response);

    const cible = await this.tenants.resolve({
      host: request.headers.host,
      slug: body.entreprise,
    });
    const tenantSlug = TenantResolverService.slugPour(cible);
    const email = normalise(body.email);
    const cleDeDebit = { ip: adresseAppelante(request), tenantSlug, email };

    // Avant toute vérification de mot de passe : un refus de débit ne doit
    // coûter aucun calcul Argon2, sinon la limitation devient elle-même le
    // levier du déni de service.
    this.rateLimit.check(cleDeDebit);

    // Entreprise suspendue (`HRP-021`, CA-1) : refus nommé, **avant** toute
    // vérification d'identifiants. Vérifier le mot de passe d'abord ne
    // changerait pas la réponse et ferait d'une entreprise fermée un oracle à
    // mots de passe — exactement ce que la suspension est censée fermer.
    if (cible.kind === 'suspendue') {
      logger.info('Connexion refusée — entreprise suspendue', { tenantSlug });
      throw ApiException.tenantSuspendu();
    }

    try {
      const compte = await this.auth.verifyCredentials({
        // Une entreprise inconnue donne un identifiant impossible plutôt qu'une
        // erreur distincte : l'échec emprunte le même chemin, et coûte le même
        // temps, qu'un mot de passe faux (CA-2).
        tenantId: TenantResolverService.tenantIdPour(cible),
        email,
        password: body.password,
      });

      // HRP-133, CA-4 : l'authentification unique active, le mot de passe
      // n'ouvre plus que les comptes de secours. Vérifié **après** le mot de
      // passe : avant, la réponse dirait à qui ne le connaît pas que le compte
      // existe. Le refus nomme la porte à prendre plutôt qu'un échec muet.
      if (!(await this.sso.motDePasseAdmis(compte.tenantId, compte.id))) {
        throw ApiException.forbidden('Single sign-on is required', [
          { field: 'email', rule: SSO_REQUIS },
        ]);
      }

      // HRP-015, CA-3 : la MFA est active — le mot de passe reconnu n'ouvre
      // aucune session. Le compteur de débit n'est **pas** remis à zéro ici :
      // qui détient le mot de passe sans le second facteur ne doit pas pouvoir
      // réarmer son quota de tentatives à volonté.
      if (this.mfa.estActive(compte)) {
        const epreuve = await this.mfa.ouvrirEpreuve(compte.id);
        setMfaChallengeCookie(response, epreuve.token, epreuve.expiresAt);

        logger.info('Second facteur demandé', {
          tenantId: compte.tenantId,
          userId: compte.id,
        });
        return { statut: LOGIN_STATUS.MFA_REQUISE };
      }

      // HRP-015, CA-5 : l'entreprise impose la MFA au rôle de ce compte, qui
      // ne l'a pas configurée. La session est ouverte — il faut être
      // authentifié pour configurer son second facteur — mais marquée : la
      // garde ne lui ouvrira que les endpoints de configuration.
      const roles = await this.attributions.rolesForAccount(compte.tenantId, compte.id);
      const doitConfigurer = await this.mfa.politiqueExige(compte.tenantId, roles);

      const session = await this.auth.ouvrirSession(compte.id, {
        mfaSetupRequired: doitConfigurer,
      });

      this.rateLimit.reset(cleDeDebit);
      setSessionCookie(response, session.token, session.absoluteExpiresAt);

      auditEvent(AUDIT_EVENTS.LOGIN_SUCCEEDED, {
        tenantId: compte.tenantId,
        userId: compte.id,
        target: { type: 'session', id: session.sessionId },
        outcome: 'success',
        ...(doitConfigurer ? { reason: 'configuration MFA exigée par la politique' } : {}),
      });

      return {
        statut: LOGIN_STATUS.SESSION,
        destination: doitConfigurer ? MFA_SETUP_PATH : destinationForRoles(roles),
      };
    } catch (erreur) {
      auditEvent(AUDIT_EVENTS.LOGIN_FAILED, {
        tenantId: cible.kind === 'entreprise' ? cible.tenantId : null,
        outcome: 'failure',
        // Le motif reste grossier à dessein : distinguer « compte inconnu » de
        // « mot de passe faux » dans l'audit ne gêne pas, mais le journal
        // n'emporte ni l'adresse saisie ni le mot de passe.
        reason: erreur instanceof ApiException ? erreur.code : 'erreur-interne',
      });
      throw erreur;
    }
  }

  /**
   * Demande de réinitialisation (HRP-014, CA-1).
   *
   * Toujours 204, quoi qu'il arrive : adresse inconnue, compte désactivé,
   * entreprise inexistante ou quota de demandes atteint donnent la même
   * réponse. Distinguer ces cas ferait de ce formulaire — qui ne demande
   * aucun mot de passe — l'outil d'énumération des salariés d'une entreprise.
   */
  @LimiteJetonPublic()
  @Post('password/forgot')
  @HttpCode(204)
  @Public()
  async forgotPassword(
    @Body(zodPipe(forgotPasswordSchema)) body: ForgotPasswordInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    interdireLeCache(response);

    const cible = await this.tenants.resolve({
      host: request.headers.host,
      slug: body.entreprise,
    });

    await this.passwordReset.requestReset({ cible, email: body.email });
  }

  /**
   * Définition d'un nouveau mot de passe (HRP-014, CA-2, CA-3, CA-4).
   *
   * Un lien inconnu, expiré ou déjà servi reçoit le même 409 : qui essaie des
   * jetons au hasard n'apprend pas lequel a existé. Le web traduit ce code, sur
   * cet écran, en invitation à refaire la demande.
   */
  @LimiteJetonPublic()
  @Post('password/reset')
  @HttpCode(204)
  @Public()
  async resetPassword(
    @Body(zodPipe(resetPasswordSchema)) body: ResetPasswordInput,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    interdireLeCache(response);
    await this.passwordReset.resetPassword(body.token, body.password);
  }

  /**
   * Acceptation d'une invitation (`HRP-023`, CA-2).
   *
   * Public par nature : l'invité n'a pas encore de compte utilisable, et c'est
   * le jeton du lien qui tient lieu d'autorité. La session est ouverte dans la
   * foulée — lui redemander de se connecter avec le mot de passe qu'il vient
   * de choisir n'apporterait rien.
   */
  @LimiteJetonPublic()
  @Post('invitation/accepter')
  @HttpCode(200)
  @Public()
  async accepterInvitation(
    @Body(zodPipe(accepterInvitationSchema)) body: AccepterInvitationInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AcceptationResponse> {
    interdireLeCache(response);

    // CA-6 : le lien peut être ouvert depuis un navigateur déjà connecté sous
    // un autre compte. La session en cours tombe **avant** toute chose : sans
    // cela, le cookie remplacé laisserait une session valide derrière lui, et
    // l'invité serait à deux endroits à la fois.
    await this.invitations.fermerSessionEnCours(readSessionCookie(request));
    // Le cookie n'est pas effacé ici : la session de l'invité est posée
    // quelques lignes plus bas et le remplace. Émettre les deux en-têtes
    // laisserait le navigateur choisir, ce qui n'est pas une façon de décider
    // qui est connecté.
    clearMfaChallengeCookie(response);

    const { userId, tenantId } = await this.invitations.accepter(body.jeton, body.motDePasse);

    const roles = await this.attributions.rolesForAccount(tenantId, userId);
    const doitConfigurer = await this.mfa.politiqueExige(tenantId, roles);

    const session = await this.auth.ouvrirSession(userId, { mfaSetupRequired: doitConfigurer });
    setSessionCookie(response, session.token, session.absoluteExpiresAt);

    auditEvent(AUDIT_EVENTS.LOGIN_SUCCEEDED, {
      tenantId,
      userId,
      target: { type: 'session', id: session.sessionId },
      outcome: 'success',
      reason: 'acceptation d’une invitation',
    });

    return {
      statut: 'session',
      destination: doitConfigurer ? MFA_SETUP_PATH : destinationForRoles(roles),
    };
  }

  /**
   * Déconnexion. Idempotente et toujours 204 : une session déjà close, ou
   * absente, n'est pas une anomalie du point de vue de l'appelant — et
   * distinguer les deux cas renseignerait sur la validité d'un jeton volé.
   */
  @Post('logout')
  @HttpCode(204)
  // Public, et non « session requise » : se déconnecter sans session valide
  // doit effacer le cookie du navigateur plutôt que renvoyer 401, sinon un
  // jeton périmé reste coincé dans le navigateur de l'utilisateur.
  @Public()
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    interdireLeCache(response);

    const token = readSessionCookie(request);
    if (token) await this.sessions.revoke(token);

    // Le cookie est effacé dans tous les cas : un jeton devenu invalide ne doit
    // pas rester dans le navigateur à être renvoyé à chaque requête.
    clearSessionCookie(response);
    // Une épreuve de second facteur abandonnée en cours de route ne doit pas
    // traîner dans le navigateur : la connexion suivante en ouvre une neuve.
    clearMfaChallengeCookie(response);

    if (request.auth) {
      auditEvent(AUDIT_EVENTS.LOGOUT, {
        tenantId: request.auth.tenantId,
        userId: request.auth.userId,
        target: { type: 'session', id: request.auth.sessionId },
        outcome: 'success',
      });
    }
  }

  /**
   * Acteur courant. Sert au web à savoir s'il doit afficher l'application ou
   * renvoyer vers la connexion — et au test de `CA-4` : après déconnexion, cet
   * appel répond 401.
   */
  @Get('moi')
  // Une session suffit : cet endpoint ne décrit que la session elle-même,
  // aucune ressource RH n'est derrière (HRP-017).
  @SessionRequise()
  // Ouvert pendant la configuration imposée : c'est par cet appel que le web
  // apprend qu'il doit afficher l'écran de configuration plutôt que
  // l'application (HRP-015, CA-5).
  @AutoriseEnConfigurationMfa()
  moi(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): CurrentUserResponse {
    interdireLeCache(response);

    // La garde a déjà refusé l'absence d'acteur ; l'assertion ne fait que le
    // dire au compilateur.
    const acteur = request.auth as NonNullable<Request['auth']>;

    return {
      userId: acteur.userId,
      tenantId: acteur.tenantId,
      roles: acteur.roles,
      // La destination reste décidée par le serveur (HRP-013) : une session
      // contrainte n'a qu'un endroit où aller.
      destination: acteur.mfaSetupRequired ? MFA_SETUP_PATH : destinationForRoles(acteur.roles),
      mfaSetupRequired: acteur.mfaSetupRequired,
    };
  }
}

/**
 * Interdit toute mise en cache de la réponse (CA-4).
 *
 * Sans cela, le retour arrière du navigateur peut réafficher une réponse
 * authentifiée servie depuis le cache mémoire, après la déconnexion.
 */
function interdireLeCache(response: Response): void {
  response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  response.setHeader('Pragma', 'no-cache');
}

/**
 * Adresse appelante, pour le compteur de débit.
 *
 * `request.ip` ne vaut l'adresse réelle que si `trust proxy` est configuré en
 * accord avec le reverse proxy réel : `TRUST_PROXY` (`HRP-138`), posé dans `main.ts`.
 * En local, l'application est jointe directement et la valeur est exacte.
 */
function adresseAppelante(request: Request): string {
  return request.ip ?? request.socket.remoteAddress ?? 'inconnue';
}
