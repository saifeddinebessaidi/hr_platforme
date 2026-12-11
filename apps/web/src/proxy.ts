import { cspWeb } from '@hrp/shared';
import { type NextRequest, NextResponse } from 'next/server';

/**
 * Politique de contenu à nonce (`HRP-101`, `CA-5`).
 *
 * Next App Router rend les données de chaque page en scripts en ligne ; une
 * politique `script-src 'self'` les bloque, et la page ne s'hydrate jamais.
 * Plutôt que `'unsafe-inline'` — qui laisserait s'exécuter une injection
 * stockée —, un nonce est tiré **à chaque requête** : Next le lit dans
 * l'en-tête de requête `Content-Security-Policy` et l'appose sur ses propres
 * scripts ; `x-nonce` le transmet aux scripts posés par l'application.
 */
export function proxy(request: NextRequest): NextResponse {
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
  return reponse;
}

export const config = {
  matcher: [
    {
      // Les fichiers statiques ne sont pas des documents : la politique n'y
      // protège rien. Les préchargements de `next/link` non plus.
      source: '/((?!_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
