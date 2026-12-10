import pino, { type Logger } from 'pino';
import { getTraceContext } from '../trace/trace-context';
import { redact } from './redact';

/**
 * Journalisation structurée (HRP-008).
 *
 * Sortie JSON en production, lisible en développement. Chaque entrée porte
 * niveau, horodatage, `traceId`, `tenantId` et `userId` — les identifiants,
 * jamais le nom ni l'adresse électronique.
 */

const isDev = process.env['NODE_ENV'] === 'development';
const isTest = process.env['NODE_ENV'] === 'test';

export const rootLogger: Logger = pino({
  level: isTest ? 'silent' : isDev ? 'debug' : 'info',
  // Ni `pid` ni `hostname` : ils n'aident pas au diagnostic et brouillent la lecture.
  base: null,
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: (label) => ({ level: label }),
  },
  // Second filet, sous le masquage applicatif : si un champ sensible remonte
  // par un chemin non prévu, pino le masque quand même.
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.token',
      '*.secret',
    ],
    censor: '[masqué]',
  },
  ...(isDev
    ? {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
        },
      }
    : {}),
});

/** Champs de corrélation du contexte courant, ajoutés à chaque entrée. */
function traceFields(): Record<string, string | undefined> {
  const context = getTraceContext();
  if (!context) return {};
  return { traceId: context.traceId, tenantId: context.tenantId, userId: context.userId };
}

export interface AppLogger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

/**
 * Journal nommé par contexte applicatif. Toute donnée jointe passe par
 * `redact` : il n'existe pas de chemin qui écrive un objet brut.
 */
export function createLogger(context: string): AppLogger {
  const emit =
    (level: 'debug' | 'info' | 'warn' | 'error') =>
    (message: string, data?: unknown): void => {
      rootLogger[level](
        { context, ...traceFields(), ...(data === undefined ? {} : { data: redact(data) }) },
        message,
      );
    };

  return {
    debug: emit('debug'),
    info: emit('info'),
    warn: emit('warn'),
    error: emit('error'),
  };
}
