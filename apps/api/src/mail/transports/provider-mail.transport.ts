import { Injectable } from '@nestjs/common';
import type { MailTransport, RenderedEmail } from '../mail.types';

/**
 * Transport vers le service transactionnel réel (HRP-029).
 *
 * **Non branché.** Aucun fournisseur n'est choisi tant que la plateforme
 * tourne en local (`CLAUDE.md` : aucune dépendance d'hébergeur avant la
 * bascule `HRP-138`), et SPF, DKIM et DMARC se configurent sur un domaine qui
 * n'existe pas encore.
 *
 * Il **échoue bruyamment** plutôt que de rendre `void`. Un transport qui
 * accepterait les messages sans rien envoyer donnerait une plateforme où les
 * invitations et les réinitialisations disparaissent en silence — la panne la
 * plus coûteuse à diagnostiquer qui soit. Ici, la file passe en `FAILED` après
 * trois tentatives et le journal nomme la cause.
 */
@Injectable()
export class ProviderMailTransport implements MailTransport {
  readonly name = 'fournisseur';

  send(_message: RenderedEmail): Promise<void> {
    return Promise.reject(
      new Error(
        'Transport « fournisseur » non branché : aucun service transactionnel ' +
          "n'est configuré. Utiliser MAIL_TRANSPORT=fichier, ou brancher le " +
          'fournisseur à la mise en service (HRP-138).',
      ),
    );
  }
}
