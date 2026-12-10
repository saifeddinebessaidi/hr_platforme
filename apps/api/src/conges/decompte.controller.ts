import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  PERMISSIONS,
  decompteQuerySchema,
  idStructureSchema,
  type Decompte,
  type DecompteQuery,
} from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { EmployeCourant } from '../moi/employe-courant.guard';
import { DecompteCongesService } from './decompte.service';

/**
 * Aperçu du décompte d'une absence (HRP-059).
 *
 * Deux racines, comme les soldes (`HRP-058`) : `/moi/decompte` n'accepte
 * aucun identifiant de dossier et le résout depuis la session, `/employes/
 * :id/decompte` en accepte un et laisse la **portée d'autorisation** décider
 * — un salarié n'y voit que lui, un manager son équipe, les RH l'entreprise,
 * et un dossier hors portée répond 404.
 *
 * Un **GET**, et pas un POST malgré ses cinq paramètres : c'est une question,
 * sans effet, et un GET se met en cache, se partage et se relance. La
 * ressource n'existe pas en base — elle est calculée —, ce qui ne la rend pas
 * moins lisible.
 *
 * `conges.demande.consulter` plutôt qu'une permission neuve : savoir ce que
 * coûterait une absence, c'est lire ce qu'on s'apprête à demander, et le
 * rôle Employé implicite l'accorde déjà à tout le monde en portée `propre`.
 * Une permission de plus aurait demandé une ligne dans la matrice de chaque
 * rôle pour n'ouvrir aucune donnée que celle-ci n'ouvre déjà.
 */

const LIRE = PERMISSIONS.CONGES_DEMANDE_CONSULTER;

@Controller('moi/decompte')
export class MonDecompteController {
  constructor(private readonly decompte: DecompteCongesService) {}

  @Get()
  @RequierePermission(LIRE)
  async calculer(
    @EmployeCourant() employeId: string,
    @Query(zodPipe(decompteQuerySchema)) query: DecompteQuery,
  ): Promise<Decompte> {
    return this.decompte.calculer(employeId, query);
  }
}

@Controller('employes/:employeId/decompte')
export class DecompteEmployeController {
  constructor(private readonly decompte: DecompteCongesService) {}

  @Get()
  @RequierePermission(LIRE)
  async calculer(
    @Param('employeId', zodPipe(idStructureSchema)) employeId: string,
    @Query(zodPipe(decompteQuerySchema)) query: DecompteQuery,
  ): Promise<Decompte> {
    return this.decompte.calculer(employeId, query);
  }
}
