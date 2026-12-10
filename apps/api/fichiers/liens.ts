import { createHmac, timingSafeEqual } from 'node:crypto';
import { DUREE_LIEN_SECONDES } from '@hrp/shared';

/**
 * Liens signés de courte durée (HRP-044, CA-2 et CA-4).
 *
 * **Jamais d'URL publique permanente** : un lien copié dans un courriel
 * survit des années à l'autorisation qui l'a produit. Celui-ci porte sa date
 * d'expiration dans sa signature, et vaut cinq minutes.
 *
 * Il porte aussi le `tenant_id`, et c'est `CA-4` : un lien de l'entreprise A
 * rejoué depuis une session de l'entreprise B est refusé — la signature est
 * valide, mais elle ne désigne pas l'entreprise de l'appelant.
 *
 * Fonctions pures, hors de tout service : une règle de signature doit
 * s'éprouver sans base, et notamment sur ses cas de refus.
 */

export interface ChargeJeton {
  fichierId: string;
  tenantId: string;
  /** Instant d'expiration, en secondes depuis l'époque. */
  expiration: number;
}

/** Sépare les champs du jeton. Absent des UUID et des nombres : sans ambiguïté. */
const SEPARATEUR = '.';

function signature(charge: string, cle: Buffer): string {
  return createHmac('sha256', cle).update(charge).digest('base64url');
}

/**
 * Signe un jeton d'accès.
 *
 * La clé est **dérivée** de celle du stockage et jamais la même : signer et
 * chiffrer avec un seul secret brut finit par faire d'une faiblesse de l'un
 * une faiblesse de l'autre.
 */
export function cleDeSignature(cleStockage: Buffer): Buffer {
  return createHmac('sha256', cleStockage).update('hrp:lien-fichier:v1').digest();
}

export function signerJeton(charge: ChargeJeton, cle: Buffer): string {
  const corps = [charge.fichierId, charge.tenantId, String(charge.expiration)].join(SEPARATEUR);
  return `${corps}${SEPARATEUR}${signature(corps, cle)}`;
}

/**
 * Vérifie un jeton et rend sa charge, ou `null`.
 *
 * `null` dans **tous** les cas de refus — forme invalide, signature fausse,
 * expiration dépassée — et sans dire lequel : distinguer « signature fausse »
 * de « lien expiré » apprendrait à qui essaie s'il est sur la bonne piste.
 *
 * La comparaison est à **temps constant** : une comparaison naïve fuit la
 * signature attendue, octet par octet, à qui mesure le temps de réponse.
 */
export function verifierJeton(
  jeton: string,
  cle: Buffer,
  maintenant = new Date(),
): ChargeJeton | null {
  const morceaux = jeton.split(SEPARATEUR);
  if (morceaux.length !== 4) return null;

  const [fichierId, tenantId, expirationTexte, signatureRecue] = morceaux as [
    string,
    string,
    string,
    string,
  ];

  const corps = [fichierId, tenantId, expirationTexte].join(SEPARATEUR);
  const attendue = Buffer.from(signature(corps, cle));
  const recue = Buffer.from(signatureRecue);
  if (attendue.length !== recue.length || !timingSafeEqual(attendue, recue)) return null;

  const expiration = Number(expirationTexte);
  if (!Number.isFinite(expiration)) return null;
  if (expiration * 1000 <= maintenant.getTime()) return null;

  return { fichierId, tenantId, expiration };
}

/** Instant d'expiration d'un lien émis maintenant. */
export function expirationDepuis(maintenant = new Date()): number {
  return Math.floor(maintenant.getTime() / 1000) + DUREE_LIEN_SECONDES;
}
