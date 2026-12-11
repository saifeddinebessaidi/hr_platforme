import { Body, Controller, Get, HttpCode, Post, Put, Query, Req, Res } from '@nestjs/common';
import {
  PERMISSIONS,
  activationSsoSchema,
  configurationSsoSchema,
  type CompteSecoursVue,
  type ConfigurationSsoInput,
  type ConfigurationSsoVue,
  type EffectiveRights,
} from '@hrp/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public, RequierePermission } from '../../authz/permission.decorator';
import { API_PREFIX } from '../../common/api.constants';
import { ApiException } from '../../common/errors/api-exception';
import { createLogger } from '../../common/logger/logger';
import { zodPipe } from '../../common/pipes/zod-validation.pipe';
import { getEnv } from '../../config/env';
import { parseCookies, setSessionCookie } from '../session-cookie';
import { TenantResolverService } from '../tenant-resolver.service';
import { ConfigurationSsoService } from './configuration-sso.service';
import { ConnexionSsoService, EchecSso, type SessionSso } from './connexion-sso.service';

const logger = createLogger('sso');

/**
 * Cookie qui lie une tentative au navigateur qui l'a commencée.
 *
 * `SameSite=Lax` comme la session (`HRP-101`), et non `None` : le retour OIDC
 * est une navigation `GET`, qui le porte ; le retour SAML, un `POST`
 * intersite qui ne le porte pas, est donc **suivi d'une seconde étape** en
 * `GET` (`/saml/finaliser`). Chemin restreint aux routes du SSO : il n'a rien
 * à faire ailleurs.
 */
const COOKIE_LIEN = {
  name: 'hrp_sso',
  httpOnly: true,
  sameSite: 'lax',
  path: `/${API_PREFIX}/auth/sso`,
} as const;

function secureCookie(): boolean {
  return process.env['NODE_ENV'] === 'production';
}

const demarrerSchema = z.object({ entreprise: z.string().trim().max(63).optional() }).strict();
const retourOidcSchema = z.object({
  state: z.string().min(1).max(256),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(256).optional(),
  // Le fournisseur peut ajouter `session_state`, `iss`… : on ne les lit pas.
});
const acsSchema = z.object({
  SAMLResponse: z.string().min(1).max(400_000),
  RelayState: z.string().min(1).max(256),
});
const finaliserSchema = z.object({ state: z.string().min(1).max(256) }).strict();

/**
 * Le parcours public de connexion par le fournisseur (`HRP-133`).
 *
 * Quatre routes **publiques** — il n'existe pas encore de session —, inscrites
 * à ce titre dans la liste figée de `permission-coverage.spec.ts`. Aucune ne
 * rend de JSON : ce sont des étapes de navigation, qui se terminent toujours
 * par une **redirection** vers l'application — la destination décidée par le
 * serveur (`HRP-013`), ou l'écran de connexion avec un **motif** et rien
 * d'autre.
 */
@Controller('auth/sso')
export class SsoController {
  constructor(
    private readonly tenants: TenantResolverService,
    private readonly connexion: ConnexionSsoService,
  ) {}

  @Get('demarrer')
  @Public()
  async demarrer(
    @Query() brut: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    interdireLeCache(response);
    try {
      const query = lire(demarrerSchema, brut);
      // `CA-7` — le point d'entrée désigne le tenant, **avant** la redirection.
      const cible = await this.tenants.resolve({
        host: request.headers.host,
        slug: query.entreprise,
      });
      const depart = await this.connexion.demarrer(cible);
      response.cookie(COOKIE_LIEN.name, depart.lien, {
        httpOnly: COOKIE_LIEN.httpOnly,
        sameSite: COOKIE_LIEN.sameSite,
        path: COOKIE_LIEN.path,
        secure: secureCookie(),
        maxAge: 10 * 60 * 1000,
      });
      response.redirect(303, depart.url);
    } catch (cause) {
      versConnexion(response, cause);
    }
  }

  @Get('oidc/retour')
  @Public()
  async retourOidc(
    @Query() brut: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    interdireLeCache(response);
    try {
      const query = lire(retourOidcSchema, brut);
      const ouverte = await this.connexion.retourOidc(
        { state: query.state, code: query.code ?? null, erreur: query.error ?? null },
        lien(request),
      );
      versApplication(response, ouverte);
    } catch (cause) {
      versConnexion(response, cause);
    }
  }

  /**
   * Réception de l'assertion SAML. Pas de quota de débit, dispense nommée
   * dans `limite-debit-coverage.spec.ts` : rien ne s'y devine — l'assertion
   * est signée et liée à une tentative à usage unique —, et un seau par
   * adresse fermerait la porte à un bureau entier derrière une même sortie,
   * un lundi à neuf heures.
   */
  @Post('saml/acs')
  @Public()
  async acsSaml(@Body() brut: unknown, @Res() response: Response): Promise<void> {
    interdireLeCache(response);
    try {
      const corps = lire(acsSchema, brut);
      const state = await this.connexion.receptionSaml({
        reponse: corps.SAMLResponse,
        relayState: corps.RelayState,
      });
      const suite = new URL(
        `/${API_PREFIX}/auth/sso/saml/finaliser`,
        getEnv().API_URL.replace(/\/+$/, '') + '/',
      );
      suite.searchParams.set('state', state);
      response.redirect(303, suite.toString());
    } catch (cause) {
      versConnexion(response, cause);
    }
  }

  @Get('saml/finaliser')
  @Public()
  async finaliserSaml(
    @Query() brut: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    interdireLeCache(response);
    try {
      const query = lire(finaliserSchema, brut);
      versApplication(response, await this.connexion.finaliserSaml(query.state, lien(request)));
    } catch (cause) {
      versConnexion(response, cause);
    }
  }
}

/**
 * Administration de l'authentification unique (`HRP-133`, `CA-4`, `CA-5`).
 */
@Controller('administration/sso')
export class AdministrationSsoController {
  constructor(private readonly configurations: ConfigurationSsoService) {}

  @Get()
  @RequierePermission(PERMISSIONS.ADMINISTRATION_SSO_CONSULTER)
  lire(@Req() requete: Request): Promise<ConfigurationSsoVue> {
    return this.configurations.lire(droits(requete));
  }

  @Put()
  @RequierePermission(PERMISSIONS.ADMINISTRATION_SSO_CONFIGURER)
  enregistrer(
    @Body(zodPipe(configurationSsoSchema)) corps: ConfigurationSsoInput,
    @Req() requete: Request,
  ): Promise<ConfigurationSsoVue> {
    return this.configurations.enregistrer(corps, acteur(requete), droits(requete));
  }

  /** `CA-5` — couper (ou rouvrir) d'un geste, sans ressaisir la configuration. */
  @Post('activation')
  @HttpCode(200)
  @RequierePermission(PERMISSIONS.ADMINISTRATION_SSO_CONFIGURER)
  basculer(
    @Body(zodPipe(activationSsoSchema)) corps: z.infer<typeof activationSsoSchema>,
    @Req() requete: Request,
  ): Promise<ConfigurationSsoVue> {
    return this.configurations.basculer(corps.active, acteur(requete), droits(requete));
  }

  /** Les comptes qui peuvent servir de secours. */
  @Get('secours')
  @RequierePermission(PERMISSIONS.ADMINISTRATION_SSO_CONFIGURER)
  comptesSecoursEligibles(): Promise<CompteSecoursVue[]> {
    return this.configurations.comptesSecoursEligibles();
  }
}

/**
 * Lu dans le gestionnaire et non par un tube de validation : une étape de
 * navigation qui échoue doit **ramener à l'écran de connexion**, pas afficher
 * un corps JSON dans l'onglet de l'utilisateur.
 */
function lire<T>(schema: z.ZodType<T>, brut: unknown): T {
  const lu = schema.safeParse(brut);
  if (!lu.success) throw new EchecSso('TENTATIVE_INVALIDE', 'parametres');
  return lu.data;
}

function lien(request: Request): string | undefined {
  return parseCookies(request.headers.cookie)[COOKIE_LIEN.name];
}

function effacerLien(response: Response): void {
  response.clearCookie(COOKIE_LIEN.name, {
    httpOnly: COOKIE_LIEN.httpOnly,
    sameSite: COOKIE_LIEN.sameSite,
    path: COOKIE_LIEN.path,
    secure: secureCookie(),
  });
}

function versApplication(response: Response, ouverte: SessionSso): void {
  effacerLien(response);
  setSessionCookie(response, ouverte.session.token, ouverte.session.absoluteExpiresAt);
  response.redirect(303, new URL(ouverte.destination, getEnv().APP_URL).toString());
}

/**
 * L'écran de connexion, avec le **motif** et rien d'autre. Une erreur
 * inattendue est journalisée et dite comme une réponse refusée : l'écran n'a
 * pas à distinguer une panne d'un refus pour dire quoi faire.
 */
function versConnexion(response: Response, cause: unknown): void {
  effacerLien(response);
  if (!(cause instanceof EchecSso)) {
    logger.error('Connexion SSO interrompue', {
      erreur: cause instanceof Error ? cause.name : 'inconnue',
    });
  }
  const motif = cause instanceof EchecSso ? cause.motif : 'REPONSE_INVALIDE';
  const url = new URL('/connexion', getEnv().APP_URL);
  url.searchParams.set('sso', motif);
  response.redirect(303, url.toString());
}

function interdireLeCache(response: Response): void {
  response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  response.setHeader('Pragma', 'no-cache');
}

function droits(requete: Request): EffectiveRights {
  const valeur = requete.auth?.rights;
  if (!valeur) throw ApiException.unauthenticated();
  return valeur;
}

function acteur(requete: Request): string {
  const userId = requete.auth?.userId;
  if (userId === undefined) throw ApiException.unauthenticated();
  return userId;
}
