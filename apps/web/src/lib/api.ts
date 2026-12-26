import { isApiErrorBody, type ApiErrorDetail, type ErrorCode } from '@hrp/shared';

/**
 * Client HTTP de l'API (HRP-007, HRP-013).
 *
 * Deux responsabilités, et pas une de plus :
 *  • envoyer le cookie de session — `credentials: 'include'`, sans quoi aucune
 *    requête authentifiée ne fonctionne depuis un domaine distinct de l'API ;
 *  • ramener **toute** anomalie à la forme d'erreur unique de l'API, pour que
 *    chaque écran puisse l'afficher sans traitement particulier.
 */

export const API_BASE_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4100';
export const API_PREFIX = 'api/v1';

/** Panne réseau : l'API n'a pas répondu, elle n'a donc pas de code à nous donner. */
export const RESEAU = 'RESEAU' as const;

/** Code porté par une erreur d'appel : ceux de l'API, plus la panne réseau. */
export type ClientErrorCode = ErrorCode | typeof RESEAU;

/**
 * Erreur d'appel à l'API.
 *
 * Le `message` reste technique et anglais — c'est celui de l'API. La phrase
 * française se construit à partir du `code`, côté écran (ADR 0002).
 */
export class ApiError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    message: string,
    readonly status: number,
    readonly details?: ApiErrorDetail[],
    readonly traceId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** L'objet lui-même, jamais une chaîne : `apiFetch` l'encode. */
  body?: object;
  signal?: AbortSignal | undefined;
}

/**
 * Appelle l'API et renvoie le corps analysé.
 *
 * @throws ApiError sur toute réponse non `2xx`, et sur une panne réseau.
 */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { method = 'GET', body, signal } = options;

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/${API_PREFIX}${path}`, {
      method,
      // Sans cela, le cookie de session n'est ni envoyé ni accepté dès que le
      // web et l'API ne partagent pas la même origine — ce qui est le cas.
      credentials: 'include',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
      cache: 'no-store',
    });
  } catch (cause) {
    // Une requête annulée n'est pas une panne : l'appelant l'a voulue.
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiError(RESEAU, 'Network request failed', 0);
  }

  if (response.status === 204) return undefined as T;

  const charge: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    if (isApiErrorBody(charge)) {
      throw new ApiError(
        charge.code,
        charge.message,
        response.status,
        charge.details,
        charge.traceId,
      );
    }
    // Réponse d'erreur hors contrat : on ne devine pas, on signale une erreur
    // interne plutôt que d'afficher un corps inconnu à l'utilisateur.
    throw new ApiError(
      'INTERNAL_ERROR',
      `Unexpected error body (${response.status})`,
      response.status,
    );
  }

  return charge as T;
}

/**
 * Télécharge un fichier servi par l'API (HRP-042).
 *
 * Un `fetch` plutôt qu'un lien direct, pour une raison d'écran : un lien vers
 * l'API laisse le navigateur afficher la réponse telle quelle, et un refus
 * `403` se présenterait à l'utilisateur comme un fichier JSON téléchargé.
 * Ici, l'échec reste une `ApiError` que l'écran traduit comme les autres.
 *
 * Le fichier est mis en mémoire **du navigateur** le temps du téléchargement.
 * C'est sans rapport avec le flux côté serveur : celui-ci n'a jamais le
 * fichier entier.
 */
/**
 * Télécharge un contenu binaire, avec la même lecture des erreurs que
 * `apiFetch` : un refus arrive en JSON même quand on attendait un fichier.
 */
export async function apiBlob(path: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/${API_PREFIX}${path}`, {
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(RESEAU, 'Network request failed', 0);
  }

  if (!response.ok) {
    const charge: unknown = await response.json().catch(() => undefined);
    if (isApiErrorBody(charge)) {
      throw new ApiError(charge.code, charge.message, response.status, charge.details);
    }
    throw new ApiError('INTERNAL_ERROR', 'Download failed', response.status);
  }
  return response.blob();
}

export async function apiTelecharger(path: string, nomFichier: string): Promise<void> {
  enregistrerSous(await apiBlob(path), nomFichier);
}

/** Propose un contenu déjà en mémoire au téléchargement. */
export function enregistrerSous(contenu: Blob, nomFichier: string): void {
  const url = URL.createObjectURL(contenu);
  const lien = document.createElement('a');
  lien.href = url;
  lien.download = nomFichier;
  document.body.appendChild(lien);
  lien.click();
  lien.remove();
  // Sans cela, le contenu reste en mémoire jusqu'au rechargement de la page.
  URL.revokeObjectURL(url);
}
