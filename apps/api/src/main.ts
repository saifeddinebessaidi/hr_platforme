import 'reflect-metadata';
// Doit précéder tout autre module applicatif : la journalisation lit
// `NODE_ENV` dès son évaluation (HRP-003, HRP-008).
import './config/dotenv';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { EnvValidationError } from '@hrp/shared';
import { AppModule } from './app.module';
import { API_PREFIX } from './common/api.constants';
import { createLogger } from './common/logger/logger';
import { getEnv } from './config/env';

const logger = createLogger('bootstrap');

async function bootstrap(): Promise<void> {
  // La configuration est validée avant toute autre chose : si elle est
  // incomplète, l'application s'arrête ici et non plus tard, en plein appel.
  const env = getEnv();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: false,
    bufferLogs: true,
  });
  // `request.ip` ne vaut l'adresse du client que derrière un nombre **connu** de
  // mandataires (`HRP-101`, `HRP-138`) ; 0 en local, où il n'y en a aucun.
  if (env.TRUST_PROXY > 0) app.set('trust proxy', env.TRUST_PROXY);
  app.setGlobalPrefix(API_PREFIX);
  // Une origine n'a ni chemin ni barre finale : `APP_URL=https://x.app/`
  // renverrait `https://x.app/`, que le navigateur refuse de comparer égal.
  app.enableCors({ origin: new URL(env.APP_URL).origin, credentials: true });
  app.enableShutdownHooks();

  await app.listen(env.API_PORT);
  if (env.TACHES_DE_FOND === 'non') {
    logger.warn('Tâches planifiées éteintes (TACHES_DE_FOND=non) : départs, congés, rappels…');
  }
  logger.info(`API démarrée sur http://localhost:${env.API_PORT}/${API_PREFIX}`);
}

bootstrap().catch((error: unknown) => {
  if (error instanceof EnvValidationError) {
    // Message lisible, sans trace d'exécution : l'anomalie est de configuration.
    process.stderr.write(`\n${error.message}\n\n`);
    process.exit(1);
  }
  logger.error('Échec du démarrage de l’API', { error: (error as Error).message });
  process.exit(1);
});
