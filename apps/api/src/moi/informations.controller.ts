import { Controller, Get, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  type EmployeFiche,
  type MesInformations,
  type ReponseSalaire,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { EmployesService } from '../employes/employes.service';
import { peutLireChampSensible } from '../organisation/citations';
import { EmployeCourant } from './employe-courant.guard';
import { MesInformationsService } from './informations.service';

/**
 * Mes informations — écran `EMP-ESP-002`, en **lecture seule** (retour
 * produit, décembre 2026).
 *
 * L'employé consulte son dossier et ne le modifie pas : il n'existe **aucune
 * route d'écriture** ici, ce qui tient `RG-EMP-04` et `TST-002` sans garde à
 * poser. Une correction passe par les RH, qui écrivent sur la fiche.
 */
@Controller('moi/informations')
export class MesInformationsController {
  constructor(private readonly informations: MesInformationsService) {}

  @Get()
  @RequierePermission(PERMISSIONS.MOI_DOSSIER_CONSULTER)
  async lire(
    @EmployeCourant() employeId: string,
    @Req() requete: Request,
  ): Promise<MesInformations<EmployeFiche>> {
    return this.informations.lire(employeId, peutLireChampSensible(requete));
  }
}

/**
 * Mon salaire — ressource à part, permission à part (`CA-7`).
 *
 * Son propre contrôleur parce que c'est sa propre ressource : la ranger à
 * côté de la fiche aurait reposé, dans un fichier au moins, la question de
 * savoir s'il ne pourrait pas voyager avec elle.
 *
 * **Enveloppé** (`{ salaire: null }`) comme celui de `HRP-039` : un `null` nu
 * rend un corps vide, indiscernable d'une réponse tronquée.
 */
@Controller('moi/salaire')
export class MonSalaireController {
  constructor(private readonly employes: EmployesService) {}

  @Get()
  @RequierePermission(PERMISSIONS.EMPLOYES_SALAIRE_CONSULTER)
  async lire(@EmployeCourant() employeId: string): Promise<ReponseSalaire> {
    return { salaire: await this.employes.lireSalaire(employeId) };
  }
}
