import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuthzModule } from '../authz/authz.module';
import { CollecteurCongesReaffectation } from '../conges/reaffectation.worker';
import { CongesModule } from '../conges/conges.module';
import { MailModule } from '../mail/mail.module';
import { InvitationController } from './invitation.controller';
import { InvitationService } from './invitation.service';
import { COLLECTEURS_REAFFECTATION, DesactivationService } from './desactivation.service';
import { UtilisateursController } from './utilisateurs.controller';
import { UtilisateursService } from './utilisateurs.service';

/**
 * Comptes utilisateurs : invitations et acceptation (HRP-023), administration
 * des comptes et de leurs rôles (HRP-024), coupure d'un accès (HRP-025).
 *
 * `forwardRef` vers `AuthModule` : l'acceptation vit sur le contrôleur
 * d'authentification — c'est elle qui ouvre une session — tandis que le
 * service d'invitation a besoin des mots de passe et des sessions. Le cycle
 * est réel et assumé : séparer l'acceptation du reste de l'authentification
 * obligerait à dupliquer la pose du cookie et le calcul de destination.
 */
@Module({
  imports: [forwardRef(() => AuthModule), AuthzModule, MailModule, CongesModule],
  controllers: [InvitationController, UtilisateursController],
  providers: [
    InvitationService,
    UtilisateursService,
    DesactivationService,
    // Les congés sont le **premier** domaine à avoir un valideur
    // (`HRP-063`). Le jeton existait depuis `HRP-025` ; il se remplit ici
    // sans que `DesactivationService` connaisse le domaine, et le prochain
    // — les primes — s'ajoutera à cette fabrique.
    {
      provide: COLLECTEURS_REAFFECTATION,
      useFactory: (conges: CollecteurCongesReaffectation) => [conges],
      inject: [CollecteurCongesReaffectation],
    },
  ],
  exports: [InvitationService, UtilisateursService, DesactivationService],
})
export class UsersModule {}
