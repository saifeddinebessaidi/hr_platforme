import { ERROR_CODES } from '@hrp/shared';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ApiException } from '../errors/api-exception';
import { createLogger } from '../logger/logger';
import { FixedWindowCounter } from './fixed-window';
import { LIMITE_DEBIT_METADATA, type LimiteDebit } from './limite-debit.decorator';

const logger = createLogger('limite-debit');

/**
 * Applique la limitation de débit déclarée par l'endpoint (`HRP-101`, `CA-6`).
 *
 * **Garde globale et non intercepteur posé route par route**, pour la raison
 * qui vaut déjà pour l'autorisation (`HRP-017`) et pour la garde de Mon espace
 * (`HRP-068`) : un contrôle posé endpoint par endpoint ne protège que ceux
 * auxquels on a pensé. Ici la garde est globale, l'endpoint **déclare** sa
 * limite, et un test de couverture refuse une route d'export qui n'en déclare
 * aucune.
 *
 * **Elle s'exécute après l'authentification et l'autorisation** : un appel
 * refusé pour défaut de droit ne doit pas consommer le quota de l'acteur, qui
 * deviendrait sinon un moyen d'épuiser le quota de quelqu'un d'autre. L'ordre
 * vient de l'ordre de déclaration des gardes globales dans `AppModule`.
 *
 * **Portée : la mémoire du processus**, comme la limitation de connexion
 * (`HRP-013`). Correct tant que l'API tourne en un exemplaire, faux dès
 * qu'elle se duplique — N instances multiplieraient le quota par N. À
 * remplacer par un compteur partagé à la bascule (`HRP-138`).
 */
@Injectable()
export class LimiteDebitGuard implements CanActivate {
  /**
   * Un compteur par fenêtre, créé à la demande.
   *
   * Les seaux de fenêtres différentes ne peuvent pas partager un compteur —
   * `FixedWindowCounter` porte sa durée —, et en créer un par requête aurait
   * remis le quota à zéro à chaque appel, c'est-à-dire supprimé la limite.
   */
  private readonly compteurs = new Map<number, FixedWindowCounter>();

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const limite = this.reflector.getAllAndOverride<LimiteDebit | undefined>(
      LIMITE_DEBIT_METADATA,
      [context.getHandler(), context.getClass()],
    );
    if (limite === undefined) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const compteur = this.compteurPour(limite.fenetreMs);
    const appels = compteur.hit(`${limite.nom}:${acteurDe(request)}`);

    if (appels > limite.quota) {
      // Le seau est journalisé, l'acteur ne l'est pas : c'est le journal
      // d'audit qui porte qui a exporté quoi (`HRP-042`), pas celui-ci.
      logger.warn('Appel limité en débit', { seau: limite.nom, quota: limite.quota });
      throw new ApiException(ERROR_CODES.RATE_LIMITED, 'Too many requests');
    }
    return true;
  }

  private compteurPour(fenetreMs: number): FixedWindowCounter {
    const existant = this.compteurs.get(fenetreMs);
    if (existant !== undefined) return existant;

    const compteur = new FixedWindowCounter(fenetreMs);
    this.compteurs.set(fenetreMs, compteur);
    return compteur;
  }
}

/**
 * La clé de comptage : l'acteur, à défaut son adresse.
 *
 * L'identifiant de compte est préféré à l'adresse IP parce qu'un export exige
 * une session : derrière une sortie d'entreprise, cinquante personnes
 * partagent une adresse, et les compter ensemble ferait du quota une panne
 * pour les quarante-neuf autres.
 *
 * Le repli sur l'adresse n'est pas de la prudence décorative : il garde la
 * limitation effective si une route limitée devenait un jour publique, cas où
 * l'absence de clé reviendrait à ne compter personne.
 */
function acteurDe(request: Request): string {
  const userId = request.auth?.userId;
  if (userId !== undefined) return `u:${userId}`;
  return `ip:${request.ip ?? request.socket.remoteAddress ?? 'inconnue'}`;
}
