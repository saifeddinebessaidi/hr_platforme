import { Controller, Get } from '@nestjs/common';
import { PERMISSIONS, type MonEquipe } from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { EmployeCourant } from './employe-courant.guard';
import { MonEquipeService } from './equipe.service';

/**
 * Mon équipe — écran `EMP-ESP-003` (HRP-071, `EXI-ESP-03`).
 *
 * **`moi.equipe.consulter` et non `employes.fiche.consulter`.** Le rôle
 * Employé implicite accorde la première à tout le monde : c'est elle qui
 * décrit ce qu'on a le droit de savoir de ses propres collègues, là où la
 * seconde ouvre le dossier RH de n'importe qui. Les confondre aurait fermé
 * cet écran à la très grande majorité de ses utilisateurs.
 *
 * **Aucun identifiant d'employé** (`RG-SEC-02`) : l'équipe se déduit du
 * dossier de la session, et la garde de `HRP-068` refuse tout paramètre qui
 * prétendrait en désigner un autre — « l'équipe de quelqu'un d'autre » n'est
 * pas une question que cet endpoint sait poser.
 */
@Controller('moi/equipe')
export class MonEquipeController {
  constructor(private readonly equipes: MonEquipeService) {}

  @Get()
  @RequierePermission(PERMISSIONS.MOI_EQUIPE_CONSULTER)
  async lire(@EmployeCourant() employeId: string): Promise<MonEquipe> {
    return this.equipes.equipe(employeId);
  }
}
