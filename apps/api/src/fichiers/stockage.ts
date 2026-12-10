import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * Stockage objet, chiffré au repos (HRP-044, CA-1).
 *
 * Écrit derrière une **interface** et non en appels directs : le stockage
 * d'aujourd'hui est le disque du poste, celui de demain sera un service
 * d'objets (`HRP-138`). Ce qui compte est que le chiffrement et la forme des
 * clés ne dépendent d'aucun des deux — ils sont ici, et le jour de la bascule
 * seule l'écriture et la lecture changent.
 *
 * **AES-256-GCM** : un chiffrement authentifié. Un contenu altéré sur le
 * disque ne se déchiffre pas en silence, il échoue — ce qu'un mode sans
 * authentification laisserait passer.
 */

/** Ce qu'un stockage doit savoir faire, et rien de plus. */
export interface StockageObjet {
  ecrire(cle: string, contenu: Buffer): Promise<void>;
  lire(cle: string): Promise<Buffer>;
  supprimer(cle: string): Promise<void>;
}

const ALGORITHME = 'aes-256-gcm';
/** Taille du vecteur d'initialisation recommandée pour GCM. */
const TAILLE_IV = 12;
/** Taille de l'étiquette d'authentification produite par GCM. */
const TAILLE_ETIQUETTE = 16;

/**
 * Chiffre un contenu. Le résultat porte `iv | étiquette | chiffré`.
 *
 * Le vecteur est **tiré au hasard à chaque écriture** : le réutiliser avec la
 * même clé casse GCM — deux contenus chiffrés deviennent comparables, et
 * l'étiquette se forge. C'est la seule faute vraiment fatale de ce mode.
 */
export function chiffrer(contenu: Buffer, cle: Buffer): Buffer {
  const iv = randomBytes(TAILLE_IV);
  const chiffreur = createCipheriv(ALGORITHME, cle, iv);
  const chiffre = Buffer.concat([chiffreur.update(contenu), chiffreur.final()]);
  return Buffer.concat([iv, chiffreur.getAuthTag(), chiffre]);
}

/** Déchiffre un contenu produit par `chiffrer`. Lève si le contenu a été altéré. */
export function dechiffrer(enveloppe: Buffer, cle: Buffer): Buffer {
  if (enveloppe.length < TAILLE_IV + TAILLE_ETIQUETTE) {
    throw new Error('contenu chiffré tronqué');
  }

  const iv = enveloppe.subarray(0, TAILLE_IV);
  const etiquette = enveloppe.subarray(TAILLE_IV, TAILLE_IV + TAILLE_ETIQUETTE);
  const chiffre = enveloppe.subarray(TAILLE_IV + TAILLE_ETIQUETTE);

  const dechiffreur = createDecipheriv(ALGORITHME, cle, iv);
  dechiffreur.setAuthTag(etiquette);
  return Buffer.concat([dechiffreur.update(chiffre), dechiffreur.final()]);
}

/**
 * Stockage sur le disque du poste.
 *
 * La clé de stockage devient un chemin, et c'est précisément ce qui en fait un
 * risque : une clé qui contiendrait `..` sortirait du dossier. Elle est donc
 * vérifiée à chaque appel — le format est connu et clos (`cleDeStockage`),
 * mais une vérification posée là où le chemin se résout ne dépend pas de
 * l'appelant.
 */
export class StockageLocal implements StockageObjet {
  constructor(
    private readonly racine: string,
    private readonly cle: Buffer,
  ) {}

  async ecrire(cle: string, contenu: Buffer): Promise<void> {
    const chemin = this.chemin(cle);
    await mkdir(dirname(chemin), { recursive: true });
    await writeFile(chemin, chiffrer(contenu, this.cle));
  }

  async lire(cle: string): Promise<Buffer> {
    return dechiffrer(await readFile(this.chemin(cle)), this.cle);
  }

  async supprimer(cle: string): Promise<void> {
    await rm(this.chemin(cle), { force: true });
  }

  /** Chemin absolu d'une clé, **confiné** au dossier de stockage. */
  private chemin(cle: string): string {
    const racine = resolve(this.racine);
    const chemin = resolve(join(racine, cle));

    // `..` dans une clé remonterait l'arborescence. Le format est clos, mais
    // un garde-fou posé là où le chemin se construit ne dépend d'aucun appelant.
    if (chemin !== racine && !chemin.startsWith(racine + sep)) {
      throw new Error(`clé de stockage hors du dossier : ${cle}`);
    }
    return chemin;
  }
}
