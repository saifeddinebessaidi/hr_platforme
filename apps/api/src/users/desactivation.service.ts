import { Inject, Injectable, Optional } from '@nestjs/common';
import type { TravailEnAttente } from '@hrp/shared';
import { SessionService } from '../auth/session.service';
import { createLogger } from '../common/logger/logger';
import { PrismaService } from '../prisma/prisma.service';

const logger = createLogger('users');

/**
 * Jeton d'injection des collecteurs de réaffectation (`CA-5`).
 *
 * Un **multi-provider** plutôt qu'une liste tenue ici : le jour où les congés
 * (`HRP-056`) puis les primes auront des valideurs, leur module déclarera son
 * collecteur et ce service n'aura pas à les connaître. Une liste centrale
 * aurait exigé que `users` importe tous les domaines métier — l'inverse du
 * découpage, et un cycle d'imports garanti.
 */
export const COLLECTEURS_REAFFECTATION = Symbol('COLLECTEURS_REAFFECTATION');

/**
 * Un domaine qui sait dire ce qu'un compte laisse en plan.
 *
 * Il **ne réaffecte rien** : décider à qui revient une demande est une
 * décision humaine, pas un effet de bord d'une coupure d'accès.
 */
export interface CollecteurDeReaffectation {
  readonly domaine: string;
  enAttentePour(userId: string): Promise<readonly TravailEnAttente[]>;
}

/** Ce que la coupure a effectivement fermé. Consigné au journal. */
export interface EffetsDeDesactivation {
  sessions: number;
  invitations: number;
  jetonsDeReinitialisation: number;
  reaffectations: readonly TravailEnAttente[];
}

/**
 * Coupure d'un accès utilisateur (HRP-025).
 *
 * **Point d'ancrage unique** : c'est ici que passera la désactivation
 * automatique d'un employé parti (`HRP-038`), et non dans un second chemin qui
 * oublierait la moitié des effets. L'écran d'administration (`HRP-024`)
 * l'appelle déjà.
 *
 * Trois portes se ferment ensemble, et il faut les trois : une session ouverte
 * reste valable jusqu'à son expiration, un lien d'invitation encore vivant
 * rouvre un compte, et un jeton de réinitialisation en vaut un mot de passe.
 * N'en fermer que deux, c'est n'en fermer aucune.
 *
 * Ce qui n'est **pas** touché : les rôles, le compte, et tout ce qu'il a
 * produit. Une réactivation (`CA-4`) n'a donc rien à reconstituer.
 */
@Injectable()
export class DesactivationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    @Optional()
    @Inject(COLLECTEURS_REAFFECTATION)
    private readonly collecteurs: readonly CollecteurDeReaffectation[] = [],
  ) {}

  /**
   * Ferme tout ce qui donne accès au compte, et recense ce qu'il laisse.
   *
   * Les sessions sont fermées **en premier** : c'est la porte par laquelle
   * quelqu'un est peut-être en train d'entrer, et les deux autres ne servent
   * qu'à plus tard. Elles le sont hors transaction, par le service de session
   * qui sait le faire hors portée tenant.
   */
  async couper(userId: string, now: Date = new Date()): Promise<EffetsDeDesactivation> {
    const sessions = await this.sessions.revokeAllForUser(userId, now);

    // Invitation encore ouverte : fermée, sinon le lien reçu la semaine
    // dernière rouvrirait le compte qu'on vient de couper. `usedAt` tient lieu
    // de « n'est plus utilisable » — c'est déjà ce qu'en fait un renvoi
    // (`HRP-023`, CA-4), et la trace du geste est au journal.
    const { count: invitations } = await this.prisma.db.invitation.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: now },
    });

    // Un jeton de réinitialisation vaut un mot de passe : le laisser vivre
    // rendrait la coupure réversible par courriel.
    const { count: jetons } = await this.prisma.db.passwordResetToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: now },
    });

    const reaffectations = await this.recenser(userId);

    logger.info('Accès coupé', {
      userId,
      sessions,
      invitations,
      jetonsDeReinitialisation: jetons,
      aReaffecter: reaffectations.length,
    });

    return {
      sessions,
      invitations,
      jetonsDeReinitialisation: jetons,
      reaffectations,
    };
  }

  /**
   * Recense ce que le compte laisse en attente (`CA-5`).
   *
   * Un collecteur en échec ne fait pas échouer la coupure : couper l'accès est
   * souvent un geste d'urgence, et le faire dépendre de la disponibilité d'un
   * module de congés serait prendre le risque pour le confort. Le défaut est
   * tracé, et le signalement sera incomplet — pas l'accès maintenu.
   */
  private async recenser(userId: string): Promise<readonly TravailEnAttente[]> {
    const travaux: TravailEnAttente[] = [];

    for (const collecteur of this.collecteurs) {
      try {
        travaux.push(...(await collecteur.enAttentePour(userId)));
      } catch (error) {
        logger.error('Recensement des réaffectations en échec', {
          userId,
          domaine: collecteur.domaine,
          error: (error as Error).message,
        });
      }
    }

    return travaux.filter((travail) => travail.nombre > 0);
  }
}
