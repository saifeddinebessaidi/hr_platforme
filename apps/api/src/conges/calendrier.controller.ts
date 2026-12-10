import { Controller, Get, Query } from '@nestjs/common';
import {
  PERMISSIONS,
  calendrierQuerySchema,
  type CalendrierEquipe,
  type CalendrierPresences,
  type CalendrierQuery,
} from '@hrp/shared';
import { RequierePermission } from '../authz/permission.decorator';
import { zodPipe } from '../common/pipes/zod-validation.pipe';
import { CalendrierCongesService } from './calendrier.service';

/**
 * Calendrier d'équipe — zone 2 de `LEA-DSH-001` (HRP-065, `EXI-CON-05`).
 *
 * **La permission déclarée est `conges.demande.valider`, et non
 * `conges.calendrier.consulter`.** Ce n'est pas une sévérité de plus : c'est
 * la seule façon de tenir `RG-CON-05`. Ce calendrier-ci porte le **type** de
 * chaque absence, ce que `EXI-CON-05` réserve au manager et aux RH ; celui
 * des collègues ne montrera qu'« Absent(e) » (`HRP-072`) et portera, lui,
 * `conges.calendrier.consulter`. Deux projections de la même donnée, donc
 * deux endpoints et deux permissions — plutôt qu'un endpoint unique qui
 * choisirait sa projection d'après ce que l'appelant détient, c'est-à-dire
 * un endroit de plus où se tromper.
 *
 * Elle a un second effet, voulu : la portée qui s'applique est celle de
 * `conges.demande.valider` — l'équipe directe d'un manager, le périmètre d'un
 * responsable RH. C'est exactement la population que `CA-3` décrit, et elle
 * arrive sans qu'aucune ligne de ce module ne filtre (`HRP-017`).
 *
 * Et elle rend l'entrée de menu honnête : « masquer n'est jamais protéger »
 * (`HRP-031`) — l'URL d'une entrée cachée doit répondre **403**, ce qu'elle
 * ne ferait pas si tout le monde détenait la permission de la route.
 *
 * Racine propre : `@Controller` tient une racine d'URL, et la convention
 * d'API (`HRP-007`) veut une ressource par racine.
 */
@Controller('conges/calendrier')
export class CalendrierCongeController {
  constructor(private readonly calendriers: CalendrierCongesService) {}

  /**
   * Le mois demandé, ou le mois courant (`CA-2`, `CA-4`, `CA-7`).
   *
   * `departementId` et `siteId` **resserrent** la population, ils ne
   * l'élargissent jamais : un identifiant qui ne désigne rien dans le
   * périmètre de l'appelant répond **404** (`CA-5`), jamais un calendrier
   * vide — lequel aurait laissé croire que l'équipe d'en face ne prend
   * jamais de congés.
   */
  @Get()
  @RequierePermission(PERMISSIONS.CONGES_DEMANDE_VALIDER)
  async lire(
    @Query(zodPipe(calendrierQuerySchema)) query: CalendrierQuery,
  ): Promise<CalendrierEquipe> {
    return this.calendriers.calendrier(query);
  }

  /**
   * Le calendrier de l'administration : qui est absent, quand — sans le type
   * ni la demande. Une permission à part plutôt qu'une projection choisie
   * d'après les droits de l'appelant (`HRP-065`, même partage).
   */
  @Get('presences')
  @RequierePermission(PERMISSIONS.CONGES_CALENDRIER_SUPERVISER)
  async presences(
    @Query(zodPipe(calendrierQuerySchema)) query: CalendrierQuery,
  ): Promise<CalendrierPresences> {
    return this.calendriers.presences(query);
  }
}
