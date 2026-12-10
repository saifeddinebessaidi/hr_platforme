import { Controller, Get, Req } from '@nestjs/common';
import { PERMISSIONS, type MonEspace } from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { droitsDe } from '../documents/documents.controller';
import { EmployeCourant } from './employe-courant.guard';
import { MonEspaceService } from './mon-espace.service';

/**
 * Mon espace — écran `EMP-ESP-001` (HRP-069, `EXI-ESP-01`, `CA-ESP-01`).
 *
 * **Un agrégat, un appel.** Six requêtes au chargement, c'est six occasions
 * d'arriver en retard et un écran qui se construit par morceaux sous les
 * yeux de l'utilisateur ; `NFR-PER-01` demande deux secondes au 95ᵉ centile
 * et le réseau d'un téléphone en mange la moitié.
 *
 * **`moi.dossier.consulter` et non une permission par carte.** Chaque carte
 * compose un service dont l'écran dédié porte déjà la permission ; exiger
 * ici la réunion de toutes aurait fermé l'accueil à qui n'a pas encore de
 * documents à lire. Ce que l'appelant n'a pas le droit de voir est écarté
 * **par les services** qu'on compose, pas par cette route.
 *
 * **Aucun identifiant d'employé** (`RG-SEC-02`) : le dossier vient de la
 * session, et la garde de `HRP-068` refuse tout paramètre qui prétendrait
 * en désigner un autre.
 */
@Controller('moi/espace')
export class MonEspaceController {
  constructor(private readonly espaces: MonEspaceService) {}

  @Get()
  @RequierePermission(PERMISSIONS.MOI_DOSSIER_CONSULTER)
  async lire(@EmployeCourant() employeId: string, @Req() requete: Request): Promise<MonEspace> {
    return this.espaces.espace(employeId, droitsDe(requete));
  }
}
