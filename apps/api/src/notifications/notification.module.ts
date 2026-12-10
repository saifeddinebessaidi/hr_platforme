import { Global, Module } from '@nestjs/common';
import { AuthzModule } from '../authz/authz.module';
import { MailModule } from '../mail/mail.module';
import { NotificationController } from './notification.controller';
import { NotificationService } from './notification.service';

/**
 * Notifications applicatives (HRP-028).
 *
 * `@Global`, comme le journal d'audit : les congés, la performance, les postes
 * et les primes notifieront tous, et un `imports` oublié dans l'un d'eux se
 * traduirait par une notification manquante — le défaut que ce ticket existe
 * pour empêcher.
 */
@Global()
@Module({
  // `MailModule` : depuis `HRP-066`, une notification peut partir aussi par
  // courriel, et c'est le **type** qui le déclare (`EXI-SOC-05`).
  imports: [AuthzModule, MailModule],
  controllers: [NotificationController],
  providers: [NotificationService],
  exports: [NotificationService],
})
export class NotificationModule {}
