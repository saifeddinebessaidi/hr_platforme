import { Controller, Get } from '@nestjs/common';
import { PERMISSIONS, type HistoriquePerformance } from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { HistoriquePerformanceService } from '../performance/historique.service';
import { EmployeCourant } from './employe-courant.guard';

/**
 * Mon historique de performance (HRP-094, `PERF-HIS-001`, `RG-EVA-08`).
 *
 * **Sous `/moi/` et sans identifiant** : la garde de `HRP-068` refuse tout
 * identifiant d'employé ici, et le dossier vient de la session — « le
 * parcours de quelqu'un d'autre » n'est pas une question que cet endpoint
 * sait poser (`RG-SEC-02`).
 *
 * **Le même service, le même filtre.** Ce n'est pas une seconde lecture :
 * `estLEvalue` y vaut toujours vrai, et c'est la seule différence avec la
 * route générique — la politique de publication s'applique de toute façon
 * dès que le dossier lu est celui de l'appelant (`HRP-070`, un seul chemin
 * d'écriture ; ici un seul chemin de lecture).
 */
@Controller('moi/performance/historique')
export class MonHistoriquePerformanceController {
  constructor(private readonly historique: HistoriquePerformanceService) {}

  @Get()
  @RequierePermission(PERMISSIONS.PERFORMANCE_EVALUATION_CONSULTER)
  async lire(@EmployeCourant() employeId: string): Promise<HistoriquePerformance> {
    return this.historique.pourEmploye(employeId, { estLEvalue: true });
  }
}
