import { Module } from '@nestjs/common';
import { createLogger } from '../common/logger/logger';
import { getEnv } from '../config/env';
import { MailQueueWorker } from './mail-queue.worker';
import { MailService } from './mail.service';
import { MAIL_TRANSPORT, type MailTransport } from './mail.types';
import { FileMailTransport } from './transports/file-mail.transport';
import { ProviderMailTransport } from './transports/provider-mail.transport';

const logger = createLogger('mail');

/**
 * Courriels transactionnels (HRP-029).
 *
 * Le transport est choisi **par la configuration**, une seule fois, ici. Aucun
 * appelant ne sait lequel est actif : c'est ce qui permet de changer de
 * fournisseur sans toucher à `HRP-014` ni à `HRP-023`.
 */
export function createMailTransport(): MailTransport {
  const env = getEnv();

  // Garde-fou : en développement et en test, aucun message ne doit pouvoir
  // partir, même si la variable dit le contraire. Une erreur de `.env` ne doit
  // pas envoyer un gabarit en cours d'écriture à un vrai salarié (CA-2).
  const horsProduction = env.NODE_ENV !== 'production';
  if (horsProduction && env.MAIL_TRANSPORT !== 'fichier') {
    logger.warn('MAIL_TRANSPORT ignoré hors production : le transport « fichier » est imposé.', {
      demande: env.MAIL_TRANSPORT,
    });
  }

  return horsProduction || env.MAIL_TRANSPORT === 'fichier'
    ? new FileMailTransport(env.MAIL_DEV_DIR)
    : new ProviderMailTransport(env.MAIL_API_KEY, env.MAIL_FROM);
}

@Module({
  providers: [
    { provide: MAIL_TRANSPORT, useFactory: createMailTransport },
    MailService,
    MailQueueWorker,
  ],
  exports: [MailService, MailQueueWorker],
})
export class MailModule {}
