import { Controller, Get, Query } from '@nestjs/common';
import {
  PERMISSIONS,
  monCalendrierQuerySchema,
  type MonCalendrier,
  type MonCalendrierQuery,
} from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { MonCalendrierService } from './calendrier.service';
import { EmployeCourant } from './employe-courant.guard';

/**
 * Mon calendrier — zone calendrier de Mon espace (HRP-072, `EXI-ESP-04`).
 *
 * **`conges.calendrier.consulter`**, que le rôle Employé implicite accorde à
 * tout le monde. `HRP-065` l'avait laissée libre à dessein : son calendrier à
 * lui déclare `conges.demande.valider`, parce qu'il porte le **type** de
 * chaque absence et que `EXI-CON-05` le réserve au manager et aux RH. Deux
 * permissions, deux endpoints, deux projections — et aucune route qui
 * choisisse sa projection d'après ce que détient l'appelant.
 *
 * **`CA-7` : une autre équipe n'est pas une question que cet endpoint sait
 * poser.** Le périmètre se déduit de la session ; la garde de `HRP-068`
 * refuse par un **403** tout identifiant d'employé dans le chemin, la requête
 * ou le corps, et le schéma refuse par un 422 tout autre sélecteur de
 * population — ignoré en silence, il laisserait croire à son auteur qu'il a
 * changé d'équipe.
 */
@Controller('moi/calendrier')
export class MonCalendrierController {
  constructor(private readonly calendriers: MonCalendrierService) {}

  @Get()
  @RequierePermission(PERMISSIONS.CONGES_CALENDRIER_CONSULTER)
  async lire(
    @EmployeCourant() employeId: string,
    @Query(zodPipe(monCalendrierQuerySchema)) query: MonCalendrierQuery,
  ): Promise<MonCalendrier> {
    return this.calendriers.calendrier(employeId, query);
  }
}
