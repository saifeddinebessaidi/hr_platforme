import { SetMetadata, type CustomDecorator } from '@nestjs/common';

/**
 * Limitation de débit déclarée par l'endpoint (`HRP-101`, `CA-6`).
 *
 * `NFR-SEC-04` demande que les endpoints sensibles résistent à la sollicitation
 * en rafale. La connexion et la réinitialisation sont servies depuis `HRP-013`
 * et `HRP-014` ; restent les **exports**, qui sont d'une autre nature : ils ne
 * devinent aucun secret, ils **sortent des lignes nominatives de la
 * plateforme** (`HRP-042`). Un compte légitimement habilité qui les appelle en
 * boucle exfiltre l'entreprise entière, et chaque appel coûte une requête
 * paginée et un fichier.
 *
 * **Le quota porte sur l'acteur, pas sur l'adresse IP.** Un export exige une
 * session : l'adresse ne désigne alors qu'un réseau d'entreprise, où cinquante
 * personnes partagent une sortie — les compter ensemble ferait du quota une
 * panne pour les quarante-neuf autres. L'adresse ne sert de clé que faute de
 * session, cas qui ne devrait pas se présenter sur ces routes.
 *
 * **Un nom, pas un chemin.** La clé porte le nom déclaré ici et non l'URL :
 * `/rapports/indicateurs/:code/export` donnerait sinon autant de quotas qu'il
 * y a d'indicateurs, c'est-à-dire aucun quota.
 */

export const LIMITE_DEBIT_METADATA = 'hrp:limite-debit';

export interface LimiteDebit {
  /** Nom du seau, partagé par toutes les routes qui doivent se compter ensemble. */
  readonly nom: string;
  /** Appels tolérés sur la fenêtre, par acteur. */
  readonly quota: number;
  /** Durée de la fenêtre, en millisecondes. */
  readonly fenetreMs: number;
}

/** Fenêtre par défaut des exports : une heure. */
export const FENETRE_EXPORT_MS = 60 * 60 * 1000;

/**
 * Exports tolérés par heure et par acteur.
 *
 * Trente : un usage légitime en demande quelques-uns par jour — on exporte un
 * annuaire, on recompose un chiffre contesté —, et trente par heure laisse
 * largement la place à une session de travail inhabituelle tout en arrêtant
 * une boucle. Le seuil est une **constante** et non un réglage d'entreprise
 * (`HRP-046`, `HRP-065`, `HRP-093`) : aucun critère n'en demandait le réglage,
 * et une table sans écran est une promesse vide.
 */
export const QUOTA_EXPORT_PAR_HEURE = 30;

/** Le seau commun à tous les exports du produit. */
export const SEAU_EXPORT = 'export';

/**
 * Déclare la limitation de débit d'un endpoint.
 *
 * Le test de couverture (`limite-debit-coverage.spec.ts`) vérifie que toute
 * route d'export en porte un : un endpoint ajouté dans six mois, à la va-vite,
 * ne doit pas échapper au quota par simple oubli — même argument que le refus
 * par défaut de `HRP-017`.
 */
export function LimiteDeDebit(limite: LimiteDebit): CustomDecorator<string> {
  if (limite.quota < 1 || limite.fenetreMs < 1) {
    throw new Error(`Limite de débit invalide pour « ${limite.nom} ».`);
  }
  return SetMetadata(LIMITE_DEBIT_METADATA, limite);
}

/** Raccourci : la limitation commune à tous les exports. */
export function LimiteExport(): CustomDecorator<string> {
  return LimiteDeDebit({
    nom: SEAU_EXPORT,
    quota: QUOTA_EXPORT_PAR_HEURE,
    fenetreMs: FENETRE_EXPORT_MS,
  });
}

/**
 * Fenêtre des endpoints publics d'authentification : quinze minutes.
 *
 * Alignée sur `RATE_LIMIT_WINDOW_MS` (`HRP-013`) à dessein : deux fenêtres
 * différentes sur le même formulaire — demander un lien, puis s'en servir —
 * auraient donné deux comportements à expliquer pour une seule page.
 */
export const FENETRE_JETON_MS = 15 * 60 * 1000;

/**
 * Appels tolérés par fenêtre et par adresse sur les endpoints publics
 * d'authentification.
 *
 * Vingt, comme `RATE_LIMIT_PER_IP` : un parcours légitime en consomme deux —
 * on demande un lien, on s'en sert —, et vingt laissent la place à plusieurs
 * personnes derrière une même sortie d'entreprise tout en arrêtant une boucle
 * de devinette.
 */
export const QUOTA_JETON_PAR_FENETRE = 20;

/** Le seau commun aux endpoints publics d'authentification. */
export const SEAU_JETON_PUBLIC = 'auth-public';

/**
 * Raccourci : la limitation des endpoints publics d'authentification
 * (`HRP-101`, `CA-6`).
 *
 * **Ce que ces routes exposent n'est pas un mot de passe, c'est un jeton.**
 * `POST /auth/password/reset` et `POST /auth/invitation/accepter` acceptent un
 * jeton de lien et ne passent par **aucun** compteur : ni celui de la
 * connexion (`HRP-013`), qui porte sur un couple entreprise / adresse
 * inexistant ici, ni celui de `requestReset` (`HRP-014`), qui compte les
 * **demandes** et non les usages. Rien n'y bornait donc le nombre d'essais.
 * Un jeton long et tiré au hasard rend la devinette très improbable ; « très
 * improbable » n'est pas « borné », et c'est la borne que `CA-6` demande.
 *
 * `POST /auth/password/forgot` est dans le même seau pour une autre raison :
 * son quota existant est posé **par couple (entreprise, adresse)**, ce qui
 * protège un compte à la fois et laisse parcourir mille adresses sans jamais
 * franchir aucun seuil.
 *
 * **Un seul seau pour les trois**, et c'est le point (`HRP-093`, même
 * arbitrage) : trois seaux séparés se videraient en changeant d'endpoint,
 * alors que c'est la même main qui essaie.
 *
 * **La clé est l'adresse**, faute de session — voir la limite nommée en A05 de
 * `docs/securite/revue-owasp-r1.md` : sans `trust proxy` correctement
 * configuré, toutes les adresses se confondent derrière un reverse proxy.
 * C'est un réglage de déploiement (`HRP-138`), pas un défaut de ce seau.
 */
export function LimiteJetonPublic(): CustomDecorator<string> {
  return LimiteDeDebit({
    nom: SEAU_JETON_PUBLIC,
    quota: QUOTA_JETON_PAR_FENETRE,
    fenetreMs: FENETRE_JETON_MS,
  });
}
