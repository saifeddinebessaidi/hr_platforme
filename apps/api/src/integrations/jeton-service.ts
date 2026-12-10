import { SetMetadata, type CustomDecorator } from '@nestjs/common';
import {
  LONGUEUR_INDICE_JETON,
  PERIMETRES_JETON_SERVICE,
  PREFIXE_JETON_SERVICE,
  type PerimetreJetonService,
} from '@hrp/shared';
import { createHash, randomBytes } from 'node:crypto';
import type { Request } from 'express';

/**
 * Jetons de service (`HRP-134`) — la forme d'un jeton et le marqueur de route.
 *
 * Une valeur est `hrp_svc_` suivi de 32 octets tirés au hasard : une
 * empreinte SHA-256 suffit donc à la stocker, comme un jeton de session
 * (`HRP-013`) — un hachage lent ne protège qu'un secret qu'on peut deviner.
 */

/** Ce que l'authentification d'un jeton pose sur la requête. */
export interface AppelantService {
  jetonId: string;
  tenantId: string;
  nom: string;
  perimetres: readonly PerimetreJetonService[];
  /** Offre de l'entreprise, lue avec le jeton comme une session lit la sienne (`HRP-021`). */
  tenantStatus: string;
  modulesActifs: readonly string[];
}

/**
 * Un jeton présenté mais refusé. Le motif ne sort pas dans la réponse — un
 * 401 se ressemble toujours (`HRP-013`) — mais il sert à la trace : un jeton
 * révoqué qu'on présente encore est un incident, et il a une entreprise.
 */
export interface RefusJetonService {
  motif: 'INCONNU' | 'EXPIRE' | 'REVOQUE' | 'MAL_FORME' | 'TROP_D_ECHECS';
  jetonId?: string;
  tenantId?: string;
}

declare module 'express' {
  interface Request {
    /** Appel authentifié par un jeton de service : `request.auth` est alors absent. */
    service?: AppelantService;
    serviceRefus?: RefusJetonService;
    /** Volume rendu par un handler de service, relu par la trace (`CA-6`). */
    volumeService?: number;
  }
}

export const JETON_SERVICE_METADATA = 'hrp:jeton-service';

/**
 * Quatrième marqueur d'accès, à côté de `@Public()`, `@SessionRequise()` et
 * `@RequierePermission()` (`HRP-017`) : la route n'est ouverte **qu'à un
 * jeton** portant ce périmètre, jamais à une session. Une route en déclare
 * exactement un, et `permission-coverage.spec.ts` le compte.
 */
export function AppelDeService(perimetre: PerimetreJetonService): CustomDecorator<string> {
  if (!(PERIMETRES_JETON_SERVICE as readonly string[]).includes(perimetre)) {
    throw new Error(`Périmètre de jeton inconnu : « ${perimetre} ».`);
  }
  return SetMetadata(JETON_SERVICE_METADATA, perimetre);
}

/** Espace de l'API de service, déclaré en **lecture seule** (`CA-8`). */
export const SEGMENT_SERVICE = 'service';

export function genererJeton(): { valeur: string; empreinte: string; indice: string } {
  const secret = randomBytes(32).toString('base64url');
  const valeur = `${PREFIXE_JETON_SERVICE}${secret}`;
  return {
    valeur,
    empreinte: empreinteJeton(valeur),
    indice: secret.slice(0, LONGUEUR_INDICE_JETON),
  };
}

export function empreinteJeton(valeur: string): string {
  return createHash('sha256').update(valeur).digest('hex');
}

/** 43 caractères base64url : la seule forme qu'on cherche en base. */
const FORME_JETON = new RegExp(`^${PREFIXE_JETON_SERVICE}[A-Za-z0-9_-]{43}$`, 'u');

export function jetonBienForme(valeur: string): boolean {
  return FORME_JETON.test(valeur);
}

/**
 * Le jeton présenté, ou `null`. Seul l'en-tête `Authorization: Bearer` est
 * lu — jamais un paramètre d'URL, qui finirait dans les journaux d'un proxy.
 */
export function jetonPresente(request: Request): string | null {
  const entete = request.headers.authorization;
  if (typeof entete !== 'string') return null;
  const [schema, valeur] = entete.trim().split(/\s+/u);
  if (schema?.toLowerCase() !== 'bearer' || valeur === undefined) return null;
  return valeur.startsWith(PREFIXE_JETON_SERVICE) ? valeur : null;
}
