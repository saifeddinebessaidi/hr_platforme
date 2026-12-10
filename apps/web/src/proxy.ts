import { NextResponse, type NextRequest } from 'next/server';

/**
 * Aiguillage des écrans publics et authentifiés (HRP-013).
 *
 * Convention `proxy` de Next 16 — l'ancien nom `middleware` est déprécié.
 *
 * **Ce filtre n'est pas une garde de sécurité.** Il ne vérifie que la
 * *présence* d'un cookie, jamais sa validité : la seule autorité est l'API,
 * qui valide la session en base à chaque appel et répond 401 (`HRP-012`), puis
 * refusera par permission à partir de `HRP-017`. Son rôle est de confort —
 * éviter d'afficher une coquille d'application à quelqu'un qui n'est pas
 * connecté, et de laisser l'écran de connexion à quelqu'un qui l'est.
 *
 * Il pose aussi `no-store` sur les écrans authentifiés : sans cet en-tête, le
 * retour arrière du navigateur réaffiche la page depuis son cache mémoire,
 * après une déconnexion (CA-4).
 */

const COOKIE_DE_SESSION = 'hrp_session';

/** Écrans accessibles sans session. */
const CHEMINS_PUBLICS = ['/connexion', '/mot-de-passe-oublie'];

export function proxy(request: NextRequest): NextResponse {
  const chemin = request.nextUrl.pathname;
  const estPublic = CHEMINS_PUBLICS.some(
    (public_) => chemin === public_ || chemin.startsWith(`${public_}/`),
  );
  const aUnCookie = request.cookies.has(COOKIE_DE_SESSION);

  if (!estPublic && !aUnCookie) {
    const destination = request.nextUrl.clone();
    destination.pathname = '/connexion';
    // Le chemin demandé est conservé pour y revenir après connexion. Il n'est
    // pas repris tel quel plus tard : une URL de retour non vérifiée est une
    // redirection ouverte.
    destination.searchParams.set('suite', chemin);
    return NextResponse.redirect(destination);
  }

  if (estPublic && aUnCookie && chemin === '/connexion') {
    const destination = request.nextUrl.clone();
    destination.pathname = '/';
    destination.search = '';
    return NextResponse.redirect(destination);
  }

  const reponse = NextResponse.next();
  if (!estPublic) {
    reponse.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  }
  return reponse;
}

/**
 * Ressources statiques et images exclues : elles ne portent aucune donnée RH,
 * et les faire passer par le filtre coûterait une traversée par fichier.
 */
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
