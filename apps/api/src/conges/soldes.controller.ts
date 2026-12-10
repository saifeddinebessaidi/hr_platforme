import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import {
  PERMISSIONS,
  ajustementSoldeSchema,
  idStructureSchema,
  mouvementsQuerySchema,
  type AjustementSoldeInput,
  type MouvementFiche,
  type MouvementsQuery,
  type SoldeConge,
} from '@hrp/shared';
import type { Request } from 'express';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { EmployeCourant } from '../moi/employe-courant.guard';
import { SoldeCongesService } from './solde.service';

/**
 * Soldes de congés (HRP-058).
 *
 * Deux racines et non une. `/moi/soldes` **n'accepte aucun identifiant** : il
 * résout le dossier depuis la session (`HRP-068`), parce que l'employé
 * connaît son compte et pas la clé de son dossier. `/employes/:id/soldes`
 * accepte le sien, et la **portée d'autorisation** fait le reste — un salarié
 * n'y voit que lui, un manager son équipe, les RH l'entreprise. Un dossier
 * hors portée répond **404**, jamais 403.
 *
 * Il n'y a **pas d'endpoint de réservation ni de prise** : ce sont des
 * conséquences d'une demande de congé, et c'est `HRP-061` qui les déclenchera
 * en appelant le service. Les exposer en HTTP offrirait un second chemin pour
 * consommer du solde sans demande — précisément ce que `RG-CON-02` interdit.
 */

const LIRE = PERMISSIONS.CONGES_SOLDE_CONSULTER;
const AJUSTER = PERMISSIONS.CONGES_SOLDE_AJUSTER;

@Controller('moi/soldes')
export class MesSoldesController {
  constructor(private readonly soldes: SoldeCongesService) {}

  @Get()
  @RequierePermission(LIRE)
  async lister(@EmployeCourant() employeId: string): Promise<SoldeConge[]> {
    return this.soldes.soldes(employeId);
  }

  @Get('mouvements')
  @RequierePermission(LIRE)
  async mouvements(
    @EmployeCourant() employeId: string,
    @Query(zodPipe(mouvementsQuerySchema)) query: MouvementsQuery,
  ): Promise<MouvementFiche[]> {
    return this.soldes.mouvements(employeId, query);
  }
}

@Controller('employes/:employeId/soldes')
export class SoldesEmployeController {
  constructor(private readonly soldes: SoldeCongesService) {}

  @Get()
  @RequierePermission(LIRE)
  async lister(
    @Param('employeId', zodPipe(idStructureSchema)) employeId: string,
  ): Promise<SoldeConge[]> {
    return this.soldes.soldes(employeId);
  }

  @Get('mouvements')
  @RequierePermission(LIRE)
  async mouvements(
    @Param('employeId', zodPipe(idStructureSchema)) employeId: string,
    @Query(zodPipe(mouvementsQuerySchema)) query: MouvementsQuery,
  ): Promise<MouvementFiche[]> {
    return this.soldes.mouvements(employeId, query);
  }

  /**
   * Corrige un solde : un **ajustement motivé**, jamais une réécriture.
   *
   * La table est en ajout seul : il n'y a pas de `PATCH` sur un mouvement, et
   * la correction est elle-même un mouvement, visible dans l'explication du
   * solde que l'employé consulte.
   */
  @Post('ajustement')
  @RequierePermission(AJUSTER)
  async ajuster(
    @Param('employeId', zodPipe(idStructureSchema)) employeId: string,
    @Body(zodPipe(ajustementSoldeSchema)) body: AjustementSoldeInput,
    @Req() requete: Request,
  ): Promise<SoldeConge> {
    return this.soldes.ajuster(employeId, body, requete.auth?.userId ?? null);
  }
}
