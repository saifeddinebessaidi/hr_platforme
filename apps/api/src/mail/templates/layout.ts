/**
 * Gabarit commun à tous les courriels (HRP-029).
 *
 * Volontairement sobre : du HTML en tableau unique, des styles en ligne, aucun
 * script et aucune image distante. Les clients de messagerie d'entreprise
 * retirent les feuilles de style externes et bloquent les images, et un
 * courriel qui ne s'affiche pas est un courriel qui n'est pas lu.
 */

export const EXPEDITEUR_PAR_DEFAUT = 'Plateforme RH';

/**
 * Échappe une valeur avant insertion dans le HTML.
 *
 * Les variables viennent de la base — un nom d'employé, un nom d'entreprise —
 * et sont donc des entrées non maîtrisées. Sans cet échappement, un nom
 * contenant `<` casserait la mise en page au mieux, injecterait du balisage
 * dans le client de messagerie au pire.
 */
export function echapper(valeur: string): string {
  return valeur
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface CorpsHtml {
  titre: string;
  /** Paragraphes, déjà échappés par l'appelant. */
  paragraphes: readonly string[];
  action?: { libelle: string; lien: string } | undefined;
}

/** Assemble le HTML d'un message. */
export function htmlLayout({ titre, paragraphes, action }: CorpsHtml): string {
  const corps = paragraphes
    .map((p) => `      <p style="margin:0 0 16px;line-height:1.5;">${p}</p>`)
    .join('\n');

  const bouton = action
    ? `      <p style="margin:24px 0;">
        <a href="${echapper(action.lien)}" style="background:#1f3a5f;color:#ffffff;display:inline-block;padding:12px 20px;border-radius:6px;text-decoration:none;">${echapper(action.libelle)}</a>
      </p>
      <p style="margin:0 0 16px;line-height:1.5;font-size:13px;color:#555555;">Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur :<br /><span style="word-break:break-all;">${echapper(action.lien)}</span></p>`
    : '';

  return `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${echapper(titre)}</title>
  </head>
  <body style="margin:0;padding:24px;background:#f4f5f7;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#1a1a1a;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px;">
      <h1 style="margin:0 0 20px;font-size:20px;">${echapper(titre)}</h1>
${corps}
${bouton}
      <hr style="border:none;border-top:1px solid #e5e5e5;margin:28px 0 16px;" />
      <p style="margin:0;font-size:12px;color:#777777;line-height:1.5;">
        ${echapper(EXPEDITEUR_PAR_DEFAUT)} — message automatique, merci de ne pas y répondre.<br />
        Ce courriel ne contient aucune information confidentielle : connectez-vous à la plateforme pour la consulter.
      </p>
    </div>
  </body>
</html>`;
}

export interface CorpsTexte {
  titre: string;
  paragraphes: readonly string[];
  action?: { libelle: string; lien: string } | undefined;
}

/**
 * Version texte du message.
 *
 * Elle n'est pas facultative : un client en texte seul, un lecteur d'écran ou
 * un filtre anti-pourriel qui ne voit qu'un corps HTML traite le message moins
 * bien — quand il ne le rejette pas.
 */
export function texteLayout({ titre, paragraphes, action }: CorpsTexte): string {
  return [
    titre,
    '',
    ...paragraphes.flatMap((p) => [p, '']),
    ...(action ? [`${action.libelle} : ${action.lien}`, ''] : []),
    '--',
    `${EXPEDITEUR_PAR_DEFAUT} — message automatique, merci de ne pas y répondre.`,
    'Ce courriel ne contient aucune information confidentielle : connectez-vous à la plateforme pour la consulter.',
  ].join('\n');
}
