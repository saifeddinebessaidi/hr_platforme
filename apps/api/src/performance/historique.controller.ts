import { Controller, Get, Param, Req } from '@nestjs/common';
import { PERMISSIONS, idModeleSchema, type HistoriquePerformance } from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { monDossierEventuel } from '../moi/mon-dossier';
import { PrismaService } from '../prisma/prisma.service';
import { HistoriquePerformanceService } from './historique.service';

/**
 * Écran `PERF-HIS-001` — historique de performance (HRP-094, `EXI-PER-09`).
 *
 * **La route déclare `performance.evaluation.consulter`**, que le rôle
 * Employé implicite accorde à tout le monde — et c'est la **portée** de
 * cette permission qui désigne la population : `propre` pour un salarié,
 * `équipe directe` pour un manager (`CA-4`), `entreprise` pour les RH
 * (`CA-1`). `superviser` aurait fermé l'onglet au manager, `saisir` l'aurait
 * ouvert aux seuls évaluateurs : trois populations, trois droits
 * (`HRP-081`, `HRP-089`, `HRP-090`).
 *
 * **`CA-7` est tenu par la portée et non par un contrôle ici** : le service
 * lit le **dossier évalué**, qui est dans `SCOPED_MODELS` (`HRP-036`), et un
 * dossier hors périmètre n'est pas lu — **404**, jamais 403 (`HRP-011`,
 * `HRP-092`, même technique).
 *
 * **Le paramètre s'appelle `employeId`** : il désigne un dossier, et le
 * nommer ainsi est la seule façon de le dire. Hors de `/moi/`, un endpoint
 * en prend un légitimement (`HRP-068`).
 */
@Controller('performance/historique')
export class HistoriquePerformanceController {
  constructor(
    private readonly historique: HistoriquePerformanceService,
    private readonly prisma: PrismaService,
  ) {}

  @Get(':employeId')
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_CONSULTER)
  async lire(
    @Param('employeId', zodPipe(idModeleSchema)) employeId: string,
    @Req() requete: Request,
  ): Promise<HistoriquePerformance> {
    /*
     * `RG-EVA-08` porte sur l'évalué, **pas sur l'écran** : qui lit son
     * propre parcours le lit sous la politique de publication, par quelque
     * porte qu'il entre. La relation est calculée au serveur depuis la
     * session, jamais reçue du client (`HRP-060`, `HRP-068`).
     */
    const mien = await monDossierEventuel(this.prisma, requete);
    return this.historique.pourEmploye(employeId, { estLEvalue: mien === employeId });
  }
}
