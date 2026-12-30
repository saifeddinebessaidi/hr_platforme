import { Injectable, Optional } from '@nestjs/common';
import { chiffrer } from '../common/crypto/secret-box';
import { createLogger } from '../common/logger/logger';
import { maskEmail } from '../common/logger/redact';
import { runWithoutTenant } from '../common/tenant/tenant-context';
import { PrismaService, type ScopedPrismaClient } from '../prisma/prisma.service';
import { MailQueueWorker } from './mail-queue.worker';
import type { PieceJointeCourriel } from './mail.types';
import { renderTemplate, type TemplateKey, type TemplateVars } from './templates';

const logger = createLogger('mail');

/**
 * Passes demandées quand le message naît dans la transaction d'un appelant :
 * il n'est visible qu'après la validation, dont ce service ne sait rien. La
 * dernière dépasse la plus longue transaction du produit (import, 120 s).
 */
const REVEILS_EN_TRANSACTION_MS = [2_000, 30_000, 150_000] as const;

/**
 * Mise en file des courriels transactionnels (HRP-029).
 *
 * Rien n'est envoyé ici : l'appelant met en file, le travailleur envoie. Une
 * requête HTTP ne doit pas attendre un fournisseur tiers — et une invitation
 * ne doit pas être perdue parce que ce fournisseur était indisponible pendant
 * les deux secondes de la requête.
 */

export interface EnqueueInput<K extends TemplateKey> {
  /** Entreprise concernée. `null` pour un compte opérateur plateforme (`HRP-022`). */
  tenantId: string | null;
  recipient: string;
  template: K;
  vars: TemplateVars<K>;
}

/**
 * Client d'écriture : le client global, ou la transaction d'un appelant.
 *
 * Paramétrable parce que certains envois doivent vivre et mourir avec
 * l'opération qui les déclenche — la création d'une entreprise (`HRP-020`) ne
 * doit laisser ni entreprise sans courriel d'invitation, ni courriel annonçant
 * une entreprise qui n'existe pas.
 */
export type ClientMail = Pick<ScopedPrismaClient, 'emailMessage'>;

/** Un destinataire et ses variables, pour un envoi groupé. */
export interface BulkRecipient<K extends TemplateKey> {
  recipient: string;
  vars: TemplateVars<K>;
  /** `HRP-129`, `CA-5` — scellée avant d'entrer en file, jamais en clair. */
  pieceJointe?: PieceJointeCourriel;
}

@Injectable()
export class MailService {
  constructor(
    private readonly prisma: PrismaService,
    /** Absente quand le service est construit à la main, dans les tests. */
    @Optional() private readonly file?: MailQueueWorker,
  ) {}

  /** Met un message en file. Il part au prochain passage du travailleur. */
  async enqueue<K extends TemplateKey>(
    input: EnqueueInput<K>,
    client?: ClientMail,
  ): Promise<{ id: string }> {
    const [message] = await this.enqueueBulk(
      input.template,
      input.tenantId,
      [{ recipient: input.recipient, vars: input.vars }],
      client,
    );

    // `enqueueBulk` rend toujours une ligne par destinataire ; l'absence
    // signalerait une anomalie du moteur, pas un cas métier.
    if (!message) throw new Error('La mise en file n’a produit aucun message.');
    return message;
  }

  /**
   * Met en file un message **par destinataire** (CA-4).
   *
   * Jamais un message à N adresses : une liste de diffusion en clair révèle à
   * chaque destinataire l'adresse de tous les autres — dans une plateforme RH,
   * cela revient à publier l'annuaire interne à la moindre notification
   * groupée.
   */
  async enqueueBulk<K extends TemplateKey>(
    template: K,
    tenantId: string | null,
    destinataires: readonly BulkRecipient<K>[],
    client?: ClientMail,
  ): Promise<{ id: string }[]> {
    if (destinataires.length === 0) return [];

    const lignes = destinataires.map((destinataire) => {
      const corps = renderTemplate(template, destinataire.vars);
      return {
        tenantId,
        recipient: normaliseAdresse(destinataire.recipient),
        template,
        subject: corps.subject,
        bodyText: corps.text,
        bodyHtml: corps.html,
        ...(destinataire.pieceJointe
          ? {
              attachmentName: destinataire.pieceJointe.nom,
              attachmentType: destinataire.pieceJointe.type,
              attachmentSealed: chiffrer(destinataire.pieceJointe.contenu.toString('base64')),
            }
          : {}),
        // Première tentative dès le prochain passage du travailleur.
        nextAttemptAt: new Date(),
      };
    });

    // Exemption déclarée : la file couvre plusieurs entreprises et les comptes
    // opérateur, dont le tenant est nul. Le `tenantId` est donc posé
    // explicitement par l'appelant, pas déduit du contexte (HRP-011, CA-4).
    const messages = await runWithoutTenant('mise en file de courriels', async () => {
      const crees: { id: string }[] = [];
      for (const ligne of lignes) {
        crees.push(
          await (client ?? this.prisma.db).emailMessage.create({
            data: ligne,
            select: { id: true },
          }),
        );
      }
      return crees;
    });

    for (const delai of client ? REVEILS_EN_TRANSACTION_MS : [0]) this.file?.signaler(delai);

    logger.info('Courriels mis en file', {
      template,
      tenantId,
      nombre: messages.length,
      // Les adresses sont masquées, y compris en nombre restreint (CA-5).
      destinatairesMasques: lignes.map((ligne) => maskEmail(ligne.recipient)),
    });

    return messages;
  }
}

/** Même normalisation qu'à la connexion : une casse différente n'est pas une autre boîte. */
export function normaliseAdresse(email: string): string {
  return email.trim().toLowerCase();
}
