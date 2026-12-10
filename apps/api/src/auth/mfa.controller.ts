import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  destinationForRoles,
  mfaActivateSchema,
  mfaChallengeSchema,
  mfaDisableSchema,
  type MfaActivateInput,
  type MfaActivationResponse,
  type MfaChallengeInput,
  type MfaDisableInput,
  type MfaSetupResponse,
  type MfaStatusResponse,
  type SessionResponse,
} from '@hrp/shared';
import type { Request, Response } from 'express';
import { Public, SessionRequise } from '../authz/permission.decorator';
import { RoleAssignmentService } from '../authz/role-assignment.service';
import { AUDIT_EVENTS, auditEvent } from '../common/audit/audit-log';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';
import { AutoriseEnConfigurationMfa } from './mfa-setup.decorator';
import {
  clearMfaChallengeCookie,
  readMfaChallengeCookie,
  setSessionCookie,
} from './session-cookie';

/**
 * Double authentification (HRP-015).
 *
 * Deux familles d'endpoints, de natures opposées :
 *
 *  • `challenge` est **public** — il se place entre un mot de passe reconnu et
 *    la session, là où il n'existe par définition aucune session. Son autorité
 *    est le cookie d'épreuve, qui n'ouvre rien d'autre que sa propre
 *    vérification ;
 *  • les autres exigent une session et servent à configurer son propre second
 *    facteur. Ils ne prennent **aucun identifiant d'utilisateur** en
 *    paramètre : on ne configure que le sien, et un endpoint qui accepterait
 *    un identifiant serait l'outil rêvé pour réenrôler le compte d'autrui.
 */
@Controller('auth/mfa')
export class MfaController {
  constructor(
    private readonly mfa: MfaService,
    private readonly auth: AuthService,
    private readonly attributions: RoleAssignmentService,
  ) {}

  /**
   * Second facteur présenté à la connexion (CA-3).
   *
   * Accepte un code TOTP ou un code de secours. Épreuve inconnue, expirée,
   * épuisée ou code faux donnent la même réponse — et le même temps.
   */
  @Post('challenge')
  @HttpCode(200)
  // Public par nature : il se place entre un mot de passe reconnu et la
  // session. Son autorité est le cookie d'épreuve, pas une session.
  @Public()
  async challenge(
    @Body(zodPipe(mfaChallengeSchema)) body: MfaChallengeInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponse> {
    interdireLeCache(response);

    const compte = await this.mfa.verifierEpreuve(readMfaChallengeCookie(request), body.code);

    const session = await this.auth.ouvrirSession(compte.userId);

    setSessionCookie(response, session.token, session.absoluteExpiresAt);
    // L'épreuve a servi : son cookie n'a plus de raison d'être dans le
    // navigateur, où il resterait à être renvoyé à chaque requête.
    clearMfaChallengeCookie(response);

    auditEvent(AUDIT_EVENTS.LOGIN_SUCCEEDED, {
      tenantId: compte.tenantId,
      userId: compte.userId,
      target: { type: 'session', id: session.sessionId },
      outcome: 'success',
      reason: 'second facteur vérifié',
    });

    const roles = await this.attributions.rolesForAccount(compte.tenantId, compte.userId);
    return { destination: destinationForRoles(roles) };
  }

  /** État du second facteur du compte courant. */
  @Get()
  @SessionRequise()
  @AutoriseEnConfigurationMfa()
  async statut(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MfaStatusResponse> {
    interdireLeCache(response);
    const acteur = acteurDe(request);

    return this.mfa.statut(acteur.userId, acteur.tenantId, acteur.roles);
  }

  /**
   * Amorce la configuration : renvoie le secret **une seule fois** (CA-3).
   *
   * Le secret ne sort que par cet endpoint, et uniquement tant que la MFA
   * n'est pas confirmée. Aucun endpoint ne le ressort ensuite.
   */
  @Post('configuration')
  @HttpCode(200)
  @SessionRequise()
  @AutoriseEnConfigurationMfa()
  async configurer(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MfaSetupResponse> {
    interdireLeCache(response);

    return this.mfa.demarrerConfiguration(acteurDe(request).userId);
  }

  /**
   * Confirme la configuration et délivre les codes de secours (CA-4).
   *
   * Les huit codes sont renvoyés **ici et nulle part ailleurs** : seules leurs
   * empreintes sont conservées. Les perdre suppose d'en régénérer une série,
   * ce qui invalide la précédente.
   */
  @Post('activation')
  @HttpCode(200)
  @SessionRequise()
  @AutoriseEnConfigurationMfa()
  async activer(
    @Body(zodPipe(mfaActivateSchema)) body: MfaActivateInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MfaActivationResponse> {
    interdireLeCache(response);

    const codesDeSecours = await this.mfa.activer(acteurDe(request).userId, body.code);
    return { codesDeSecours };
  }

  /**
   * Désactive le second facteur, mot de passe à l'appui.
   *
   * **Non ouvert pendant une configuration imposée** : il n'y a rien à
   * désactiver, et l'ouvrir donnerait une issue à la contrainte de `CA-5`.
   */
  @Post('desactivation')
  @HttpCode(204)
  @SessionRequise()
  async desactiver(
    @Body(zodPipe(mfaDisableSchema)) body: MfaDisableInput,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    interdireLeCache(response);
    const acteur = acteurDe(request);

    await this.mfa.desactiver(acteur.userId, acteur.tenantId, acteur.roles, body.password);
  }
}

/** La garde a déjà refusé l'absence d'acteur ; l'assertion le dit au compilateur. */
function acteurDe(request: Request): NonNullable<Request['auth']> {
  return request.auth as NonNullable<Request['auth']>;
}

/**
 * Interdit toute mise en cache. Un secret TOTP ou une liste de codes de
 * secours dans le cache du navigateur serait lisible longtemps après la
 * déconnexion.
 */
function interdireLeCache(response: Response): void {
  response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  response.setHeader('Pragma', 'no-cache');
}
