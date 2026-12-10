import { Module, forwardRef } from '@nestjs/common';
import { AuthzModule } from '../authz/authz.module';
import { UsersModule } from '../users/users.module';
import { MailModule } from '../mail/mail.module';
import { AccountLockoutService } from './account-lockout.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginRateLimitService } from './login-rate-limit.service';
import { MfaController } from './mfa.controller';
import { MfaService } from './mfa.service';
import { PasswordResetService } from './password-reset.service';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';
import { TenantResolverService } from './tenant-resolver.service';
import { ConfigurationSsoService } from './sso/configuration-sso.service';
import { ConnexionSsoService } from './sso/connexion-sso.service';
import { AdministrationSsoController, SsoController } from './sso/sso.controller';

/**
 * Authentification : comptes, mots de passe et sessions (`HRP-012`), connexion
 * et déconnexion (`HRP-013`), récupération de mot de passe (`HRP-014`),
 * verrouillage après échecs répétés et double authentification (`HRP-015`).
 *
 * L'autorisation par permission relève de `HRP-017`.
 */
@Module({
  // La récupération de mot de passe envoie deux courriels (HRP-014, CA-4), le
  // verrouillage et la MFA un chacun (HRP-015, CA-1).
  // Les contrôleurs de connexion lisent les rôles de l'acteur (HRP-016).
  imports: [MailModule, AuthzModule, forwardRef(() => UsersModule)],
  // `HRP-133` — authentification unique, parcours public et administration.
  controllers: [AuthController, MfaController, SsoController, AdministrationSsoController],
  providers: [
    PasswordService,
    SessionService,
    AuthService,
    TenantResolverService,
    LoginRateLimitService,
    PasswordResetService,
    AccountLockoutService,
    MfaService,
    ConfigurationSsoService,
    ConnexionSsoService,
  ],
  exports: [
    PasswordService,
    SessionService,
    AuthService,
    TenantResolverService,
    PasswordResetService,
    AccountLockoutService,
    MfaService,
  ],
})
export class AuthModule {}
