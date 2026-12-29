import { cspWeb } from '@hrp/shared';
import { type NextRequest, NextResponse } from 'next/server';

/** Le cookie de session posé par l'API (`HRP-013`). */
const COOKIE_SESSION = 'hrp_session';

/**
 * Les écrans publics : la connexion et ce qui y mène. Tout le reste suppose
 * une session.
 */
const CHEMINS_PUBLICS: readonly string[] = ['/connexion', '/mot-de-passe-oublie', '/invitation'];

function estPublic(chemin: string): boolean {
  return CHEMINS_PUBLICS.some((public_) => chemin === public_ || chemin.startsWith(`${public_}/`));
}

/**
 * Aiguillage public / authentifié (`HRP-013`) et politique de contenu à
 * nonce (`HRP-101`, `CA-5`).
 *
 * **Ce filtre ne valide aucune session** : il ne regarde que la présence du
 * cookie. Seule l'API décide, en base, à chaque appel. Ce qu'il fait est du
 * confort de navigation — renvoyer vers la connexion, écarter de la
 * connexion qui a déjà une session — et une protection d'un autre ordre :
 * marquer `no-store` les écrans authentifiés, pour que le retour arrière du
 * navigateur ne réaffiche rien après une déconnexion (`HRP-013`, `CA-4`).
 *
 * Next App Router rend les données de chaque page en scripts en ligne ; une
 * politique `script-src 'self'` les bloque, et la page ne s'hydrate jamais.
 * Plutôt que `'unsafe-inline'` — qui laisserait s'exécuter une injection
 * stockée —, un nonce est tiré **à chaque requête** : Next le lit dans
 * l'en-tête de requête `Content-Security-Policy` et l'appose sur ses propres
 * scripts ; `x-nonce` le transmet aux scripts posés par l'application.
 *
 * Les deux rôles vivent dans le même filtre parce que Next n'en admet qu'un :
 * la réécriture de `HRP-101` avait remplacé le premier par le second, et le
 * retour arrière réaffichait de nouveau la page après déconnexion.
 */
export function proxy(request: NextRequest): NextResponse {
  const chemin = request.nextUrl.pathname;
  const avecSession = request.cookies.has(COOKIE_SESSION);
  const public_ = estPublic(chemin);

  if (!public_ && !avecSession) {
    const connexion = new URL('/connexion', request.url);
    connexion.searchParams.set('suite', `${chemin}${request.nextUrl.search}`);
    return NextResponse.redirect(connexion);
  }
  if (chemin === '/connexion' && avecSession) {
    return NextResponse.redirect(new URL('/', request.url));
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const politique = cspWeb({
    origineApi: process.env['API_URL'] ?? 'http://localhost:4100',
    developpement: process.env.NODE_ENV !== 'production',
    nonce,
  });

  const entetesRequete = new Headers(request.headers);
  entetesRequete.set('x-nonce', nonce);
  entetesRequete.set('Content-Security-Policy', politique);

  const reponse = NextResponse.next({ request: { headers: entetesRequete } });
  reponse.headers.set('Content-Security-Policy', politique);
  if (!public_) reponse.headers.set('Cache-Control', 'no-store, max-age=0');
  return reponse;
}

export const config = {
  matcher: [
    {
      // Les fichiers statiques ne sont pas des documents : la politique n'y
      // protège rien. Les préchargements de `next/link` non plus.
      // `api/v1/` : appels relayés vers l'API (`API_RELAIS`) — l'API décide
      // seule de la session, et la renvoyer vers la connexion casserait le login.
      source: '/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|api/v1/).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
