import {
  constants,
  createHash,
  createPublicKey,
  randomBytes,
  verify,
  type KeyObject,
} from 'node:crypto';
import { TOLERANCE_HORLOGE_SSO_MS } from '@hrp/shared';

/** Une clé publiée par le fournisseur (RFC 7517), telle que `createPublicKey` la lit. */
type JsonWebKey = Record<string, unknown> & { kty?: string };

/**
 * OpenID Connect, flux d'autorisation avec PKCE (`HRP-133`).
 *
 * Écrit sur `node:crypto` faute de bibliothèque installable hors ligne : la
 * vérification d'un jeton d'identité tient en peu de règles, et chacune est
 * ici **refusante** —
 *
 *  - algorithmes **asymétriques seulement** (`RS*`, `PS*`, `ES*`) : `none`
 *    est refusé, et `HS256` aussi, qui ferait du secret du client une clé de
 *    signature que le client lui-même pourrait employer ;
 *  - la clé vient du **point de clés configuré**, choisie par `kid` — jamais
 *    d'une clé portée par le jeton (`jwk`, `jku`, `x5u` ignorés) ;
 *  - `iss`, `aud` (et `azp` s'il y a plusieurs audiences), `exp`, `iat` et
 *    `nonce` vérifiés ; l'adresse n'est retenue que si `email_verified` est
 *    **vrai** — une adresse que le fournisseur ne garantit pas ne rattache
 *    rien.
 *
 * Le jeton est obtenu **directement du point de jeton**, par un appel serveur
 * authentifié par le secret du client : il ne transite jamais par le
 * navigateur.
 */

/** Délai d'un appel au fournisseur : au-delà, il est déclaré injoignable. */
export const DELAI_FOURNISSEUR_MS = 10_000;
/** Taille maximale d'une réponse du fournisseur. */
const REPONSE_MAX = 512 * 1024;

export interface DepartOidc {
  state: string;
  nonce: string;
  verificateur: string;
  url: string;
}

export function departOidc(params: {
  pointAutorisation: string;
  clientId: string;
  redirectUri: string;
  state: string;
}): DepartOidc {
  const nonce = randomBytes(24).toString('base64url');
  const verificateur = randomBytes(48).toString('base64url');
  const defi = createHash('sha256').update(verificateur).digest('base64url');
  const url = new URL(params.pointAutorisation);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', 'openid email');
  url.searchParams.set('state', params.state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', defi);
  url.searchParams.set('code_challenge_method', 'S256');
  return { state: params.state, nonce, verificateur, url: url.toString() };
}

/** Le fournisseur n'a pas répondu, ou pas comme un fournisseur répond. */
export class FournisseurInjoignable extends Error {
  constructor(motif: string) {
    super(`Fournisseur injoignable : ${motif}`);
    this.name = 'FournisseurInjoignable';
  }
}

async function appeler(url: string, init: RequestInit): Promise<unknown> {
  let reponse: Response;
  try {
    reponse = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(DELAI_FOURNISSEUR_MS),
    });
  } catch (cause) {
    throw new FournisseurInjoignable(cause instanceof Error ? cause.name : 'réseau');
  }
  const texte = await reponse.text();
  if (texte.length > REPONSE_MAX) throw new FournisseurInjoignable('réponse trop volumineuse');
  if (!reponse.ok) throw new FournisseurInjoignable(`statut ${String(reponse.status)}`);
  try {
    return JSON.parse(texte) as unknown;
  } catch {
    throw new FournisseurInjoignable('réponse illisible');
  }
}

/** Échange le code contre un jeton d'identité, au point de jeton. */
export async function echangerCode(params: {
  pointJeton: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  verificateur: string;
}): Promise<string> {
  const corps = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.verificateur,
  });
  const reponse = await appeler(params.pointJeton, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      // `client_secret_basic` (RFC 6749 §2.3.1) : identifiants encodés en
      // formulaire avant l'encodage Base64.
      authorization: `Basic ${Buffer.from(
        `${encodeURIComponent(params.clientId)}:${encodeURIComponent(params.clientSecret)}`,
      ).toString('base64')}`,
    },
    body: corps.toString(),
  });
  const jeton = (reponse as { id_token?: unknown }).id_token;
  if (typeof jeton !== 'string') throw new FournisseurInjoignable('jeton d’identité absent');
  return jeton;
}

// ---------------------------------------------------------------------------
// Clés du fournisseur
// ---------------------------------------------------------------------------

/** Durée de conservation des clés lues — une rotation se rattrape au `kid` inconnu. */
const CLES_DUREE_MS = 10 * 60 * 1000;
const cacheCles = new Map<string, { lues: number; cles: readonly JsonWebKey[] }>();

export async function clesDuFournisseur(
  pointCles: string,
  forcer = false,
): Promise<readonly JsonWebKey[]> {
  const enCache = cacheCles.get(pointCles);
  if (!forcer && enCache && Date.now() - enCache.lues < CLES_DUREE_MS) return enCache.cles;
  const reponse = await appeler(pointCles, { headers: { accept: 'application/json' } });
  const cles = (reponse as { keys?: unknown }).keys;
  if (!Array.isArray(cles)) throw new FournisseurInjoignable('jeu de clés illisible');
  const lues = cles.filter((c): c is JsonWebKey => typeof c === 'object' && c !== null);
  cacheCles.set(pointCles, { lues: Date.now(), cles: lues });
  return lues;
}

// ---------------------------------------------------------------------------
// Jeton d'identité
// ---------------------------------------------------------------------------

export interface AttentesOidc {
  emetteur: string;
  clientId: string;
  nonce: string;
  maintenant: Date;
}

export interface IdentiteOidc {
  sujet: string;
  email: string | null;
  emailVerifie: boolean;
}

export type RejetOidc =
  | 'jeton-mal-forme'
  | 'algorithme'
  | 'cle-inconnue'
  | 'signature'
  | 'emetteur'
  | 'audience'
  | 'dates'
  | 'nonce'
  | 'sujet-absent';

export type ResultatOidc = { ok: true; identite: IdentiteOidc } | { ok: false; rejet: RejetOidc };

interface Algorithme {
  hachage: 'sha256' | 'sha384' | 'sha512';
  famille: 'RSA' | 'PSS' | 'EC';
}

const ALGORITHMES: Readonly<Record<string, Algorithme>> = {
  RS256: { hachage: 'sha256', famille: 'RSA' },
  RS384: { hachage: 'sha384', famille: 'RSA' },
  RS512: { hachage: 'sha512', famille: 'RSA' },
  PS256: { hachage: 'sha256', famille: 'PSS' },
  PS384: { hachage: 'sha384', famille: 'PSS' },
  PS512: { hachage: 'sha512', famille: 'PSS' },
  ES256: { hachage: 'sha256', famille: 'EC' },
  ES384: { hachage: 'sha384', famille: 'EC' },
  ES512: { hachage: 'sha512', famille: 'EC' },
};

/**
 * Vérifie un jeton d'identité contre un jeu de clés. **Pure** à l'horloge
 * près, qui est passée : c'est ce qui la rend éprouvable sans fournisseur.
 */
export function verifierJetonIdentite(
  jeton: string,
  cles: readonly JsonWebKey[],
  attentes: AttentesOidc,
): ResultatOidc {
  const morceaux = jeton.split('.');
  if (morceaux.length !== 3) return { ok: false, rejet: 'jeton-mal-forme' };
  const [entete64, charge64, signature64] = morceaux as [string, string, string];

  const entete = lireJson(entete64);
  const charge = lireJson(charge64);
  if (!entete || !charge) return { ok: false, rejet: 'jeton-mal-forme' };

  const alg = typeof entete['alg'] === 'string' ? ALGORITHMES[entete['alg']] : undefined;
  if (!alg) return { ok: false, rejet: 'algorithme' };

  const kid = typeof entete['kid'] === 'string' ? entete['kid'] : null;
  const candidates = cles.filter(
    (c) =>
      (kid === null || (c as { kid?: unknown }).kid === kid) &&
      ((c as { use?: unknown }).use === undefined || (c as { use?: unknown }).use === 'sig') &&
      c.kty === (alg.famille === 'EC' ? 'EC' : 'RSA'),
  );
  if (candidates.length === 0) return { ok: false, rejet: 'cle-inconnue' };

  const signe = Buffer.from(`${entete64}.${charge64}`, 'ascii');
  const signature = Buffer.from(signature64, 'base64url');
  const valide = candidates.some((jwk) => {
    let cle: KeyObject;
    try {
      cle = createPublicKey({ key: jwk, format: 'jwk' } as unknown as Parameters<
        typeof createPublicKey
      >[0]);
    } catch {
      return false;
    }
    try {
      if (alg.famille === 'EC') {
        return verify(alg.hachage, signe, { key: cle, dsaEncoding: 'ieee-p1363' }, signature);
      }
      if (alg.famille === 'PSS') {
        return verify(
          alg.hachage,
          signe,
          {
            key: cle,
            padding: constants.RSA_PKCS1_PSS_PADDING,
            saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
          },
          signature,
        );
      }
      return verify(alg.hachage, signe, cle, signature);
    } catch {
      return false;
    }
  });
  if (!valide) return { ok: false, rejet: 'signature' };

  if (charge['iss'] !== attentes.emetteur) return { ok: false, rejet: 'emetteur' };

  const aud = charge['aud'];
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(attentes.clientId)) return { ok: false, rejet: 'audience' };
  // Plusieurs audiences : la partie autorisée doit être ce client (OIDC Core §3.1.3.7).
  if (audiences.length > 1 && charge['azp'] !== attentes.clientId) {
    return { ok: false, rejet: 'audience' };
  }

  const maintenant = attentes.maintenant.getTime();
  const tolerance = TOLERANCE_HORLOGE_SSO_MS;
  const exp = charge['exp'];
  const iat = charge['iat'];
  if (typeof exp !== 'number' || maintenant >= exp * 1000 + tolerance) {
    return { ok: false, rejet: 'dates' };
  }
  if (typeof iat !== 'number' || iat * 1000 > maintenant + tolerance) {
    return { ok: false, rejet: 'dates' };
  }
  const nbf = charge['nbf'];
  if (nbf !== undefined && (typeof nbf !== 'number' || nbf * 1000 > maintenant + tolerance)) {
    return { ok: false, rejet: 'dates' };
  }

  if (charge['nonce'] !== attentes.nonce) return { ok: false, rejet: 'nonce' };

  const sujet = charge['sub'];
  if (typeof sujet !== 'string' || sujet === '') return { ok: false, rejet: 'sujet-absent' };

  const email = typeof charge['email'] === 'string' ? charge['email'] : null;
  return {
    ok: true,
    identite: { sujet, email, emailVerifie: charge['email_verified'] === true },
  };
}

function lireJson(morceau: string): Record<string, unknown> | null {
  try {
    const valeur: unknown = JSON.parse(Buffer.from(morceau, 'base64url').toString('utf8'));
    return typeof valeur === 'object' && valeur !== null && !Array.isArray(valeur)
      ? (valeur as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Identifiant aléatoire opaque — `state`, lien au navigateur. */
export function jetonAleatoire(): string {
  return randomBytes(32).toString('base64url');
}

export function empreinte(valeur: string): string {
  return createHash('sha256').update(valeur).digest('hex');
}
