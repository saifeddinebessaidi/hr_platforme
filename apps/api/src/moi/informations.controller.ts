import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  modifierMesInformationsSchema,
  type EmployeFiche,
  type MesInformations,
  type ModifierMesInformationsInput,
  type ReponseSalaire,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { EmployesService } from '../employes/employes.service';
import { ModificationParEmploye } from '../organisation/champs-employe.guard';
import { peutLireChampSensible } from '../organisation/citations';
import { EmployeCourant } from './employe-courant.guard';
import { MesInformationsService } from './informations.service';

/**
 * Mes informations — écran `EMP-ESP-002` (HRP-070, `EXI-ESP-02`, `TST-002`).
 *
 * **Deux marqueurs sur le `PATCH`, et il en faut deux.**
 * `@RequierePermission('moi.dossier.modifier')` dit *qui entre* ;
 * `@ModificationParEmploye()` dit *ce qu'il peut écrire une fois entré*. La
 * garde de `HRP-035` est globale et ne tranche que les routes marquées : ce
 * décorateur est donc le branchement que ce ticket devait poser, et non une
 * seconde vérification écrite ici — « `HRP-070` branchera son endpoint sur la
 * garde plutôt que de refaire la vérification ».
 *
 * **Aucun identifiant d'employé** (`RG-SEC-02`) : le dossier vient de la
 * session, et la garde de `HRP-068` refuse tout paramètre qui prétendrait en
 * désigner un autre — y compris dans le corps d'un `PATCH`.
 *
 * **Le salaire est une ressource à part** (`CA-7`). Il n'est **jamais** dans
 * le corps de `/moi/informations`, même pour qui aurait le droit de le lire :
 * c'est la règle posée par `HRP-039`, et un champ rendu « conditionnellement »
 * finit rendu par défaut à ceux qui peuvent, puis repris dans un export écrit
 * pour autre chose. « La politique de l'entreprise l'autorise » se traduit
 * donc par une permission — `employes.salaire.consulter`, qu'aucun rôle
 * système ne porte (`HRP-018`) et qu'un rôle personnalisé peut accorder
 * (`HRP-098`) — et par un appel distinct, qui se voit.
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

  /**
   * `CA-2`, `CA-4` — la liste blanche est appliquée **avant** ce handler.
   *
   * Une requête portant `poste` n'arrive jamais ici : la garde l'a refusée
   * par un 403 et l'a consignée au journal d'audit. Ce qui arrive jusqu'ici
   * est, par construction, dans le périmètre que l'entreprise a ouvert.
   */
  @Patch()
  @RequierePermission(PERMISSIONS.MOI_DOSSIER_MODIFIER)
  @ModificationParEmploye()
  async modifier(
    @EmployeCourant() employeId: string,
    @Body(zodPipe(modifierMesInformationsSchema)) body: ModifierMesInformationsInput,
    @Req() requete: Request,
  ): Promise<MesInformations<EmployeFiche>> {
    return this.informations.modifier(employeId, body, peutLireChampSensible(requete));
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
