/**
 * En-têtes de sécurité HTTP, déclarés **une fois** (`HRP-101`, `CA-3`,
 * `NFR-SEC-04`).
 *
 * Deux serveurs répondent au navigateur — l'API Nest et le web Next — et les
 * en-têtes d'un seul des deux ne protègent que la moitié du produit. Les
 * écrire à deux endroits aurait garanti qu'ils divergent : c'est exactement ce
 * qui est arrivé partout ailleurs où le produit a refusé une seconde
 * définition (`HRP-059`, `HRP-095`, `RG-REP-01`).
 *
 * **Mais la politique de contenu, elle, n'est pas la même des deux côtés**, et
 * c'est une décision et non un oubli : l'API ne rend que du JSON et n'a aucune
 * raison de charger quoi que ce soit, le web rend des pages. Une politique
 * commune aurait été celle du plus permissif des deux, c'est-à-dire la
 * politique du web appliquée à une API qui n'en a pas besoin.
 *
 * Aucune dépendance : `helmet` n'est pas installable hors ligne, et pour une
 * poignée d'en-têtes constants la bibliothèque aurait surtout masqué **ce qui
 * est réellement envoyé** derrière des valeurs par défaut qui changent de
 * version en version.
 */

/**
 * Les en-têtes que les deux serveurs partagent.
 *
 * `X-Content-Type-Options` empêche le navigateur de deviner un type : un
 * document téléversé par un utilisateur et servi par erreur en `text/html`
 * s'exécuterait dans l'origine du produit (`HRP-044` tire déjà le type des
 * octets, c'est la seconde barrière).
 *
 * `Referrer-Policy` est posée à `strict-origin-when-cross-origin` : une URL de
 * ce produit porte des identifiants de dossier et d'évaluation, et les laisser
 * partir dans le `Referer` d'un site tiers les publierait dans ses journaux.
 *
 * `X-Frame-Options` double `frame-ancestors` plutôt que de s'y fier : la
 * directive CSP est la bonne, l'en-tête est celui que comprennent encore
 * quelques intermédiaires, et le coût de l'avoir en trop est nul.
 */
export const ENTETES_SECURITE_COMMUNS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  // Aucune de ces interfaces n'est utilisée par le produit. Les fermer
  // nommément évite qu'une dépendance ajoutée demain les ouvre en silence.
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
});

/**
 * Durée de `Strict-Transport-Security`, en secondes : deux ans.
 *
 * `preload` est **délibérément absent** : inscrire un domaine sur la liste
 * préchargée des navigateurs est difficilement réversible, et ce n'est pas une
 * décision qu'un en-tête doit prendre à la place de celui qui exploite le
 * service (`HRP-138`).
 */
export const HSTS_MAX_AGE_SECONDES = 63_072_000;

export const HSTS_VALEUR = `max-age=${String(HSTS_MAX_AGE_SECONDES)}; includeSubDomains`;

/**
 * Politique de contenu de l'**API**.
 *
 * Une API qui ne rend que du JSON ne charge rien : tout est fermé, et les
 * trois directives qui ne découlent pas de `default-src` sont posées
 * nommément — `frame-ancestors` (qu'aucun `default-src` ne couvre),
 * `base-uri` et `form-action`, qui ne retombent pas non plus sur lui.
 *
 * Elle s'applique aux réponses d'erreur HTML qu'un intermédiaire pourrait
 * produire, et au cas où un endpoint rendrait un jour autre chose que du JSON.
 */
export const CSP_API = [
  "default-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export interface OptionsCspWeb {
  /** L'origine de l'API, seule destination autorisée à `connect-src`. */
  readonly origineApi: string;
  /**
   * En développement, Next recourt à `eval` pour le rechargement à chaud et
   * ouvre une connexion de suivi. Les autoriser **en production** reviendrait
   * à désarmer la directive qui compte le plus contre l'injection de script.
   */
  readonly developpement: boolean;
  /**
   * Nonce de la requête, tiré par `apps/web/src/proxy.ts`. Next App Router
   * rend ses données de page en **scripts en ligne** (`self.__next_f.push`) :
   * sans nonce, `script-src 'self'` les bloque, la page ne s'hydrate jamais et
   * un formulaire part en envoi natif. Absent, la politique reste `'self'`.
   */
  readonly nonce?: string;
}

/**
 * Politique de contenu du **web**.
 *
 * `style-src` admet `'unsafe-inline'` : Next et les composants injectent des
 * styles en ligne (attributs `style` compris, qu'un nonce ne couvre pas), et
 * c'est un vecteur qui, sans `script-src 'unsafe-inline'`, ne permet pas
 * d'exécuter de code. L'écart est
 * assumé et nommé ici plutôt que découvert dans un rapport d'audit.
 *
 * `script-src`, lui, **ne l'admet pas** : c'est la directive qui arrête une
 * injection stockée (`CA-5`), et c'est celle qu'on ne relâche pas.
 */
export function cspWeb({ origineApi, developpement, nonce }: OptionsCspWeb): string {
  // En développement le nonce n'est pas posé : sa présence ferait ignorer
  // `'unsafe-inline'` au navigateur. En production, `'strict-dynamic'` étend la
  // confiance aux seuls scripts chargés par un script déjà porteur du nonce —
  // un script injecté dans la page n'a pas le nonce, il ne s'exécute pas.
  const script = developpement
    ? "'self' 'unsafe-eval' 'unsafe-inline'"
    : nonce
      ? `'self' 'nonce-${nonce}' 'strict-dynamic'`
      : "'self'";
  const connect = developpement ? `'self' ${origineApi} ws: wss:` : `'self' ${origineApi}`;

  return [
    "default-src 'self'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'",
    // `data:` couvre les images encodées des composants ; `blob:` les aperçus
    // de fichiers que le navigateur construit lui-même (`HRP-044`).
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect}`,
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

/** Le jeu complet pour l'API, HSTS compris. */
export function entetesApi(): Record<string, string> {
  return {
    ...ENTETES_SECURITE_COMMUNS,
    'Content-Security-Policy': CSP_API,
    'Strict-Transport-Security': HSTS_VALEUR,
  };
}

/** Le jeu complet pour le web. */
export function entetesWeb(options: OptionsCspWeb): Record<string, string> {
  return {
    ...entetesWebHorsCsp(),
    'Content-Security-Policy': cspWeb(options),
  };
}

/**
 * Le jeu du web **sans** la politique de contenu, posé par `next.config.ts` :
 * la politique porte un nonce tiré à chaque requête, c'est donc `proxy.ts`
 * qui la pose. Deux en-têtes CSP s'appliqueraient **ensemble** — la version
 * statique, sans nonce, bloquerait ce que l'autre autorise.
 */
export function entetesWebHorsCsp(): Record<string, string> {
  return {
    ...ENTETES_SECURITE_COMMUNS,
    'Strict-Transport-Security': HSTS_VALEUR,
  };
}

/**
 * Les quatre en-têtes que `CA-3` exige nommément.
 *
 * Déclarés à part pour que le test les parcoure plutôt que de les recopier :
 * un test qui recopie la liste passe le jour où l'un d'eux disparaît de la
 * configuration (`HRP-074`, `HRP-085`, même précaution).
 */
export const ENTETES_EXIGES = [
  'Content-Security-Policy',
  'Strict-Transport-Security',
  'X-Content-Type-Options',
  'Referrer-Policy',
] as const;
