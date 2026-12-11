import { entetesWebHorsCsp } from '@hrp/shared';
import createNextIntlPlugin from 'next-intl/plugin';
import type { NextConfig } from 'next';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const API_URL = (process.env['API_URL'] ?? 'http://localhost:4100').replace(/\/+$/, '');
/**
 * Web et API sur deux sites distincts : le navigateur appelle le web, qui
 * relaie (voir `API_RELAIS` dans le schéma partagé). La base vide rend les
 * appels relatifs à l'origine de la page.
 */
const RELAIS = process.env['API_RELAIS'] === '1';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Le paquet partagé est compilé par le monorepo, pas publié.
  transpilePackages: ['@hrp/shared'],
  typedRoutes: true,
  // `API_URL` est validée par le schéma partagé ; on l'expose au navigateur
  // sous son nom public plutôt que d'ajouter une variable au `.env`.
  env: {
    NEXT_PUBLIC_API_URL: RELAIS ? '' : API_URL,
  },
  async rewrites() {
    return RELAIS ? [{ source: '/api/v1/:path*', destination: `${API_URL}/api/v1/:path*` }] : [];
  },
  // `X-Powered-By` annonce le moteur et sa version : aucune faille, mais du
  // temps gagné pour qui cherche une version vulnérable (`HRP-101`).
  poweredByHeader: false,
  /**
   * En-têtes de sécurité (`HRP-101`, `CA-3`, `NFR-SEC-04`).
   *
   * Ils viennent de `@hrp/shared`, d'où l'API tire les siens : deux
   * définitions auraient fini par ne pas protéger la même chose, et c'est la
   * plus permissive des deux qu'on aurait lue en croyant lire l'autre.
   *
   * La politique est **plus large en développement** — Next y recourt à
   * `eval` pour le rechargement à chaud — et le dire ici, une fois, évite de
   * relâcher `script-src` en production pour faire taire la console locale.
   *
   * La politique de contenu n'est **pas** posée ici : elle porte un nonce tiré
   * à chaque requête, c'est `src/proxy.ts` qui la pose.
   */
  async headers() {
    const entetes = entetesWebHorsCsp();

    return [
      {
        source: '/:path*',
        headers: Object.entries(entetes).map(([key, value]) => ({ key, value })),
      },
    ];
  },
};

export default withNextIntl(nextConfig);
