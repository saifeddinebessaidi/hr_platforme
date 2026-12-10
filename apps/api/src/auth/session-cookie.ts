import type { Request, Response } from 'express';
import { SESSION_COOKIE } from './session.service';

/**
 * Pose, lecture et effacement du cookie de session (HRP-013).
 *
 * Le jeton ne transite **jamais** dans le corps d'une réponse ni dans une URL :
 * un cookie `httpOnly` est hors de portée d'un script, ce qui limite une faille
 * XSS à ce qu'elle peut faire dans la page, sans vol de session durable.
 *
 * `cookie-parser` n'est pas installé : la lecture tient en dix lignes et une
 * dépendance de moins est une surface d'attaque de moins sur un chemin qui
 * traite, par définition, des requêtes non authentifiées.
 */

/**
 * `Secure` est posé hors développement seulement : en local, le poste sert en
 * clair sur `localhost` et un cookie `Secure` ne serait jamais renvoyé — la
 * connexion paraîtrait réussir puis échouer à la requête suivante.
 */
function secureCookie(): boolean {
  return process.env['NODE_ENV'] === 'production';
}

/**
 * Cookie d'**indication** de l'entreprise (`HRP-136`).
 *
 * En production, le sous-domaine nomme l'entreprise à chaque requête ; en
 * local tout tient sur `localhost`, et c'est ce cookie, posé **avec la
 * session**, qui la nomme ensuite pour que le routage cherche la session dans
 * la bonne base. Il n'est qu'une indication : il choisit où chercher, il
 * n'ouvre rien. Un cookie falsifié envoie chercher un jeton dans une base où
 * il n'existe pas — 401 —, et l'entreprise de la requête vient toujours de la
 * session (`HRP-011`).
 */
export const COOKIE_ENTREPRISE = {
  name: 'hrp_entreprise',
  httpOnly: true,
  sameSite: 'lax',
  path: '/',
} as const;

/**
 * Clé de `response.locals` où le middleware de routage dépose l'entreprise
 * que la requête a nommée — `null` pour une connexion d'opérateur.
 */
export const ENTREPRISE_NOMMEE = 'hrpEntrepriseNommee';

export function setSessionCookie(response: Response, token: string, expiresAt: Date): void {
  response.cookie(SESSION_COOKIE.name, token, {
    httpOnly: SESSION_COOKIE.httpOnly,
    sameSite: SESSION_COOKIE.sameSite,
    path: SESSION_COOKIE.path,
    secure: secureCookie(),
    expires: expiresAt,
  });

  poserIndication(response, expiresAt);
}

/**
 * Pose ou efface l'indication d'entreprise, selon ce que la requête a nommé.
 *
 * Appelée avec le cookie de session **et** avec celui de l'épreuve de second
 * facteur : l'épreuve vit dans la base de l'entreprise, et sa vérification
 * doit y être routée alors qu'elle ne nomme plus l'entreprise.
 */
function poserIndication(response: Response, expiresAt: Date): void {
  const nommee: unknown = response.locals[ENTREPRISE_NOMMEE];
  if (typeof nommee === 'string') {
    response.cookie(COOKIE_ENTREPRISE.name, nommee, {
      httpOnly: COOKIE_ENTREPRISE.httpOnly,
      sameSite: COOKIE_ENTREPRISE.sameSite,
      path: COOKIE_ENTREPRISE.path,
      secure: secureCookie(),
      expires: expiresAt,
    });
  } else if (nommee === null) {
    response.clearCookie(COOKIE_ENTREPRISE.name, {
      httpOnly: COOKIE_ENTREPRISE.httpOnly,
      sameSite: COOKIE_ENTREPRISE.sameSite,
      path: COOKIE_ENTREPRISE.path,
      secure: secureCookie(),
    });
  }
}

/**
 * Efface le cookie. Les attributs doivent être **identiques** à la pose :
 * un navigateur qui ne retrouve pas le même couple (nom, chemin) laisse
 * l'ancien cookie en place et la déconnexion semble sans effet.
 */
export function clearSessionCookie(response: Response): void {
  response.clearCookie(SESSION_COOKIE.name, {
    httpOnly: SESSION_COOKIE.httpOnly,
    sameSite: SESSION_COOKIE.sameSite,
    path: SESSION_COOKIE.path,
    secure: secureCookie(),
  });
}

/** Jeton de session porté par la requête, ou `undefined`. */
export function readSessionCookie(request: Request): string | undefined {
  return parseCookies(request.headers.cookie)[SESSION_COOKIE.name];
}

/**
 * Cookie de l'épreuve de second facteur (HRP-015, CA-3).
 *
 * Un cookie distinct du cookie de session, et non un jeton rendu dans le
 * corps : il n'ouvre aucun accès, il ne vaut que pour sa propre vérification,
 * et `httpOnly` le met hors de portée d'un script au même titre que la
 * session. Le porter dans le corps obligerait le web à le ranger quelque part
 * — c'est-à-dire, en pratique, dans un stockage lisible par n'importe quel
 * script de la page.
 */
export const MFA_CHALLENGE_COOKIE = {
  name: 'hrp_mfa',
  httpOnly: true,
  sameSite: 'lax',
  path: '/',
} as const;

export function setMfaChallengeCookie(response: Response, token: string, expiresAt: Date): void {
  response.cookie(MFA_CHALLENGE_COOKIE.name, token, {
    httpOnly: MFA_CHALLENGE_COOKIE.httpOnly,
    sameSite: MFA_CHALLENGE_COOKIE.sameSite,
    path: MFA_CHALLENGE_COOKIE.path,
    secure: secureCookie(),
    expires: expiresAt,
  });
  poserIndication(response, expiresAt);
}

export function clearMfaChallengeCookie(response: Response): void {
  response.clearCookie(MFA_CHALLENGE_COOKIE.name, {
    httpOnly: MFA_CHALLENGE_COOKIE.httpOnly,
    sameSite: MFA_CHALLENGE_COOKIE.sameSite,
    path: MFA_CHALLENGE_COOKIE.path,
    secure: secureCookie(),
  });
}

export function readMfaChallengeCookie(request: Request): string | undefined {
  return parseCookies(request.headers.cookie)[MFA_CHALLENGE_COOKIE.name];
}

/** Analyse l'en-tête `Cookie`. Une paire illisible est ignorée, pas fatale. */
export function parseCookies(header: string | undefined): Record<string, string> {
  // Objet sans prototype : un cookie nommé `__proto__` écraserait sinon le
  // prototype de l'objet au lieu d'y ajouter une clé.
  const cookies = Object.create(null) as Record<string, string>;
  if (!header) return cookies;

  for (const paire of header.split(';')) {
    const separateur = paire.indexOf('=');
    if (separateur < 1) continue;

    const nom = paire.slice(0, separateur).trim();
    const valeur = paire.slice(separateur + 1).trim();
    if (!nom || nom in cookies) continue;

    try {
      cookies[nom] = decodeURIComponent(valeur);
    } catch {
      // Valeur mal encodée : on garde la forme brute plutôt que de perdre
      // la requête entière sur un cookie tiers mal formé.
      cookies[nom] = valeur;
    }
  }

  return cookies;
}
