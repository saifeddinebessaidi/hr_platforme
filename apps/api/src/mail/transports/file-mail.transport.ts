import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { createLogger } from '../../common/logger/logger';
import { maskEmail } from '../../common/logger/redact';
import { REPO_ROOT } from '../../config/repo-root';
import type { MailTransport, RenderedEmail } from '../mail.types';

const logger = createLogger('mail');

/**
 * Transport de développement : écrit le message sur le disque (HRP-029, CA-2).
 *
 * **Rien ne quitte la machine.** C'est la seule garantie acceptable en
 * développement : une adresse de test qui ressemble à une vraie adresse finit
 * par en être une, et un gabarit en cours d'écriture ne doit jamais atterrir
 * dans la boîte d'un salarié.
 *
 * Deux fichiers par message — `.html` pour l'ouvrir au navigateur, `.txt` pour
 * vérifier d'un coup d'œil la version texte, qu'on oublie sinon de relire.
 */
@Injectable()
export class FileMailTransport implements MailTransport {
  readonly name = 'fichier';

  /** @param directory dossier de sortie, relatif à la racine du dépôt. */
  constructor(private readonly directory: string) {}

  private get dossier(): string {
    return isAbsolute(this.directory) ? this.directory : join(REPO_ROOT, this.directory);
  }

  async send(message: RenderedEmail): Promise<void> {
    await mkdir(this.dossier, { recursive: true });

    const base = join(this.dossier, nomDeFichier(message));
    const entete = [
      `À : ${message.recipient}`,
      `Objet : ${message.subject}`,
      `Date : ${new Date().toISOString()}`,
      '',
      '',
    ].join('\n');

    const piece = message.pieceJointe;
    await Promise.all([
      writeFile(
        `${base}.txt`,
        entete + message.text + (piece ? `\n\nPièce jointe : ${piece.nom} (${piece.type})\n` : ''),
        'utf8',
      ),
      writeFile(`${base}.html`, message.html, 'utf8'),
      // `HRP-129` — la pièce jointe à côté du message, sous son nom.
      ...(piece ? [writeFile(`${base}_${nomDePiece(piece.nom)}`, piece.contenu)] : []),
    ]);

    // L'adresse complète est dans le fichier, qui est local et ignoré par Git ;
    // elle n'entre pas dans les journaux, qui eux sont conservés (CA-5).
    logger.info('Courriel écrit sur le disque', {
      transport: this.name,
      recipientMasque: maskEmail(message.recipient),
      fichier: `${base}.html`,
    });
  }
}

/**
 * Nom de fichier horodaté et lisible, sans l'adresse du destinataire.
 *
 * Un dossier listé par un outil tiers, une capture d'écran ou un partage de
 * poste ne doit pas révéler qui a reçu quoi.
 */
function nomDeFichier(message: RenderedEmail): string {
  const horodatage = new Date().toISOString().replace(/[:.]/g, '-');
  const sujet = message.subject
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  const aleatoire = Math.random().toString(36).slice(2, 8);
  return `${horodatage}_${sujet || 'message'}_${aleatoire}`;
}

/** Le nom d'une pièce jointe, réduit à ce qu'un système de fichiers accepte. */
function nomDePiece(nom: string): string {
  return nom.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 96) || 'piece-jointe';
}
