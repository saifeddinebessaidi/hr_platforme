import { Controller, Delete, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import {
  MIME_PAR_TYPE,
  PERMISSION_LECTURE_PAR_DOMAINE,
  PERMISSION_SUPPRESSION_PAR_DOMAINE,
  grantedScope,
  type DomaineFichier,
  type LienSigne,
} from '@hrp/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { SessionRequise } from '../authz/permission.decorator';
import { ApiException } from '../common/errors/api-exception';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { getEnv } from '../config/env';
import { FichiersService } from './fichiers.service';
import { cleDeSignature, expirationDepuis, signerJeton, verifierJeton } from './liens';

/**
 * Accès aux fichiers (HRP-044).
 *
 * **Aucune URL publique permanente** : rien ici n'est accessible sans session,
 * et le téléchargement passe par un jeton de cinq minutes dont la génération
 * est conditionnée au droit (`CA-2`).
 *
 * Les routes déclarent `@SessionRequise()` et non une permission, parce
 * qu'elles n'en ont pas **une** : elle dépend du domaine inscrit sur le
 * fichier. Le contrôle est donc fait ici, à partir de
 * `PERMISSION_LECTURE_PAR_DOMAINE`, et un droit manquant répond **404** — dire
 * 403 confirmerait que le fichier existe (`CA-3`).
 */

const idFichierSchema = z.uuid();
const jetonQuerySchema = z.object({ jeton: z.string().min(1).max(512) });

@Controller('fichiers')
export class FichiersController {
  private readonly cleLiens = cleDeSignature(Buffer.from(getEnv().STOCKAGE_CLE, 'hex'));

  constructor(private readonly fichiers: FichiersService) {}

  /**
   * Émet un lien de téléchargement.
   *
   * `POST` et non `GET` : l'appel **écrit** — il laisse une entrée d'audit, et
   * c'est précisément ce que le ticket demande de tracer.
   */
  @Post(':id/lien')
  @SessionRequise()
  async emettreUnLien(
    @Param('id', zodPipe(idFichierSchema)) id: string,
    @Req() requete: Request,
  ): Promise<LienSigne> {
    const domaine = await this.fichiers.domaineDe(id);
    this.exigerLeDroit(requete, PERMISSION_LECTURE_PAR_DOMAINE[domaine]);

    const expiration = expirationDepuis();
    const tenantId = requete.auth?.tenantId;
    if (!tenantId) throw ApiException.notFound('fichier');

    const jeton = signerJeton({ fichierId: id, tenantId, expiration }, this.cleLiens);
    await this.fichiers.consignerLeLien(id, expiration);

    return {
      url: `/fichiers/telecharger?jeton=${encodeURIComponent(jeton)}`,
      expireLe: new Date(expiration * 1000).toISOString(),
    };
  }

  /**
   * Sert le contenu d'un fichier contre un jeton valide.
   *
   * Deux vérifications, et la seconde est `CA-4` : la signature doit tenir, et
   * le `tenant_id` qu'elle porte doit être **celui de la session**. Un lien de
   * l'entreprise A rejoué depuis une session de B est parfaitement signé — il
   * ne désigne simplement pas l'entreprise de l'appelant.
   */
  @Get('telecharger')
  @SessionRequise()
  async telecharger(
    @Query(zodPipe(jetonQuerySchema)) query: { jeton: string },
    @Req() requete: Request,
    @Res() reponse: Response,
  ): Promise<void> {
    const charge = verifierJeton(query.jeton, this.cleLiens);
    // Un jeton faux, altéré ou expiré donne la même réponse : distinguer les
    // cas apprendrait à qui essaie s'il est sur la bonne piste.
    if (!charge || charge.tenantId !== requete.auth?.tenantId) {
      throw ApiException.notFound('fichier');
    }

    const { fiche, octets } = await this.fichiers.contenu(charge.fichierId);

    reponse.setHeader('Content-Type', MIME_PAR_TYPE[fiche.type]);
    reponse.setHeader(
      'Content-Disposition',
      `attachment; filename="${fiche.nomOrigine.replace(/["\\]/g, '')}"`,
    );
    // Un contenu servi contre un jeton de cinq minutes ne doit pas survivre
    // dans un cache intermédiaire.
    reponse.setHeader('Cache-Control', 'no-store, private');
    reponse.end(octets);
  }

  @Delete(':id')
  @HttpCode(204)
  @SessionRequise()
  async supprimer(
    @Param('id', zodPipe(idFichierSchema)) id: string,
    @Req() requete: Request,
  ): Promise<void> {
    const domaine: DomaineFichier = await this.fichiers.domaineDe(id);
    this.exigerLeDroit(requete, PERMISSION_SUPPRESSION_PAR_DOMAINE[domaine]);
    await this.fichiers.supprimer(id);
  }

  /** Droit manquant : **404**, jamais 403 — voir l'en-tête du contrôleur. */
  private exigerLeDroit(requete: Request, permission: string): void {
    const droits = requete.auth?.rights;
    if (!droits || grantedScope(droits, permission as never) === undefined) {
      throw ApiException.notFound('fichier');
    }
  }
}
