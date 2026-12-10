import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'prisma/config';

/**
 * Configuration du CLI Prisma (HRP-002).
 *
 * Depuis Prisma 7, la chaîne de connexion ne figure plus dans
 * `schema.prisma` : elle est lue ici, depuis l'environnement. Conséquence
 * utile — **aucune chaîne de connexion n'apparaît en clair dans le dépôt**
 * (CA-6), et la bascule vers l'hébergement (`HRP-138`) ne touche pas le schéma.
 */
const repoRoot = resolve(__dirname, '../..');
const envFile = resolve(repoRoot, '.env');
if (existsSync(envFile)) loadDotenv({ path: envFile, quiet: true });

const url = process.env['DATABASE_URL'];
if (!url) {
  throw new Error(
    'DATABASE_URL est absente. Copier .env.example en .env puis la renseigner (HRP-003).',
  );
}

/**
 * Base fantôme utilisée par `prisma migrate dev` pour vérifier qu'une migration
 * s'applique à partir d'un schéma vierge.
 *
 * C'est exactement le rôle de `hrp_scratch` (HRP-002) : un bac à sable jetable.
 * La désigner explicitement évite d'accorder `CREATEDB` au rôle applicatif —
 * Prisma créerait sinon une base temporaire de lui-même.
 */
/**
 * Hébergé (`HRP-138`, `CA-3`) : l'application lit la chaîne _pooled_
 * (`DATABASE_URL`), le CLI — migrations comprises — la chaîne _direct_
 * (`DIRECT_URL`), le pooler de Neon ne supportant ni les verrous consultatifs
 * de `migrate` ni les transactions longues. En local, aucune `DIRECT_URL` :
 * les deux chaînes sont la même.
 *
 * La base fantôme n'existe qu'en local : chez l'hébergeur il n'y a pas de
 * `hrp_scratch`, et `migrate deploy` — seule commande admise hors poste — n'en
 * a pas besoin.
 */
const directUrl = process.env['DIRECT_URL'];
const cliUrl = directUrl ?? url;
const shadowDatabaseUrl = directUrl
  ? undefined
  : url.replace(/\/[^/?]+(\?|$)/, '/hrp_scratch$1');

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: shadowDatabaseUrl ? { url: cliUrl, shadowDatabaseUrl } : { url: cliUrl },
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
});
