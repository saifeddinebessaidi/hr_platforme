import { Injectable } from '@nestjs/common';
import { Algorithm, hash, verify } from '@node-rs/argon2';
import type { ApiErrorDetail } from '@hrp/shared';
import { ApiException } from '../common/errors/api-exception';

/**
 * Hachage et politique de mot de passe (HRP-012).
 *
 * Le mot de passe ne sort jamais d'ici en clair, et n'est jamais journalisé —
 * la liste noire de `HRP-008` couvre déjà `password` et ses variantes.
 */

/**
 * Paramètres Argon2id, alignés sur la recommandation OWASP de 2024 :
 * 19 Mio de mémoire, 2 passes, parallélisme 1.
 *
 * Le coût mémoire est le paramètre qui compte : il rend l'attaque par GPU
 * coûteuse. Le réduire pour gagner en latence de connexion serait un mauvais
 * échange — une connexion n'arrive qu'une fois par session.
 */
export const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

/** Longueur minimale. Un mot de passe court ne se rattrape par aucune règle de composition. */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

@Injectable()
export class PasswordService {
  /**
   * Valide la politique de mot de passe (CA-3).
   * @returns la liste des manquements, vide si le mot de passe est acceptable.
   */
  checkPolicy(password: string): ApiErrorDetail[] {
    const details: ApiErrorDetail[] = [];

    if (password.length < PASSWORD_MIN_LENGTH) {
      details.push({
        field: 'password',
        rule: 'too_small',
        params: { minimum: PASSWORD_MIN_LENGTH },
      });
    }
    // Borne haute : Argon2 hache l'entrée entière, une chaîne de plusieurs
    // mégaoctets serait un déni de service bon marché.
    if (password.length > PASSWORD_MAX_LENGTH) {
      details.push({
        field: 'password',
        rule: 'too_big',
        params: { maximum: PASSWORD_MAX_LENGTH },
      });
    }

    return details;
  }

  /** Hache un mot de passe après validation de la politique. */
  async hash(password: string): Promise<string> {
    const manquements = this.checkPolicy(password);
    if (manquements.length > 0) {
      throw ApiException.validation(manquements);
    }
    return hash(password, ARGON2_OPTIONS);
  }

  /**
   * Vérifie un mot de passe contre une empreinte.
   *
   * Une empreinte illisible renvoie `false` plutôt que de lever : un
   * enregistrement corrompu ne doit pas se distinguer d'un mot de passe faux,
   * sous peine de renseigner un attaquant (CA-5).
   */
  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password, ARGON2_OPTIONS);
    } catch {
      return false;
    }
  }
}
