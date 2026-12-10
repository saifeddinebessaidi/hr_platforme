import { Injectable } from '@nestjs/common';
import { ERROR_CODES } from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { FixedWindowCounter } from '../common/rate-limit/fixed-window';

const logger = createLogger('auth');

/**
 * Limitation de débit de la connexion (HRP-013).
 *
 * Deux compteurs **indépendants**, tous deux nécessaires :
 *
 *  • par adresse IP — freine le balayage d'un grand nombre de comptes depuis
 *    un même poste ;
 *  • par couple (entreprise, adresse électronique) — freine l'acharnement sur
 *    un compte précis depuis un réseau d'adresses IP.
 *
 * Aucun des deux ne suffit seul : le premier est contourné par un botnet, le
 * second par un essai unique sur dix mille comptes.
 *
 * Le comptage lui-même est délégué à `FixedWindowCounter`, partagé avec la
 * demande de réinitialisation (`HRP-014`) : les deux comptent la même chose,
 * mais la connexion refuse en 429 là où la réinitialisation ignore en silence.
 * La décision reste donc ici, jamais dans le compteur.
 *
 * **Portée :** en mémoire du processus. C'est suffisant tant que l'API tourne
 * en un exemplaire (toute la construction). La bascule vers l'hébergement
 * (`HRP-138`) imposera un compteur partagé — faute de quoi N instances
 * multiplieraient le quota par N. Le verrouillage de compte, lui, est porté
 * par `HRP-015` et vit en base.
 */

/** Fenêtre d'observation commune aux deux compteurs. */
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

/** Tentatives tolérées par adresse IP sur la fenêtre. */
export const RATE_LIMIT_PER_IP = 20;

/** Tentatives tolérées par compte visé sur la fenêtre. */
export const RATE_LIMIT_PER_ACCOUNT = 5;

@Injectable()
export class LoginRateLimitService {
  private readonly compteur = new FixedWindowCounter(RATE_LIMIT_WINDOW_MS);

  /**
   * Enregistre une tentative et refuse si l'un des deux quotas est dépassé.
   *
   * La vérification précède la vérification du mot de passe : un refus ne doit
   * rien coûter en calcul Argon2, sinon la limitation devient elle-même le
   * levier du déni de service.
   *
   * @throws ApiException 429 lorsque l'un des quotas est atteint.
   */
  check(cle: { ip: string; tenantSlug: string | null; email: string }, now = Date.now()): void {
    const parIp = this.compteur.hit(cleIp(cle), now);
    const parCompte = this.compteur.hit(cleCompte(cle), now);

    if (parIp > RATE_LIMIT_PER_IP || parCompte > RATE_LIMIT_PER_ACCOUNT) {
      // L'adresse visée n'est pas journalisée : la limitation protège aussi de
      // l'énumération, ses journaux n'ont pas à la défaire (HRP-008).
      logger.warn('Connexion limitée en débit', {
        raison: parIp > RATE_LIMIT_PER_IP ? 'ip' : 'compte',
      });
      throw new ApiException(ERROR_CODES.RATE_LIMITED, 'Too many login attempts');
    }
  }

  /**
   * Remet à zéro les compteurs d'un compte après une connexion réussie.
   *
   * Sans cela, un utilisateur qui se trompe quatre fois puis réussit resterait
   * à une tentative du blocage pendant un quart d'heure.
   */
  reset(cle: { ip: string; tenantSlug: string | null; email: string }): void {
    this.compteur.reset(cleCompte(cle));
    this.compteur.reset(cleIp(cle));
  }

  /**
   * Vide tous les compteurs.
   *
   * Sert aux tests, qui appellent la connexion bien plus souvent qu'un humain
   * depuis une même adresse, et servira au déblocage administratif que
   * `HRP-015` posera au-dessus du verrouillage de compte.
   */
  clearAll(): void {
    this.compteur.clearAll();
  }
}

interface CleDeDebit {
  ip: string;
  tenantSlug: string | null;
  email: string;
}

function cleIp(cle: CleDeDebit): string {
  return `ip:${cle.ip}`;
}

/** Le tenant fait partie de la clé : la même adresse dans deux entreprises est deux comptes. */
function cleCompte(cle: CleDeDebit): string {
  return `compte:${cle.tenantSlug ?? '-'}:${cle.email}`;
}
