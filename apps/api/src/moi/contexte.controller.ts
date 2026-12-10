import { Controller, Get, Req, Res } from '@nestjs/common';
import { MFA_SETUP_PATH, destinationForRoles, type ContexteUtilisateur } from '@hrp/shared';
import type { Request, Response } from 'express';
import { AutoriseEnConfigurationMfa } from '../auth/mfa-setup.decorator';
import { SessionRequise } from '../authz/permission.decorator';
import { ContexteService } from './contexte.service';

/**
 * Mon espace — contexte de session (HRP-031).
 *
 * Premier endpoint sous `/moi/`, et il en fixe la règle : **aucun identifiant
 * d'utilisateur en paramètre** (`HRP-068`). On ne lit que son propre
 * contexte ; un endpoint qui accepterait un identifiant serait l'outil rêvé
 * pour inventorier les droits d'autrui.
 *
 * `@SessionRequise()` et non une permission : il n'y a aucune ressource RH
 * derrière, seulement la session elle-même et ce qu'elle a déjà établi.
 * Exiger une permission pour lire ses propres permissions serait circulaire.
 */
@Controller('moi')
export class ContexteController {
  constructor(private readonly contexte: ContexteService) {}

  @Get('contexte')
  @SessionRequise()
  // Ouvert pendant la configuration imposée : c'est par cet appel que le web
  // apprend qu'il doit afficher l'écran de configuration plutôt que
  // l'application (HRP-015, CA-5).
  @AutoriseEnConfigurationMfa()
  async lire(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ContexteUtilisateur> {
    // Un contexte mis en cache survivrait à une déconnexion et au retour
    // arrière du navigateur, qui réafficherait un menu d'administrateur.
    response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');

    // La garde a déjà refusé l'absence d'acteur ; l'assertion ne fait que le
    // dire au compilateur.
    const acteur = request.auth as NonNullable<Request['auth']>;

    return {
      userId: acteur.userId,
      roles: acteur.roles,
      permissions: this.contexte.aplatir(acteur.rights),
      entreprise: await this.contexte.entreprise(acteur.tenantId),
      // La destination reste décidée par le serveur (HRP-013) : une session
      // contrainte n'a qu'un endroit où aller.
      destination: acteur.mfaSetupRequired ? MFA_SETUP_PATH : destinationForRoles(acteur.roles),
      mfaSetupRequired: acteur.mfaSetupRequired,
    };
  }
}
