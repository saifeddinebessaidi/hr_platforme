/**
 * Contrat du service de courriels (HRP-029).
 *
 * Le transport est une **interface**, pas un fournisseur : changer de service
 * transactionnel ne doit toucher qu'un fichier. C'est aussi ce qui permet au
 * développement de n'envoyer nulle part (CA-2).
 */

/** Message prêt à partir : plus aucun gabarit, plus aucune variable. */
export interface RenderedEmail {
  /** Une seule adresse. Un envoi groupé produit N messages, jamais un à N adresses (CA-4). */
  recipient: string;
  subject: string;
  text: string;
  html: string;
  /**
   * `HRP-129`, `CA-5` — une pièce jointe, **rarement** : le gabarit unique
   * (`HRP-066`) ne porte jamais de donnée RH, et la seule exception est un
   * rapport planifié que l'entreprise a explicitement autorisé à joindre,
   * tracé comme un export.
   */
  pieceJointe?: PieceJointeCourriel;
}

export interface PieceJointeCourriel {
  nom: string;
  type: string;
  contenu: Buffer;
}

export interface MailTransport {
  /** Nom du transport, journalisé au démarrage. */
  readonly name: string;

  /**
   * Remet le message au transport.
   *
   * @throws en cas d'échec — c'est le travailleur qui décide de réessayer, pas
   * le transport, qui n'a aucune idée de la politique en vigueur.
   */
  send(message: RenderedEmail): Promise<void>;
}

/** Jeton d'injection du transport (le choix est fait par la configuration). */
export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');
