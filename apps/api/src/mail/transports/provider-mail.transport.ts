import { Injectable } from '@nestjs/common';
import type { MailTransport, RenderedEmail } from '../mail.types';

/** Point d'envoi transactionnel de Brevo (API v3). */
const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
/** Au-delà, la tentative échoue et le travailleur réessaiera : un appel pendu ne doit pas geler la file. */
const DELAI_MS = 15_000;

export interface Expediteur {
  name?: string;
  email: string;
}

/**
 * Lit `MAIL_FROM` — `Nom <adresse>` ou adresse seule.
 *
 * @throws si l'adresse est absente : un expéditeur mal formé serait refusé par
 * le fournisseur à chaque envoi, mieux vaut que le serveur refuse de démarrer.
 */
export function lireExpediteur(valeur: string): Expediteur {
  const avecNom = /^\s*(.*?)\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/.exec(valeur);
  if (avecNom) {
    const nom = avecNom[1]?.replace(/^"|"$/g, '').trim();
    return nom ? { name: nom, email: avecNom[2] as string } : { email: avecNom[2] as string };
  }
  const seule = valeur.trim();
  if (/^[^<>\s]+@[^<>\s]+$/.test(seule)) return { email: seule };
  throw new Error(`MAIL_FROM illisible : attendu « Nom <adresse> » ou une adresse seule.`);
}

/**
 * Transport vers le service transactionnel réel (HRP-029, branché pour HRP-138) : Brevo.
 *
 * Appel HTTP par `fetch`, sans bibliothèque. Toute réponse hors 2xx **lève**
 * — c'est le travailleur de file qui décide de réessayer (`mail.types.ts`) —, et
 * le message d'erreur ne recopie ni l'adresse ni le corps : il finit dans
 * `email_message.last_error`.
 */
@Injectable()
export class ProviderMailTransport implements MailTransport {
  readonly name = 'fournisseur (Brevo)';
  private readonly expediteur: Expediteur;

  constructor(
    private readonly cleApi: string,
    from: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (!cleApi) {
      throw new Error(
        'MAIL_TRANSPORT=fournisseur exige MAIL_API_KEY (clé API Brevo) : sans elle aucun courriel ne part.',
      );
    }
    this.expediteur = lireExpediteur(from);
  }

  async send(message: RenderedEmail): Promise<void> {
    const corps: Record<string, unknown> = {
      sender: this.expediteur,
      to: [{ email: message.recipient }],
      subject: message.subject,
      htmlContent: message.html,
      textContent: message.text,
    };
    if (message.pieceJointe) {
      corps['attachment'] = [
        { name: message.pieceJointe.nom, content: message.pieceJointe.contenu.toString('base64') },
      ];
    }

    let reponse: Response;
    try {
      reponse = await this.fetchImpl(BREVO_URL, {
        method: 'POST',
        headers: {
          'api-key': this.cleApi,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(corps),
        signal: AbortSignal.timeout(DELAI_MS),
      });
    } catch (erreur) {
      throw new Error(`Brevo injoignable : ${(erreur as Error).name}`, { cause: erreur });
    }

    if (!reponse.ok) {
      // Brevo répond `{ code, message }` ; seul le code part au journal de la file.
      const code = await reponse
        .json()
        .then((d: unknown) => (d as { code?: unknown }).code)
        .catch(() => undefined);
      throw new Error(
        `Brevo a refusé l'envoi (HTTP ${reponse.status}${code ? `, ${String(code)}` : ''})`,
      );
    }
  }
}
