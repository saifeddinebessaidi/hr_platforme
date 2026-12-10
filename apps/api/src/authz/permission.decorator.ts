import { SetMetadata, type CustomDecorator } from '@nestjs/common';
import { isPermission, type Permission } from '@hrp/shared';

/**
 * Déclaration d'accès d'un endpoint (HRP-017).
 *
 * **Refus par défaut.** Un handler qui ne porte aucun de ces trois marqueurs
 * est inaccessible : la garde répond 403 sans rien exécuter (`CA-1`). Ce n'est
 * pas une sévérité gratuite — c'est la seule façon qu'un endpoint ajouté dans
 * six mois, à la va-vite, ne soit pas ouvert à tous par simple oubli.
 *
 * Les trois marqueurs, du plus ouvert au plus fermé :
 *
 *  • `@Public()` — aucune session. Connexion, mot de passe oublié, sonde de
 *    santé. À poser **consciemment** : c'est la seule porte de sortie.
 *  • `@SessionRequise()` — une session valide suffit, aucune permission
 *    métier. Réservé aux endpoints qui portent sur la session elle-même ou
 *    sur son second facteur : il n'existe aucune ressource RH derrière, donc
 *    aucune permission du catalogue n'aurait de sens.
 *  • `@RequierePermission(code)` — tout le reste. La portée de l'attribution
 *    décide ensuite **sur quelles lignes** la permission s'exerce (`CA-2`).
 *
 * Le test de couverture (`permission-coverage.spec.ts`) vérifie que chaque
 * route de l'application porte exactement un de ces marqueurs (`CA-5`).
 */

export const PERMISSION_METADATA = 'hrp:permission';
export const PUBLIC_METADATA = 'hrp:public';
export const SESSION_ONLY_METADATA = 'hrp:session-requise';

/**
 * Permission exigée par l'endpoint.
 *
 * Le code est confronté au catalogue **au chargement du module**, et non à
 * l'appel : une faute de frappe fait échouer le démarrage de l'API, pas une
 * requête d'utilisateur. Un code inconnu n'étant accordé par aucun rôle,
 * l'endpoint serait sinon silencieusement inaccessible à tout le monde — le
 * genre de panne qui se découvre en recette.
 */
export function RequierePermission(permission: Permission): CustomDecorator<string> {
  if (!isPermission(permission)) {
    throw new Error(
      `Permission inconnue du catalogue : « ${permission} ». ` +
        'Les permissions sont déclarées dans `@hrp/shared` (PERMISSIONS), jamais au point d’appel.',
    );
  }
  return SetMetadata(PERMISSION_METADATA, permission);
}

/** Endpoint réellement public : atteignable sans session. */
export function Public(): CustomDecorator<string> {
  return SetMetadata(PUBLIC_METADATA, true);
}

/**
 * Endpoint qui n'exige qu'une session, sans permission métier.
 *
 * Rien d'autre que la session et son second facteur ne relève de ce
 * marqueur : dès qu'une ressource RH est en jeu, c'est `@RequierePermission`.
 */
export function SessionRequise(): CustomDecorator<string> {
  return SetMetadata(SESSION_ONLY_METADATA, true);
}
