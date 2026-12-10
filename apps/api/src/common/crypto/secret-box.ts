import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { getEnv } from '../../config/env';

/**
 * Chiffrement de secrets au repos (HRP-015).
 *
 * Pour les secrets que l'application doit pouvoir **relire** — un secret TOTP
 * sert à recalculer un code, il ne peut donc pas être haché. Le hachage reste
 * la règle partout ailleurs : mots de passe, jetons de session, codes de
 * secours.
 *
 * AES-256-GCM : confidentialité et authenticité. Sans l'étiquette
 * d'authentification, un attaquant ayant accès en écriture à la base pourrait
 * substituer un secret de son choix sans que rien ne le signale.
 *
 * La clé vient de `MFA_ENCRYPTION_KEY`, distincte du secret de session — une
 * rotation de l'un ne doit pas emporter l'autre.
 */

/** Préfixe de version. Changer d'algorithme un jour suppose de savoir lire l'ancien. */
const VERSION = 'v1';

/** 96 bits, taille recommandée pour GCM : plus court affaiblit, plus long est rehaché. */
const IV_BYTES = 12;

const CLE_BYTES = 32;

let cleCache: Buffer | undefined;

function cle(): Buffer {
  if (!cleCache) {
    const brute = Buffer.from(getEnv().MFA_ENCRYPTION_KEY, 'hex');
    // Le schéma de configuration l'impose déjà ; la vérifier ici évite qu'un
    // appel direct, en test, ne chiffre avec une clé tronquée.
    if (brute.length !== CLE_BYTES) {
      throw new Error('MFA_ENCRYPTION_KEY doit faire 32 octets');
    }
    cleCache = brute;
  }
  return cleCache;
}

/** Réinitialise la clé mémorisée — réservé aux tests qui changent l'environnement. */
export function resetSecretBoxCache(): void {
  cleCache = undefined;
}

/**
 * Chiffre une chaîne. Le résultat porte sa version, son vecteur d'initialisation
 * et son étiquette : il est relisible sans connaître le contexte d'écriture.
 */
export function chiffrer(clair: string): string {
  const iv = randomBytes(IV_BYTES);
  const chiffreur = createCipheriv('aes-256-gcm', cle(), iv);
  const charge = Buffer.concat([chiffreur.update(clair, 'utf8'), chiffreur.final()]);
  const etiquette = chiffreur.getAuthTag();

  return [
    VERSION,
    iv.toString('base64url'),
    etiquette.toString('base64url'),
    charge.toString('base64url'),
  ].join('.');
}

/**
 * Déchiffre une chaîne produite par {@link chiffrer}.
 *
 * @throws si le format est inconnu, la version non gérée, ou l'étiquette
 * invalide — c'est-à-dire si la valeur a été modifiée ou chiffrée avec une
 * autre clé. L'appelant traite ce cas comme un secret illisible, jamais comme
 * un secret vide : un secret TOTP illisible doit refuser le code, pas
 * l'accepter.
 */
export function dechiffrer(scelle: string): string {
  const morceaux = scelle.split('.');
  if (morceaux.length !== 4) throw new Error('Secret scellé mal formé');

  const [version, iv, etiquette, charge] = morceaux as [string, string, string, string];
  if (!versionConnue(version)) throw new Error('Version de scellement inconnue');

  const dechiffreur = createDecipheriv('aes-256-gcm', cle(), Buffer.from(iv, 'base64url'));
  dechiffreur.setAuthTag(Buffer.from(etiquette, 'base64url'));

  return Buffer.concat([
    dechiffreur.update(Buffer.from(charge, 'base64url')),
    dechiffreur.final(),
  ]).toString('utf8');
}

/**
 * Comparaison à temps constant de deux chaînes.
 *
 * Utilisée pour les codes à usage unique : une comparaison `===` s'arrête au
 * premier caractère différent, et la durée de cet arrêt se mesure.
 */
export function egalEnTempsConstant(a: string, b: string): boolean {
  const gauche = Buffer.from(a, 'utf8');
  const droite = Buffer.from(b, 'utf8');
  // `timingSafeEqual` exige deux tampons de même longueur ; la différence de
  // longueur n'est pas un secret, elle se lit déjà sur la réponse.
  if (gauche.length !== droite.length) return false;
  return timingSafeEqual(gauche, droite);
}

function versionConnue(version: string): boolean {
  return version === VERSION;
}
