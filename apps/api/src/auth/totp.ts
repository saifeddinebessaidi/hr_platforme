import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { TOTP_DIGITS, TOTP_DRIFT_STEPS, TOTP_PERIOD_SECONDS, TOTP_SECRET_BYTES } from '@hrp/shared';

/**
 * Mots de passe à usage unique fondés sur le temps — RFC 6238 (HRP-015, CA-3).
 *
 * Écrit ici plutôt qu'importé : l'algorithme tient en quarante lignes, il est
 * figé depuis 2011, et une dépendance de plus sur le chemin d'authentification
 * est une surface d'attaque de plus pour un gain nul.
 *
 * HMAC-SHA-1 n'est pas un oubli : c'est l'algorithme que la RFC impose par
 * défaut et le seul que toutes les applications d'authentification lisent. Sa
 * faiblesse connue porte sur la résistance aux collisions, propriété dont HMAC
 * ne dépend pas.
 */

/** Alphabet base32, RFC 4648. C'est celui qu'attendent les applications TOTP. */
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Génère un secret TOTP, encodé en base32 sans remplissage. */
export function genererSecret(): string {
  return encoderBase32(randomBytes(TOTP_SECRET_BYTES));
}

/** Intervalle courant, c'est-à-dire le numéro de pas de 30 secondes. */
export function pasCourant(now: Date = new Date()): number {
  return Math.floor(now.getTime() / 1000 / TOTP_PERIOD_SECONDS);
}

/**
 * Code attendu pour un pas donné.
 *
 * Troncature dynamique de la RFC 4226 : les quatre octets lus à l'offset
 * indiqué par le dernier quartet, ramenés modulo 10^6.
 */
export function codeTotp(secretBase32: string, pas: number): string {
  const compteur = Buffer.alloc(8);
  // Un numéro de pas tient sur 33 bits jusqu'en l'an 6000 ; l'écriture en deux
  // moitiés évite `writeBigUInt64BE` et sa conversion de type à chaque appel.
  compteur.writeUInt32BE(Math.floor(pas / 2 ** 32), 0);
  compteur.writeUInt32BE(pas >>> 0, 4);

  const empreinte = createHmac('sha1', decoderBase32(secretBase32)).update(compteur).digest();

  const offset = (empreinte[empreinte.length - 1] as number) & 0x0f;
  const tronque =
    (((empreinte[offset] as number) & 0x7f) << 24) |
    ((empreinte[offset + 1] as number) << 16) |
    ((empreinte[offset + 2] as number) << 8) |
    (empreinte[offset + 3] as number);

  return (tronque % 10 ** TOTP_DIGITS).toString().padStart(TOTP_DIGITS, '0');
}

/**
 * Vérifie un code sur la fenêtre de tolérance.
 *
 * @returns le pas qui a validé le code, ou `null`. Le pas est rendu — et non
 * un simple booléen — parce que l'appelant doit le mémoriser : sans cela, un
 * code intercepté reste rejouable pendant toute sa minute de validité.
 */
export function verifierTotp(
  secretBase32: string,
  code: string,
  now: Date = new Date(),
): number | null {
  const saisi = code.trim();
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(saisi)) return null;

  const pas = pasCourant(now);
  let valide: number | null = null;

  // La boucle ne s'interrompt pas au premier succès : s'arrêter tôt rendrait
  // la durée de la vérification dépendante du pas qui a validé, et donc de la
  // dérive d'horloge du porteur.
  for (let decalage = -TOTP_DRIFT_STEPS; decalage <= TOTP_DRIFT_STEPS; decalage += 1) {
    const candidat = codeTotp(secretBase32, pas + decalage);
    if (egal(candidat, saisi)) valide = pas + decalage;
  }

  return valide;
}

/**
 * URI `otpauth://`, lue par les applications d'authentification.
 *
 * L'étiquette porte l'émetteur et le compte : sans lui, l'utilisateur qui gère
 * plusieurs accès voit six chiffres sans savoir à quoi ils servent.
 */
export function uriOtpauth(options: { secret: string; compte: string; emetteur: string }): string {
  const etiquette = `${options.emetteur}:${options.compte}`;
  const parametres = new URLSearchParams({
    secret: options.secret,
    issuer: options.emetteur,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });

  // `encodeURIComponent` et non `URLSearchParams` pour l'étiquette : elle est
  // dans le chemin, où un espace doit s'écrire `%20` et non `+`.
  return `otpauth://totp/${encodeURIComponent(etiquette)}?${parametres.toString()}`;
}

/** Encode en base32 sans remplissage. */
export function encoderBase32(octets: Buffer): string {
  let bits = 0;
  let valeur = 0;
  let sortie = '';

  for (const octet of octets) {
    valeur = (valeur << 8) | octet;
    bits += 8;
    while (bits >= 5) {
      sortie += BASE32[(valeur >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) sortie += BASE32[(valeur << (5 - bits)) & 31];

  return sortie;
}

/**
 * Décode une chaîne base32.
 *
 * Tolère les espaces et le remplissage : c'est la forme sous laquelle un
 * secret est recopié à la main depuis un écran.
 */
export function decoderBase32(texte: string): Buffer {
  const propre = texte.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  let bits = 0;
  let valeur = 0;
  const octets: number[] = [];

  for (const caractere of propre) {
    const index = BASE32.indexOf(caractere);
    if (index < 0) throw new Error('Secret base32 invalide');
    valeur = (valeur << 5) | index;
    bits += 5;
    if (bits >= 8) {
      octets.push((valeur >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(octets);
}

/** Comparaison à temps constant : la durée d'un refus ne doit rien apprendre. */
function egal(attendu: string, saisi: string): boolean {
  const a = Buffer.from(attendu, 'utf8');
  const b = Buffer.from(saisi, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
