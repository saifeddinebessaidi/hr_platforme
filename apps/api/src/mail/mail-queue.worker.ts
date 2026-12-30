import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { dechiffrer } from '../common/crypto/secret-box';
import { createLogger } from '../common/logger/logger';
import { maskEmail } from '../common/logger/redact';
import { ReveilDeFile } from '../common/taches/reveil-de-file';
import { tachesDeFondActives } from '../common/taches/taches-de-fond';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService } from '../prisma/prisma.service';
import { MAIL_TRANSPORT, type MailTransport, type PieceJointeCourriel } from './mail.types';
import { prochaineTentative } from './retry-policy';

const logger = createLogger('mail');

/** Messages traités par passage. Borne la durée d'un cycle. */
export const TAILLE_DE_LOT = 20;

/**
 * Travailleur de la file de courriels (HRP-029, CA-1).
 *
 * Il tourne **dans le processus de l'API**. C'est un choix assumé pour la
 * durée de la construction : un second processus à lancer serait une étape
 * orale de plus, et le volume attendu — quelques messages par minute — ne la
 * justifie pas. La bascule (`HRP-138`) décidera d'un travailleur séparé.
 */
@Injectable()
export class MailQueueWorker implements OnModuleInit, OnModuleDestroy {
  /**
   * Réveillée par la mise en file, jamais par une interrogation en boucle.
   * Une passe par base, la partagée puis chaque dédiée (`HRP-136`).
   */
  private readonly reveil = new ReveilDeFile(() =>
    this.prisma.bases.pourChaque('MailQueueWorker', () => this.tick()),
  );

  constructor(
    private readonly prisma: PrismaService,
    @Inject(MAIL_TRANSPORT) private readonly transport: MailTransport,
  ) {}

  onModuleInit(): void {
    // Les tests pilotent `processPending` directement : une minuterie y
    // rendrait les résultats dépendants du temps réel.
    if (process.env['NODE_ENV'] === 'test') return;

    this.reveil.demarrer({ rattrapage: tachesDeFondActives() });
    logger.info('Travailleur de la file de courriels démarré', {
      transport: this.transport.name,
    });
  }

  onModuleDestroy(): void {
    this.reveil.arreter();
  }

  /** Un message vient d'entrer en file : une passe part dans `delaiMs`. */
  signaler(delaiMs = 0): void {
    this.reveil.signaler(delaiMs);
  }

  private async tick(): Promise<void> {
    try {
      const { envoyes, echoues } = await this.processPending();
      // Lot plein : il en reste peut-être, la suite n'attend pas une heure.
      if (envoyes + echoues >= TAILLE_DE_LOT) this.reveil.signaler();
    } catch (erreur) {
      // Une anomalie du cycle ne doit pas arrêter la file : le prochain
      // passage réessaiera.
      logger.error('Échec d’un passage de la file de courriels', {
        error: (erreur as Error).message,
      });
    }
  }

  /**
   * Traite un lot de messages dus.
   *
   * @returns le nombre d'envois réussis et d'échecs sur ce passage.
   */
  async processPending(
    now: Date = new Date(),
    taille: number = TAILLE_DE_LOT,
  ): Promise<{ envoyes: number; echoues: number }> {
    // Exemption déclarée : la file est transverse par nature, elle couvre
    // toutes les entreprises et les comptes opérateur (HRP-011, CA-4).
    const messages = await runWithoutTenant('traitement de la file de courriels', () =>
      this.prisma.db.emailMessage.findMany({
        where: { status: 'PENDING', nextAttemptAt: { lte: now } },
        orderBy: { nextAttemptAt: 'asc' },
        take: taille,
        select: {
          id: true,
          recipient: true,
          subject: true,
          bodyText: true,
          bodyHtml: true,
          attempts: true,
          template: true,
          attachmentName: true,
          attachmentType: true,
          attachmentSealed: true,
        },
      }),
    );

    let envoyes = 0;
    let echoues = 0;

    for (const message of messages) {
      try {
        await this.transport.send({
          recipient: message.recipient,
          subject: message.subject,
          text: message.bodyText,
          html: message.bodyHtml,
          ...pieceJointeDe(message),
        });

        await this.marquerEnvoye(message.id, now);
        envoyes += 1;
      } catch (erreur) {
        await this.marquerEchec(
          { id: message.id, attempts: message.attempts, recipient: message.recipient },
          erreur,
          now,
        );
        echoues += 1;
      }
    }

    return { envoyes, echoues };
  }

  private async marquerEnvoye(id: string, now: Date): Promise<void> {
    await runWithoutTenant('clôture d’un envoi', () =>
      this.prisma.db.emailMessage.update({
        where: { id },
        // La pièce jointe scellée s'efface avec l'envoi (`HRP-129`) : la
        // file n'est pas un lieu de conservation.
        data: {
          status: 'SENT',
          sentAt: now,
          attempts: { increment: 1 },
          lastError: null,
          attachmentSealed: null,
        },
      }),
    );
  }

  private async marquerEchec(
    message: { id: string; attempts: number; recipient: string },
    erreur: unknown,
    now: Date,
  ): Promise<void> {
    const tentatives = message.attempts + 1;
    const suivante = prochaineTentative(tentatives, now);
    const motif = erreur instanceof Error ? erreur.message : String(erreur);

    await runWithoutTenant('report ou abandon d’un envoi', () =>
      this.prisma.db.emailMessage.update({
        where: { id: message.id },
        data: {
          attempts: tentatives,
          lastError: motif,
          ...(suivante
            ? { status: 'PENDING', nextAttemptAt: suivante }
            : { status: 'FAILED', attachmentSealed: null }),
        },
      }),
    );

    const champs = {
      messageId: message.id,
      tentatives,
      recipientMasque: maskEmail(message.recipient),
      error: motif,
    };

    if (suivante) {
      this.reveil.signaler(suivante.getTime() - now.getTime());
      logger.warn('Envoi de courriel reporté', { ...champs, prochaineTentative: suivante });
    } else {
      // Abandon : c'est la seule issue qui demande une intervention humaine,
      // elle est donc journalisée en `error` et non en `warn` (CA-1).
      logger.error('Envoi de courriel abandonné après épuisement des tentatives', champs);
    }
  }
}

/**
 * La pièce jointe d'un message, descellée au dernier moment (`HRP-129`).
 *
 * Un contenu qui ne se descelle pas fait **échouer l'envoi** plutôt que de
 * partir sans sa pièce : le destinataire croirait l'avoir reçue entière, et
 * la trace d'export dirait qu'elle est partie.
 */
function pieceJointeDe(message: {
  attachmentName: string | null;
  attachmentType: string | null;
  attachmentSealed: string | null;
}): { pieceJointe?: PieceJointeCourriel } {
  if (!message.attachmentName || !message.attachmentType) return {};
  if (!message.attachmentSealed) {
    throw new Error('Pièce jointe effacée avant l’envoi.');
  }
  return {
    pieceJointe: {
      nom: message.attachmentName,
      type: message.attachmentType,
      contenu: Buffer.from(dechiffrer(message.attachmentSealed), 'base64'),
    },
  };
}
