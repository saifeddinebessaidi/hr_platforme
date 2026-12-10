import {
  PERMISSIONS,
  enregistrerPolitiqueMobiliteSchema,
  type EnregistrerPolitiqueMobiliteInput,
  type PolitiqueMobiliteFiche,
} from '@hrp/shared';
import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { MobiliteService } from './mobilite.service';

/**
 * Politique « interne d'abord » (HRP-113, `EXI-POS-08`).
 *
 * **Deux permissions et non une** (`HRP-034`, `HRP-077`, `HRP-092`) : la
 * lecture seule est ce qui permet à un auditeur de relire la règle qui s'est
 * appliquée à un recrutement sans pouvoir la changer — et `CA-5` fait
 * précisément de cette règle une pièce qu'on relit.
 *
 * **`PUT` et non `PATCH`** : le jeu s'envoie en entier (`HRP-024`,
 * `HRP-098`, `HRP-110`), et ce `PUT` **ajoute une version** plutôt qu'il ne
 * remplace une ligne — il n'existe ni `PATCH` ni `DELETE`, la base refusant
 * l'`UPDATE` (`HRP-056`, `HRP-067`).
 */
@Controller('postes/politique-mobilite')
export class MobiliteController {
  constructor(private readonly mobilite: MobiliteService) {}

  @Get()
  @RequierePermission(PERMISSIONS.POSTES_POLITIQUE_CONSULTER)
  async lire(): Promise<PolitiqueMobiliteFiche> {
    return this.mobilite.enVigueur();
  }

  @Put()
  @RequierePermission(PERMISSIONS.POSTES_POLITIQUE_CONFIGURER)
  async enregistrer(
    @Body(zodPipe(enregistrerPolitiqueMobiliteSchema)) corps: EnregistrerPolitiqueMobiliteInput,
    @Req() requete: Request,
  ): Promise<PolitiqueMobiliteFiche> {
    return this.mobilite.enregistrer(corps, requete.auth?.userId ?? null);
  }
}
