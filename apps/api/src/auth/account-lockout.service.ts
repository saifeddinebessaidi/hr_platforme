import { Injectable } from '@nestjs/common';
import { ERROR_CODES, LOCKOUT_THRESHOLD, LOCKOUT_WINDOW_MINUTES } from '@hrp/shared';
import { AUDIT_EVENTS, auditEvent } from '../common/audit/audit-log';
import { ApiException } from '../common/errors/api-exception';
import { createLogger } from '../common/logger/logger';
import { maskEmail } from '../common/logger/redact';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { getEnv } from '../config/env';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { prenomProvisoire } from './prenom-provisoire';

const logger = createLogger('auth');

/**
 * Verrouillage d'un compte après échecs répétés (HRP-015, CA-1 et CA-2).
 *
 * À distinguer de la limitation de débit de `HRP-013`, qui vit en mémoire du
 * processus et compte des *requêtes* par adresse IP et par adresse visée. Ici,
 * on compte des *échecs d'authentification avérés*, par compte, **en base** :
 *
 *  • un redémarrage de l'API ne rend pas à l'attaquant les essais consommés ;
 *  • le verrou tient quel que soit le nombre d'instances d'API — ce que la
 *    limitation en mémoire ne saura pas faire après la bascule (`HRP-138`) ;
 *  • le titulaire du compte est prévenu, ce qu'un compteur anonyme ne permet
 *    pas.
 *
 * **Le refus emprunte le code de la limitation de débit** (429), et non un
 * code propre. Un code distinct ne s'obtiendrait que sur un compte réellement
 * existant et verrouillé : il ferait de l'écran de connexion un détecteur de
 * comptes. Avec le même 429 que le compteur anonyme, rien ne distingue un
 * compte verrouillé d'une adresse inconnue matraquée.
 */

export const LOCKOUT_WINDOW_MS = LOCKOUT_WINDOW_MINUTES * 60 * 1000;

/** Issue d'un échec : combien d'échecs dans la série, et jusqu'à quand le verrou. */
export interface DecisionDeVerrou {
  echecs: number;
  lockedUntil: Date | null;
}

/**
 * Décide de l'effet d'un échec. **Fonction pure**, éprouvable sans base.
 *
 * La fenêtre glisse sur le **dernier** échec : une série de cinq essais
 * étalée sur deux heures n'est pas une attaque, et ne doit pas enfermer
 * quelqu'un qui tâtonne entre deux mots de passe.
 */
export function calculerVerrou(
  etat: { failedLoginCount: number; lastFailedLoginAt: Date | null },
  now: Date,
): DecisionDeVerrou {
  const fenetreOuverte =
    etat.lastFailedLoginAt !== null &&
    now.getTime() - etat.lastFailedLoginAt.getTime() < LOCKOUT_WINDOW_MS;

  const echecs = fenetreOuverte ? etat.failedLoginCount + 1 : 1;

  return {
    echecs,
    lockedUntil: echecs >= LOCKOUT_THRESHOLD ? new Date(now.getTime() + LOCKOUT_WINDOW_MS) : null,
  };
}

/** État de verrouillage tel que lu sur le compte. */
export interface EtatDeVerrou {
  id: string;
  tenantId: string | null;
  email: string;
  failedLoginCount: number;
  lastFailedLoginAt: Date | null;
  lockedUntil: Date | null;
}

@Injectable()
export class AccountLockoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  /** Le compte est-il verrouillé à cet instant ? */
  estVerrouille(compte: Pick<EtatDeVerrou, 'lockedUntil'>, now: Date = new Date()): boolean {
    return compte.lockedUntil !== null && compte.lockedUntil > now;
  }

  /**
   * Refuse la tentative si le compte est verrouillé (CA-1).
   *
   * Appelée **avant** la vérification du mot de passe : « même avec le bon mot
   * de passe » est la formulation du critère, et c'est aussi la seule qui
   * évite de dépenser un calcul Argon2 par tentative refusée.
   *
   * @throws ApiException 429 si le verrou est actif.
   */
  refuserSiVerrouille(compte: EtatDeVerrou, now: Date = new Date()): void {
    if (!this.estVerrouille(compte, now)) return;

    logger.warn('Tentative sur un compte verrouillé', {
      tenantId: compte.tenantId,
      userId: compte.id,
    });

    throw new ApiException(ERROR_CODES.RATE_LIMITED, 'Too many login attempts');
  }

  /**
   * Enregistre un échec et verrouille au seuil.
   *
   * La fenêtre glisse sur le **dernier** échec : une série de cinq essais
   * étalée sur deux heures n'est pas une attaque, et ne doit pas enfermer
   * quelqu'un qui tâtonne entre deux mots de passe.
   *
   * Le verrou n'est jamais prolongé par les tentatives qu'il refuse : sans
   * cela, un attaquant tenant un compte fermé indéfiniment ferait de cette
   * protection un déni de service contre son titulaire, et `CA-2` — « 15
   * minutes et la connexion redevient possible » — ne tiendrait plus.
   */
  async enregistrerEchec(compte: EtatDeVerrou, now: Date = new Date()): Promise<void> {
    const { echecs, lockedUntil } = calculerVerrou(compte, now);
    const verrouiller = lockedUntil !== null;

    await runWithoutTenant('enregistrement d’un échec de connexion', () =>
      this.prisma.db.user.update({
        where: { id: compte.id },
        data: { failedLoginCount: echecs, lastFailedLoginAt: now, lockedUntil },
      }),
    );

    if (!verrouiller) return;

    auditEvent(AUDIT_EVENTS.ACCOUNT_LOCKED, {
      tenantId: compte.tenantId,
      userId: compte.id,
      target: { type: 'user', id: compte.id },
      outcome: 'success',
      reason: `${echecs} échecs en moins de ${LOCKOUT_WINDOW_MINUTES} minutes`,
    });

    // CA-1 : le titulaire est averti. C'est souvent le seul signal qu'il
    // recevra qu'on essaie d'entrer chez lui — le courriel ne dit pas si une
    // tentative a réussi, et ne porte aucune donnée RH.
    await this.mail.enqueue({
      tenantId: compte.tenantId,
      recipient: compte.email,
      template: 'compte-verrouille',
      vars: {
        prenom: prenomProvisoire(compte.email),
        minutes: LOCKOUT_WINDOW_MINUTES,
        lien: new URL('/mot-de-passe-oublie', getEnv().APP_URL).toString(),
      },
    });

    logger.warn('Compte verrouillé', {
      tenantId: compte.tenantId,
      userId: compte.id,
      destinataireMasque: maskEmail(compte.email),
    });
  }

  /**
   * Remet le compteur à zéro après une authentification réussie.
   *
   * Sans cela, quatre erreurs de frappe réparties sur la semaine finiraient
   * par verrouiller un compte dont le titulaire n'a jamais rien eu à se
   * reprocher.
   */
  async enregistrerSucces(userId: string, now: Date = new Date()): Promise<void> {
    await runWithoutTenant('remise à zéro des échecs de connexion', () =>
      this.prisma.db.user.update({
        where: { id: userId },
        data: {
          failedLoginCount: 0,
          lastFailedLoginAt: null,
          lockedUntil: null,
          lastLoginAt: now,
        },
      }),
    );
  }

  /**
   * Lève un verrou à la main.
   *
   * Prévu pour le déblocage administratif (`HRP-025`) : le verrou s'ouvre seul
   * au bout de quinze minutes, mais un RH qui a la personne au téléphone n'a
   * pas à la faire patienter.
   */
  async deverrouiller(userId: string): Promise<void> {
    await runWithoutTenant('déverrouillage d’un compte', () =>
      this.prisma.db.user.update({
        where: { id: userId },
        data: { failedLoginCount: 0, lastFailedLoginAt: null, lockedUntil: null },
      }),
    );
  }
}
