import { Body, Controller, Post } from '@nestjs/common';
import {
  PERMISSIONS,
  deposerJustificatifSchema,
  type DeposerJustificatifInput,
  type FichierFiche,
} from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { FichiersService } from '../fichiers/fichiers.service';

/**
 * Dépôt d'une pièce justificative de congé.
 *
 * Contrôleur à part pour une raison d'infrastructure : lui seul reçoit un
 * corps volumineux (`AppModule`), et les autres routes de congés gardent la
 * limite ordinaire. Déposer ne rattache rien : la demande cite la pièce à son
 * envoi, et n'accepte que celle de son auteur.
 */
@Controller('conges/justificatifs')
export class JustificatifsCongeController {
  constructor(private readonly fichiers: FichiersService) {}

  @Post()
  @RequierePermission(PERMISSIONS.CONGES_DEMANDE_SOUMETTRE)
  async deposer(
    @Body(zodPipe(deposerJustificatifSchema)) body: DeposerJustificatifInput,
  ): Promise<FichierFiche> {
    return this.fichiers.deposer({
      domaine: 'conge_justificatif',
      nomOrigine: body.nomFichier,
      contenu: Buffer.from(body.contenuBase64, 'base64'),
    });
  }
}
