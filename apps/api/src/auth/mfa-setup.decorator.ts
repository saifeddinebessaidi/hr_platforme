import { SetMetadata, type CustomDecorator } from '@nestjs/common';

/**
 * Endpoints accessibles à une session contrainte de configurer sa double
 * authentification (HRP-015, CA-5).
 *
 * Le défaut est le refus : une session marquée `mfaSetupRequired` n'atteint
 * **aucun** endpoint gardé, sauf ceux qui portent ce décorateur. C'est la même
 * logique que l'autorisation de `HRP-017` — ce qui n'est pas explicitement
 * ouvert est fermé — appliquée à une contrainte qui, sans cela, se
 * contournerait en appelant directement une autre URL que celle vers laquelle
 * le serveur renvoie.
 *
 * N'en marquer que ce qui sert à lever la contrainte : lire son état, la
 * configurer, l'activer, se déconnecter.
 */
export const MFA_SETUP_ALLOWED = 'mfa-setup-allowed';

export function AutoriseEnConfigurationMfa(): CustomDecorator<string> {
  return SetMetadata(MFA_SETUP_ALLOWED, true);
}
