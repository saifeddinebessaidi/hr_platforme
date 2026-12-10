import { Injectable } from '@nestjs/common';
import { NOM_FICHIER_LIEN, type LienSigne } from '@hrp/shared';
import type { Request } from 'express';
import { ApiException } from '../common/errors/api-exception';
import { getEnv } from '../config/env';
import { FichiersService } from './fichiers.service';
import { cleDeSignature, expirationDepuis, signerJeton } from './liens';

/**
 * Émission d'un lien signé, pour les domaines qui en ont besoin (HRP-044).
 *
 * Extrait du contrôleur de `HRP-044` quand `HRP-045` a eu besoin du même
 * geste : les documents décident **eux-mêmes** de l'autorisation — par la
 * relation au dossier, pas par une permission globale — et passer par
 * `POST /fichiers/:id/lien` les aurait obligés à repasser par un contrôle qui
 * ne connaît pas leur règle.
 *
 * Ce qui reste commun est la signature et sa trace ; ce qui diffère est le
 * droit, et il est laissé à l'appelant.
 */
@Injectable()
export class LiensFichiers {
  private readonly cle = cleDeSignature(Buffer.from(getEnv().STOCKAGE_CLE, 'hex'));

  constructor(private readonly fichiers: FichiersService) {}

  /**
   * Un lien pour ce fichier, **sans vérifier aucun droit**.
   *
   * L'absence de contrôle est le contrat de cette méthode, pas un oubli :
   * l'appelant a déjà décidé, et refaire ici un contrôle différent du sien
   * finirait par en faire deux qui divergent.
   */
  async pour(fichierId: string, requete: Request): Promise<LienSigne> {
    const tenantId = requete.auth?.tenantId;
    if (!tenantId) throw ApiException.notFound('fichier');

    const expiration = expirationDepuis();
    const jeton = signerJeton({ fichierId, tenantId, expiration }, this.cle);
    await this.fichiers.consignerLeLien(fichierId, expiration);

    return {
      url: `/fichiers/${NOM_FICHIER_LIEN}?jeton=${encodeURIComponent(jeton)}`,
      expireLe: new Date(expiration * 1000).toISOString(),
    };
  }
}
